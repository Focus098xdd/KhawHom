import fs from 'node:fs';
import path from 'node:path';
import { localDate } from './files.js';

// One JSON object per line. `redact` returns the live secret values so none can reach disk.
export function createLogger(dir, { redact = () => [], echo = false } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const write = (level, event, data = {}) => {
    let line = JSON.stringify({ t: new Date().toISOString(), level, event, ...data });
    for (const secret of redact()) if (secret.length >= 8) line = line.replaceAll(secret, '[redacted]');
    if (echo) console.log(line);
    try { fs.appendFileSync(path.join(dir, `khawhom-${localDate()}.jsonl`), `${line}\n`); } catch (err) { console.error('log write failed', err.message); }
  };
  return { info: (e, d) => write('info', e, d), warn: (e, d) => write('warn', e, d), error: (e, d) => write('error', e, d) };
}
