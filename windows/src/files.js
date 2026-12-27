import fs from 'node:fs';
import path from 'node:path';

// Write-then-rename so a crash never leaves a half-written file; keeps the previous version as .bak.
export function atomicWrite(file, text, { backup = false } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (backup && fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak`);
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
  } catch (err) { fs.rmSync(tmp, { force: true }); throw err; }
}

export const readText = (file) => {
  try { return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); } catch (err) {
    if (err.code === 'ENOENT') return '';
    throw err;
  }
};

// Local calendar date, not UTC: 01:00 in Bangkok must not land on yesterday.
export const localDate = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
