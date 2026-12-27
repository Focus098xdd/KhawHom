import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite, readText } from './files.js';

const CODE_MINUTES = 10;
const CODE_TRIES = 5;
const hash = (text) => createHash('sha256').update(String(text)).digest('hex');

/** The paired phones and PCs. A device proves itself with a token; only its hash is kept. */
export class Devices {
  constructor(dir) {
    this.file = path.join(dir, 'devices.json');
    this.codeFile = path.join(dir, 'pairing.json'); // a file, so `npm run pair` can make a code while the server runs
  }

  #all() { return JSON.parse(readText(this.file) || '[]'); }
  #save(list) { atomicWrite(this.file, JSON.stringify(list, null, 2), { mode: 0o600 }); }

  list() { return this.#all().map(({ tokenHash, ...device }) => device); }
  find(token) { const wanted = hash(token); return this.#all().find((d) => d.tokenHash === wanted); }
  remove(id) { this.#save(this.#all().filter((d) => d.id !== id)); }

  /** A new code replaces the old one. It works once, for ten minutes. */
  newCode() {
    const code = String(randomInt(10 ** 8)).padStart(8, '0');
    atomicWrite(this.codeFile, JSON.stringify({ code, tries: CODE_TRIES, expires: Date.now() + CODE_MINUTES * 60_000 }), { mode: 0o600 });
    return code;
  }

  redeem(code, { name, platform } = {}) {
    const open = JSON.parse(readText(this.codeFile) || 'null');
    if (!open || open.expires < Date.now()) throw new Error('โค้ดหมดอายุหรือยังไม่ได้สร้าง สร้างโค้ดใหม่ก่อน');
    if (hash(String(code).replace(/\D/g, '')) !== hash(open.code)) {
      if (--open.tries > 0) atomicWrite(this.codeFile, JSON.stringify(open), { mode: 0o600 }); else fs.rmSync(this.codeFile);
      throw new Error(open.tries > 0 ? 'โค้ดไม่ถูกต้อง' : 'ใส่โค้ดผิดหลายครั้ง สร้างโค้ดใหม่ก่อน');
    }
    fs.rmSync(this.codeFile);
    const token = randomBytes(32).toString('base64url');
    const device = { id: randomUUID().slice(0, 8), name: String(name || 'อุปกรณ์').slice(0, 60), platform: platform === 'windows' ? 'windows' : 'android', addedAt: new Date().toISOString(), tokenHash: hash(token) };
    this.#save([...this.#all(), device]);
    return { token, device };
  }
}
