import os from 'node:os';
import { readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { config } from './config.js';
import { admin } from './db.js';
import { sendTelegram } from './notify.js';

const execFileP = promisify(execFile);
const HISTORY_LIMIT = 120; // 120 sampel x 30 detik = 1 jam
const history: any[] = [];
let lastCpu: { idle: number; total: number } | null = null;

const round = (n) => Math.round(n * 10) / 10;

// CPU % dihitung dari selisih waktu CPU sejak pemanggilan sebelumnya.
function cpuPercent() {
  let idle = 0;
  let total = 0;
  for (const c of os.cpus()) {
    idle += c.times.idle;
    total += Object.values(c.times).reduce((a, b) => a + b, 0);
  }
  let percent;
  if (lastCpu && total > lastCpu.total) {
    percent = 100 * (1 - (idle - lastCpu.idle) / (total - lastCpu.total));
  } else {
    percent = 100 * (1 - idle / total); // rata-rata sejak boot
  }
  lastCpu = { idle, total };
  return round(Math.max(0, Math.min(100, percent)));
}

async function memoryUsage() {
  const total = os.totalmem();
  let available = os.freemem();
  if (process.platform === 'linux') {
    try {
      const txt = await readFile('/proc/meminfo', 'utf8');
      const m = txt.match(/MemAvailable:\s+(\d+)\s+kB/);
      if (m) available = Number(m[1]) * 1024;
    } catch {
      // pakai os.freemem() sebagai cadangan
    }
  }
  const used = total - available;
  return { total, used, available, percent: round((used / total) * 100), swap: await swapUsage() };
}

// Swap dibaca dari /proc/meminfo (Linux). Di platform lain dikembalikan null.
async function swapUsage() {
  if (process.platform !== 'linux') return null;
  try {
    const txt = await readFile('/proc/meminfo', 'utf8');
    const total = Number(txt.match(/SwapTotal:\s+(\d+)\s+kB/)?.[1]) * 1024;
    const free = Number(txt.match(/SwapFree:\s+(\d+)\s+kB/)?.[1]) * 1024;
    if (!total) return { total: 0, used: 0, percent: 0 };
    const used = total - free;
    return { total, used, percent: round((used / total) * 100) };
  } catch {
    return null;
  }
}

async function diskUsage(path) {
  // -P: format POSIX (satu baris per filesystem), -k: satuan KiB. Tanpa shell.
  const { stdout } = await execFileP('df', ['-Pk', path], { timeout: 5000 });
  const lines = stdout.trim().split('\n');
  // Ambil 5 kolom terakhir: total, used, avail, capacity, mount
  const cols = lines[lines.length - 1].trim().split(/\s+/).slice(-5);
  return {
    path,
    mount: cols[4],
    total: Number(cols[0]) * 1024,
    used: Number(cols[1]) * 1024,
    available: Number(cols[2]) * 1024,
    percent: parseInt(cols[3], 10),
  };
}

async function postgresStatus() {
  const started = Date.now();
  try {
    const { rows } = await admin.query(`
      SELECT current_setting('server_version') AS version,
             (SELECT count(*)::int FROM pg_stat_activity) AS connections,
             (SELECT setting::int FROM pg_settings WHERE name = 'max_connections') AS max_connections,
             extract(epoch FROM now() - pg_postmaster_start_time())::bigint AS uptime_seconds
    `);
    const row = rows[0];
    return {
      ok: true,
      latencyMs: Date.now() - started,
      ...row,
      uptime_seconds: Number(row.uptime_seconds),
    };
  } catch (err) {
    return { ok: false, latencyMs: Date.now() - started, error: err.message };
  }
}

async function checkHttp(url) {
  const started = Date.now();
  try {
    const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
    return {
      url,
      ok: res.status < 500,
      status: res.status,
      latencyMs: Date.now() - started,
    };
  } catch (err) {
    return {
      url,
      ok: false,
      error: err.name === 'TimeoutError' ? 'timeout (5 detik)' : err.cause?.code || err.cause?.message || err.message,
      latencyMs: Date.now() - started,
    };
  }
}

function buildAlerts(m) {
  const alerts: Array<{ level: string; text: string }> = [];
  const cores = m.host.cpus;
  if (m.cpu.percent >= 90) alerts.push({ level: 'critical', text: `CPU ${m.cpu.percent}%` });
  else if (m.cpu.percent >= 75) alerts.push({ level: 'warning', text: `CPU ${m.cpu.percent}%` });
  if (m.memory.percent >= 90) alerts.push({ level: 'critical', text: `RAM ${m.memory.percent}%` });
  else if (m.memory.percent >= 80) alerts.push({ level: 'warning', text: `RAM ${m.memory.percent}%` });
  // Swap: ambang lebih longgar dari RAM karena swap memang dipakai sebagian. Di atas 80% berarti sistem sudah sangat tertekan.
  const swapPercent = m.memory.swap?.percent;
  if (swapPercent != null && swapPercent >= 80) alerts.push({ level: 'critical', text: `Swap ${swapPercent}%` });
  else if (swapPercent != null && swapPercent >= 50) alerts.push({ level: 'warning', text: `Swap ${swapPercent}%` });
  if (m.disk.percent >= 90) alerts.push({ level: 'critical', text: `Disk ${m.disk.percent}%` });
  else if (m.disk.percent >= 80) alerts.push({ level: 'warning', text: `Disk ${m.disk.percent}%` });
  if (m.host.loadavg[0] > cores) {
    alerts.push({ level: 'warning', text: `Load 1 menit ${round(m.host.loadavg[0])} > jumlah core ${cores}` });
  }
  if (!m.postgres.ok) alerts.push({ level: 'critical', text: 'PostgreSQL tidak merespons' });
  for (const t of m.http) {
    if (!t.ok) alerts.push({ level: 'critical', text: `${t.url} down` });
  }
  return alerts;
}

export async function collectMetrics() {
  const [disk, postgres, http, memory] = await Promise.all([
    diskUsage(config.monitor.diskPath).catch((err) => ({ path: config.monitor.diskPath, error: err.message })),
    postgresStatus(),
    Promise.all(config.monitor.httpTargets.map(checkHttp)),
    memoryUsage(),
  ]);

  const metrics: any = {
    collectedAt: new Date().toISOString(),
    host: {
      hostname: os.hostname(),
      platform: `${os.type()} ${os.release()}`,
      arch: os.arch(),
      cpus: os.cpus().length,
      uptimeSeconds: Math.round(os.uptime()),
      loadavg: os.loadavg().map(round),
    },
    cpu: { percent: cpuPercent() },
    memory,
    disk,
    postgres,
    http,
  };
  metrics.alerts = buildAlerts(metrics);
  return metrics;
}

function record(m) {
  history.push({
    t: m.collectedAt,
    cpu: m.cpu.percent,
    ram: m.memory.percent,
    disk: m.disk.percent ?? null,
    load1: m.host.loadavg[0],
  });
  if (history.length > HISTORY_LIMIT) history.shift();
}

export function getHistory() {
  return history;
}

// Notifikasi hanya saat alert baru muncul atau naik level, dan saat alert pulih.
// Kunci alert mengabaikan angka, supaya "CPU 76%" lalu "CPU 81%" tidak dianggap dua alert berbeda.
let activeAlerts = new Map<string, string>(); // kunci -> teks terakhir

function alertKey(a: { level: string; text: string }) {
  return `${a.level}:${a.text.replace(/[\d.]+/g, '#')}`;
}

function notifyTransitions(alerts: Array<{ level: string; text: string }>) {
  const current = new Map<string, { level: string; text: string }>(alerts.map((a) => [alertKey(a), a]));
  for (const [key, a] of current) {
    if (activeAlerts.has(key)) continue;
    const icon = a.level === 'critical' ? '🔴' : '🟡';
    sendTelegram(`${icon} [${os.hostname()}] ${a.text}`);
  }
  for (const [key, text] of activeAlerts) {
    if (!current.has(key)) sendTelegram(`✅ [${os.hostname()}] pulih: ${text}`);
  }
  activeAlerts = new Map<string, string>([...current].map(([key, a]) => [key, a.text] as [string, string]));
}

export function startSampler() {
  const tick = async () => {
    try {
      const metrics = await collectMetrics();
      record(metrics);
      notifyTransitions(metrics.alerts);
    } catch (err) {
      console.error('[monitor] sampling gagal:', err.message);
    }
  };
  tick();
  const timer = setInterval(tick, config.monitor.intervalMs);
  timer.unref();
}
