import { atomicWrite, readText } from './files.js';

export const SECRET_NAMES = ['GROQ_API_KEY', 'OPENROUTER_API_KEY', 'DISCORD_BOT_TOKEN', 'DISCORD_CLIENT_SECRET', 'MQTT_PASSWORD', 'GITHUB_TOKEN'];
const FROM_ENV = /_(KEY|TOKEN|PASSWORD|SECRET)$/; // the rest of the environment is not ours to list

// Order: keys saved in an app -> environment (.env). Saved keys sit in one file only the server's user can read, like .env itself.
// Values are never sent to a device.
export class Secrets {
  constructor({ file, env = {} }) {
    this.file = file;
    this.env = Object.fromEntries(Object.entries(env).filter(([name, value]) => FROM_ENV.test(name) && value));
    this.stored = JSON.parse((file && readText(file)) || '{}');
  }

  get(name) { return this.stored[name] || this.env[name] || undefined; }

  set(name, value) {
    if (!/^[A-Z][A-Z0-9_]{2,63}$/.test(name)) throw new Error('ชื่อ secret ต้องเป็น A-Z, 0-9, _');
    const next = { ...this.stored, [name]: value?.trim() || undefined };
    atomicWrite(this.file, JSON.stringify(next, null, 2), { mode: 0o600 });
    this.stored = next;
  }

  names() { return [...new Set([...SECRET_NAMES, ...Object.keys(this.stored), ...Object.keys(this.env)])]; }
  status() { return this.names().map((name) => ({ name, source: this.stored[name] ? 'server' : this.env[name] ? 'env' : null })); }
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
