import path from 'node:path';
import { parseEnv } from 'node:util';
import { atomicWrite, readText } from './files.js';

export const SECRET_NAMES = ['GROQ_API_KEY', 'OPENROUTER_API_KEY', 'DISCORD_BOT_TOKEN'];

// Order: DPAPI store (Electron safeStorage, bound to this Windows user) -> .env. Values never reach the renderer.
export class Secrets {
  constructor({ file, envFile, safeStorage }) {
    Object.assign(this, { file, safeStorage });
    this.env = envFile ? parseEnv(readText(envFile)) : {};
    this.stored = JSON.parse((file && readText(file)) || '{}');
    this.values = {};
  }

  // Decrypts once at startup so get() can stay synchronous.
  async load() {
    for (const [name, encrypted] of Object.entries(this.stored)) {
      try {
        this.values[name] = (await this.safeStorage.decryptStringAsync(Buffer.from(encrypted, 'base64'))).result;
      } catch { /* encrypted by another Windows user or machine: .env still applies */ }
    }
    return this;
  }

  get(name) { return this.values[name] || this.env[name] || undefined; }

  async set(name, value) {
    if (!/^[A-Z][A-Z0-9_]{2,63}$/.test(name)) throw new Error('ชื่อ secret ต้องเป็น A-Z, 0-9, _');
    value = value?.trim();
    if (value && !(await this.safeStorage?.isAsyncEncryptionAvailable())) throw new Error('เครื่องนี้เข้ารหัส (DPAPI) ไม่ได้ ให้ใช้ไฟล์ .env แทน');
    const encrypted = value && (await this.safeStorage.encryptStringAsync(value)).toString('base64');
    if (value) { this.stored[name] = encrypted; this.values[name] = value; } else { delete this.stored[name]; delete this.values[name]; }
    atomicWrite(this.file, JSON.stringify(this.stored, null, 2));
  }

  names() { return [...new Set([...SECRET_NAMES, ...Object.keys(this.stored), ...Object.keys(this.env)])]; }
  status() { return this.names().map((name) => ({ name, source: this.values[name] ? 'dpapi' : this.env[name] ? 'env' : null })); }
  all() { return this.names().map((n) => this.get(n)).filter(Boolean); }

  // Replaces ${NAME} in MCP env/header values.
  expand(text) {
    return text.replace(/\$\{([A-Z0-9_]+)\}/g, (_, name) => {
      const value = this.get(name);
      if (!value) throw new Error(`ยังไม่ได้ตั้ง secret ${name}`);
      return value;
    });
  }
}
