export interface ParsedUserAgent {
  browser: string;
  os: string;
  device: string;
  bot: boolean;
}

// Parser User-Agent sederhana (tanpa dependency). Cukup untuk halaman aktivitas,
// bukan untuk keperluan analitik presisi.
export function parseUserAgent(ua = ''): ParsedUserAgent {
  const s = String(ua || '').slice(0, 512);
  if (!s) return { browser: 'Tidak diketahui', os: 'Tidak diketahui', device: 'Tidak diketahui', bot: false };

  const bot = /bot|crawl|spider|slurp|curl|wget|python|go-http|okhttp|headless|facebookexternalhit|preview/i.test(s);

  let os = 'Tidak diketahui';
  let m: RegExpMatchArray | null;
  if ((m = s.match(/Windows NT (\d+\.\d+)/))) {
    const map: Record<string, string> = { '10.0': 'Windows 10/11', '6.3': 'Windows 8.1', '6.2': 'Windows 8', '6.1': 'Windows 7' };
    os = map[m[1]] ?? `Windows NT ${m[1]}`;
  } else if ((m = s.match(/Android (\d+(\.\d+)?)/))) {
    os = `Android ${m[1]}`;
  } else if ((m = s.match(/(iPhone|iPad|iPod).*OS (\d+[_.]\d+)/))) {
    os = `${m[1] === 'iPad' ? 'iPadOS' : 'iOS'} ${m[2].replace('_', '.')}`;
  } else if ((m = s.match(/Mac OS X (\d+[_.]\d+)/))) {
    os = `macOS ${m[1].replace('_', '.')}`;
  } else if (/CrOS/.test(s)) {
    os = 'ChromeOS';
  } else if (/Linux/.test(s)) {
    os = 'Linux';
  }

  let browser = 'Tidak diketahui';
  if ((m = s.match(/Edg(?:e|A|iOS)?\/(\d+)/))) browser = `Edge ${m[1]}`;
  else if ((m = s.match(/OPR\/(\d+)/))) browser = `Opera ${m[1]}`;
  else if ((m = s.match(/SamsungBrowser\/(\d+)/))) browser = `Samsung Internet ${m[1]}`;
  else if ((m = s.match(/(?:Firefox|FxiOS)\/(\d+)/))) browser = `Firefox ${m[1]}`;
  else if ((m = s.match(/Chrome\/(\d+)/))) browser = `Chrome ${m[1]}`;
  else if ((m = s.match(/CriOS\/(\d+)/))) browser = `Chrome ${m[1]}`;
  else if ((m = s.match(/Version\/(\d+(\.\d+)?).*Safari/))) browser = `Safari ${m[1]}`;
  else if ((m = s.match(/^([A-Za-z-]+)\//))) browser = m[1];

  let device = 'Desktop';
  if (bot) device = 'Bot';
  else if (/iPad|Tablet/i.test(s) || (/Android/.test(s) && !/Mobile/.test(s))) device = 'Tablet';
  else if (/Mobi|iPhone|iPod|Android.*Mobile/i.test(s)) device = 'Mobile';

  return { browser, os, device, bot };
}
