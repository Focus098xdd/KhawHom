// Version 0.1 kept everything on this PC. This finds it, so it can move to the server. Nothing here is changed or deleted.
import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { atomicWrite, readText } from './files.js';

const DATA_FILES = ['finance/ledger.jsonl', 'finance/wallets.json', 'preferences/likes.md', 'memory/profile.md', 'memory/learned.json'];
const DEVICE_VOICE = ['handsFree', 'bargeIn', 'inputDevice', 'outputDevice', 'vad'];
const json = (file) => { try { return JSON.parse(readText(file) || 'null'); } catch { return null; } };
const filesIn = (dir, want = () => true) => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter((f) => f.isFile() && want(f.name)).map((f) => f.name) : []);

/** The old data folder, or null when there is nothing to move. root is the project folder, where 0.1 had its config. */
export function findOldData(root) {
  const dir = json(path.join(root, 'config/app.json'))?.dataDir;
  return dir && fs.existsSync(path.join(dir, DATA_FILES[0])) ? dir : null;
}

/** First start after 0.1: this PC keeps its shortcuts, microphone and speaker. */
export function adoptDeviceSettings(root, configDir, example) {
  const old = path.join(root, 'config');
  const shortcuts = path.join(configDir, 'shortcuts.json');
  if (!fs.existsSync(shortcuts) && fs.existsSync(path.join(old, 'shortcuts.json'))) atomicWrite(shortcuts, readText(path.join(old, 'shortcuts.json')));
  const device = path.join(configDir, 'device.json');
  const app = json(path.join(old, 'app.json'));
  if (fs.existsSync(device) || !app?.voice) return;
  const kept = Object.fromEntries(DEVICE_VOICE.filter((k) => app.voice[k] !== undefined).map((k) => [k, app.voice[k]]));
  atomicWrite(device, `${JSON.stringify({ ...example, voice: { ...example.voice, ...kept }, releaseAfterMinutes: app.ui?.releaseAfterMinutes ?? example.releaseAfterMinutes }, null, 2)}\n`);
}

/** Everything to send, as { files, configs, keys }. */
export async function collectOldData(root, { secretsFile, decrypt }) {
  const dir = findOldData(root);
  if (!dir) throw new Error('ไม่พบข้อมูลเดิม');
  const files = {};
  const add = (from, name) => { const text = readText(path.join(from, name)); if (text) files[name] = text; };
  for (const name of DATA_FILES) add(dir, name);
  for (const name of filesIn(path.join(dir, 'conversations'), (n) => /^[\w-]+\.md$/.test(n))) add(dir, `conversations/${name}`);
  const skills = path.join(root, 'skills');
  for (const skill of fs.existsSync(skills) ? fs.readdirSync(skills) : []) {
    for (const name of filesIn(path.join(skills, skill), (n) => /^[\w-][\w.-]*$/.test(n) && !n.endsWith('.bak'))) add(root, `skills/${skill}/${name}`);
  }

  const configs = {};
  for (const name of ['app', 'mcp', 'briefing', 'widgets']) {
    const value = json(path.join(root, `config/${name}.json`));
    if (value) configs[name] = value;
  }
  if (configs.app) {
    const { dataDir, voice, ui, ...app } = configs.app;
    configs.app = { ...app, voice: Object.fromEntries(Object.entries(voice).filter(([k]) => !DEVICE_VOICE.includes(k))), ui: { showProvider: ui.showProvider } };
  }

  const keys = Object.fromEntries(Object.entries(parseEnv(readText(path.join(root, '.env')))).filter(([name, value]) => value && /^[A-Z][A-Z0-9_]{2,63}$/.test(name)));
  for (const [name, encrypted] of Object.entries(json(secretsFile) ?? {})) keys[name] = await decrypt(encrypted); // these won over .env before, too
  return { files, configs, keys };
}
