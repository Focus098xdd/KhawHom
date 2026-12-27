import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ConfigStore, SCHEMAS, validateConfig } from '../src/main/config.js';
import { tempDir } from './helpers.js';

const examples = path.resolve(import.meta.dirname, '../config');
const example = (name) => JSON.parse(fs.readFileSync(path.join(examples, `${name}.example.json`), 'utf8'));

test('every shipped example is valid', () => {
  for (const name of Object.keys(SCHEMAS)) assert.deepEqual(validateConfig(name, example(name)), [], name);
});

test('app config rejects unknown providers, missing models, typos and relative data folders', () => {
  const bad = example('app');
  bad.chains.chat = [{ provider: 'nope', model: 'x' }, { provider: 'groq' }];
  bad.dataDir = 'data';
  const problems = validateConfig('app', bad).join('\n');
  assert.match(problems, /ไม่มี provider "nope"/);
  assert.match(problems, /chat\/1 ต้องมี model/);
  assert.match(problems, /dataDir/);
  assert.match(validateConfig('app', { ...example('app'), retyr: {} }).join(), /retyr/);
});

test('shortcut and briefing configs reject bad values', () => {
  const sc = example('shortcuts');
  sc.bindings[0].trigger.windowMs = 5;
  assert.notDeepEqual(validateConfig('shortcuts', sc), []);
  const br = example('briefing');
  assert.notDeepEqual(validateConfig('briefing', { ...br, guild_id: '12ab' }), []);
  assert.notDeepEqual(validateConfig('briefing', { ...br, schedule: { ...br.schedule, time: '25:00' } }), []);
});

test('mcp config accepts stdio or url servers but not a mix', () => {
  assert.deepEqual(validateConfig('mcp', { mcpServers: { a: { command: 'npx' }, b: { url: 'http://x/mcp', transport: 'sse' } } }), []);
  assert.notDeepEqual(validateConfig('mcp', { mcpServers: { a: { command: 'npx', url: 'http://x' } } }), []);
});

test('first run copies examples; a broken user file is reported and never overwritten', (t) => {
  const dir = tempDir(t);
  const store = new ConfigStore(dir, examples);
  assert.deepEqual(store.errors, {});
  assert.ok(fs.existsSync(path.join(dir, 'shortcuts.json')));

  fs.writeFileSync(path.join(dir, 'app.json'), '{ "dataDir": ');
  const again = new ConfigStore(dir, examples);
  assert.ok(again.errors.app);
  assert.deepEqual(again.get('app'), example('app'));
  assert.equal(fs.readFileSync(path.join(dir, 'app.json'), 'utf8'), '{ "dataDir": ');
});

test('save validates first and keeps a backup', (t) => {
  const dir = tempDir(t);
  const store = new ConfigStore(dir, examples);
  assert.throws(() => store.save('app', { dataDir: 1 }));
  store.save('app', { ...store.get('app'), disabledSkills: ['dice'] });
  assert.deepEqual(new ConfigStore(dir, examples).get('app').disabledSkills, ['dice']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'app.json.bak'), 'utf8')).disabledSkills, []);
});
