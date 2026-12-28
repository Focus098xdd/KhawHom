import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/** Downloads a release file into dir. It gets its real name only once its checksum matches. */
export async function download({ url, name, sha256 }, dir) {
  const file = path.join(dir, path.basename(name));
  fs.rmSync(dir, { recursive: true, force: true }); // an older download
  fs.mkdirSync(dir, { recursive: true });
  const res = await fetch(url, { signal: AbortSignal.timeout(30 * 60_000) });
  if (!res.ok) throw new Error(`ดาวน์โหลดอัปเดตไม่ได้ (HTTP ${res.status})`);
  const hash = createHash('sha256');
  await pipeline(Readable.fromWeb(res.body), async function* (chunks) { for await (const c of chunks) { hash.update(c); yield c; } }, fs.createWriteStream(`${file}.part`));
  if (hash.digest('hex') !== sha256) { fs.rmSync(`${file}.part`); throw new Error('ไฟล์อัปเดตไม่ตรงกับที่ GitHub บอก จึงไม่ติดตั้ง'); }
  fs.renameSync(`${file}.part`, file);
  return file;
}

/** Whether the setup program put the app in this folder for this Windows user only. One for every user needs an administrator's answer. */
export const installedForMe = (folder) => new Promise((resolve) => {
  // The name electron-builder derives from the appId "KhawHom".
  execFile('reg', ['query', 'HKCU\\Software\\cd75d60c-1d1c-511c-9323-4d757e9de2f9', '/v', 'InstallLocation'], { windowsHide: true }, (err, out) => resolve(!err && out.toLowerCase().includes(folder.toLowerCase())));
});

/** Puts the new portable program where the running one is. Windows lets a running program be renamed, not overwritten. */
export function swapPortable(file, running) {
  const old = `${running}.old`;
  fs.rmSync(old, { force: true });
  fs.renameSync(running, old);
  try { fs.copyFileSync(file, running); } catch (err) { fs.rmSync(running, { force: true }); fs.renameSync(old, running); throw err; }
}
