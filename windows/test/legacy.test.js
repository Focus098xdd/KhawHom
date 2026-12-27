import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ConfigStore } from '../src/config.js';
import { adoptDeviceSettings, collectOldData, findOldData } from '../src/legacy.js';

const examples = path.resolve(import.meta.dirname, '../config');
const example = JSON.parse(fs.readFileSync(path.join(examples, 'device.example.json'), 'utf8'));

function oldInstall(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'khawhom-old-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const put = (name, value) => { const file = path.join(root, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value)); };
  put('config/app.json', {
    dataDir: path.join(root, 'data'), providers: {}, ui: { showProvider: false, releaseAfterMinutes: 9 },
    voice: { ...example.voice, language: 'th', speakTyped: true, rate: 1.2, inputDevice: 'mic-1' },
  });
  put('config/shortcuts.json', { bindings: [] });
  put('.env', 'GROQ_API_KEY=old\nOPENROUTER_API_KEY=from-env\n');
  put('secrets.json', { GROQ_API_KEY: 'saved' });
  put('data/finance/ledger.jsonl', '{"id":"1"}\n');
  put('data/conversations/2026-12-01.md', 'hi');
  put('data/conversations/notes.txt', 'no');
  put('skills/mine/SKILL.md', 'x');
  put('skills/mine/SKILL.md.bak', 'old');
  return root;
}

test('the old data, settings and keys are gathered, and the originals are left alone', async (t) => {
  const root = oldInstall(t);
  assert.equal(findOldData(root), path.join(root, 'data'));
  const { files, configs, keys } = await collectOldData(root, { secretsFile: path.join(root, 'secrets.json'), decrypt: async (x) => `plain-${x}` });
  assert.deepEqual(Object.keys(files).sort(), ['conversations/2026-12-01.md', 'finance/ledger.jsonl', 'skills/mine/SKILL.md']);
  assert.deepEqual(configs, { app: { providers: {}, voice: { language: 'th', speakTyped: true, rate: 1.2 }, ui: { showProvider: false } } });
  assert.deepEqual(keys, { GROQ_API_KEY: 'plain-saved', OPENROUTER_API_KEY: 'from-env' });
  assert.ok(fs.existsSync(path.join(root, 'data/finance/ledger.jsonl')));
});

test('this PC keeps its microphone and shortcuts, once', (t) => {
  const root = oldInstall(t);
  const dir = path.join(root, 'new');
  adoptDeviceSettings(root, dir, example);
  const configs = new ConfigStore(dir, examples);
  assert.deepEqual(configs.errors, {});
  assert.deepEqual([configs.get('device').voice.inputDevice, configs.get('device').releaseAfterMinutes, configs.get('shortcuts').bindings], ['mic-1', 9, []]);
  configs.save('device', { ...configs.get('device'), url: 'my-server' });
  adoptDeviceSettings(root, dir, example);
  assert.equal(new ConfigStore(dir, examples).get('device').url, 'my-server');
});

test('a new install has nothing to move, and bad settings are refused', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'khawhom-new-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.equal(findOldData(root), null);
  adoptDeviceSettings(root, root, example);
  const configs = new ConfigStore(root, examples);
  assert.deepEqual([configs.errors, configs.get('device')], [{}, example]);
  const bad = structuredClone(configs.get('shortcuts'));
  bad.bindings[0].trigger.windowMs = 5;
  assert.throws(() => configs.save('shortcuts', bad), /windowMs/);
});
