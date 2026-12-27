// Readings from this computer, for widgets on every device. The server asks for them by name (server/src/system.js).
import { execFile } from 'node:child_process';
import { statfs } from 'node:fs/promises';
import os from 'node:os';

const GB = 1024 ** 3;
const round = (n, digits = 1) => Number(n.toFixed(digits));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const windows = process.platform === 'win32';

const command = (file, args) => new Promise((resolve, reject) => {
  if (!windows) { reject(new Error('อ่านได้บน Windows เท่านั้น')); return; }
  execFile(file, args, { windowsHide: true, timeout: 8000 }, (err, stdout) => (err ? reject(new Error(err.code === 'ENOENT' ? `ไม่มี ${file} ในเครื่องนี้` : `${file} ไม่ตอบ`)) : resolve(stdout)));
});

/** The first row of `netstat -e` is bytes received and sent. Its label is translated, so only the numbers are read. */
export const parseTraffic = (text) => { const m = /^[^\d\n]+?(\d+)[ \t]+(\d+)[ \t]*\r?$/m.exec(text); if (!m) throw new Error('อ่าน netstat ไม่ได้'); return { down: Number(m[1]), up: Number(m[2]) }; };
export function parseGpu(line) {
  const [name, ...rest] = line.trim().split(/\r?\n/)[0].split(', ');
  const [percent, temperature, usedMB, totalMB] = rest.map((x) => (Number.isFinite(Number(x)) ? Number(x) : null));
  return { percent, temperature, usedGB: round(usedMB / 1024), totalGB: round(totalMB / 1024), name };
}

const busy = () => os.cpus().reduce((sum, { times }) => ({ idle: sum.idle + times.idle, all: sum.all + Object.values(times).reduce((a, b) => a + b, 0) }), { idle: 0, all: 0 });
const drives = windows ? [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map((d) => [d, `${d}:\\`]) : [['C', '/']];

export const SYSTEM = {
  cpu: async () => {
    const a = busy();
    await wait(500);
    const b = busy();
    return { percent: Math.round(100 * (1 - (b.idle - a.idle) / Math.max(1, b.all - a.all))), cores: os.cpus().length, model: os.cpus()[0]?.model.trim() };
  },
  memory: () => {
    const used = os.totalmem() - os.freemem();
    return { usedPercent: Math.round((100 * used) / os.totalmem()), usedGB: round(used / GB), freeGB: round(os.freemem() / GB), totalGB: round(os.totalmem() / GB) };
  },
  gpu: async () => parseGpu(await command('nvidia-smi', ['--query-gpu=name,utilization.gpu,temperature.gpu,memory.used,memory.total', '--format=csv,noheader,nounits'])),
  disk: async () => Object.fromEntries((await Promise.all(drives.map(async ([name, root]) => {
    const s = await statfs(root).catch(() => null);
    return s?.blocks ? [name, { usedPercent: Math.round(100 * (1 - s.bavail / s.blocks)), freeGB: round((s.bavail * s.bsize) / GB), totalGB: round((s.blocks * s.bsize) / GB) }] : null;
  }))).filter(Boolean)),
  network: async () => {
    const a = parseTraffic(await command('netstat', ['-e']));
    const from = performance.now();
    await wait(1000);
    const b = parseTraffic(await command('netstat', ['-e']));
    const mbps = (bytes) => round(Math.max(0, bytes) * 8 / 1000 / (performance.now() - from));
    return { downMbps: mbps(b.down - a.down), upMbps: mbps(b.up - a.up) };
  },
  battery: async () => {
    const text = await command('powershell', ['-NoProfile', '-Command', '$b = Get-CimInstance Win32_Battery | Select-Object -First 1; "$($b.EstimatedChargeRemaining) $($b.BatteryStatus)"']);
    const [percent, status] = text.trim().split(' ').map(Number);
    if (!status) throw new Error('เครื่องนี้ไม่มีแบตเตอรี่');
    return { percent, charging: status !== 1 };
  },
  uptime: () => ({ hours: round(os.uptime() / 3600), days: round(os.uptime() / 86400) }),
};
