// Percobaan koneksi ke database project, dibaca dari file kejadian yang ditulis
// deploy/pg-portal-access-log.sh (membaca log PostgreSQL sebagai root).
import fs from 'node:fs/promises';
import net from 'node:net';
import { config } from './config.js';
import { findProject, meta, validateName } from './db.js';

const MAX_LINES = 5000;

export interface AttemptItem {
  ts: string;
  result: string;
  ip: string | null;
  user: string | null;
  reason: string | null;
  registered: boolean;
}

export interface AttemptList {
  available: boolean;
  items: AttemptItem[];
  note: string | null;
}

function buildBlockList(cidrs: string[]): net.BlockList {
  const bl = new net.BlockList();
  for (const cidr of cidrs) {
    const [addr, prefix] = cidr.split('/');
    const family = net.isIP(addr);
    if (!family) continue;
    bl.addSubnet(addr, Number(prefix), family === 6 ? 'ipv6' : 'ipv4');
  }
  return bl;
}

export async function listAttempts(slug: string, limit = 100): Promise<AttemptList> {
  const project = await findProject(validateName(slug));
  let text: string;
  try {
    text = await fs.readFile(config.attemptsFile, 'utf8');
  } catch {
    return { available: false, items: [], note: 'Layanan pencatat percobaan belum aktif di server.' };
  }

  const lines = text.trimEnd().split('\n').filter(Boolean).slice(-MAX_LINES);
  const items: AttemptItem[] = [];
  for (let i = lines.length - 1; i >= 0 && items.length < limit; i--) {
    const [ts, result, ip, user, database, reason] = lines[i].split('\t');
    if (database !== project.db_name) continue;
    items.push({ ts, result, ip: ip || null, user: user || null, reason: reason || null, registered: false });
  }

  const { rows } = await meta.query('SELECT cidr FROM portal_access WHERE slug = $1', [project.slug]);
  const bl = buildBlockList(rows.map((r) => r.cidr));
  for (const item of items) {
    const family = item.ip ? net.isIP(item.ip) : 0;
    item.registered = Boolean(item.ip && family && bl.check(item.ip, family === 6 ? 'ipv6' : 'ipv4'));
  }
  return { available: true, items, note: null };
}
