import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { DataStore } from '../src/main/store.js';
import { ToolRegistry, internalTools } from '../src/main/tools.js';
import { SkillManager, parseSkill } from '../src/main/skills.js';
import { tempDir } from './helpers.js';

function setup(t, { permissions = {}, answer = true } = {}) {
  const asked = [];
  const store = new DataStore(tempDir(t));
  const registry = new ToolRegistry({ getPermissions: () => permissions, confirm: async (r) => { asked.push(r); return answer; } });
  registry.replaceSource('internal', internalTools({ getStore: () => store, sources: {}, startBriefing: () => 'ok' }));
  return { registry, store, asked, permissions };
}

test('appending money and memory runs without a prompt', async (t) => {
  const { registry, store, asked } = setup(t);
  assert.ok((await registry.run('add_transaction', { type: 'expense', amount: 60, category: 'อาหาร' })).ok);
  assert.ok((await registry.run('add_preference', { kind: 'dislike', text: 'ผักชี' })).ok);
  assert.equal(store.queryLedger().expense, 60);
  assert.equal(asked.length, 0);
});

test('destructive tools always ask, even when set to allow, and a "no" changes nothing', async (t) => {
  const { registry, store, asked } = setup(t, { permissions: { delete_transaction: 'allow', edit_memory: 'allow' }, answer: false });
  const { id } = store.addTransaction({ type: 'expense', amount: 5, category: 'x' });
  store.addFact('จำไว้');
  assert.equal((await registry.run('delete_transaction', { id })).ok, false);
  assert.equal((await registry.run('edit_memory', { file: 'profile', match: 'จำไว้' })).ok, false);
  assert.equal(asked.length, 2);
  assert.ok(asked.every((a) => a.destructive));
  assert.match(asked[0].preview, /จ่าย 5 บาท x/, 'the prompt shows what will be deleted, not just an id');
  assert.equal(asked[1].preview, 'จำไว้');
  assert.match((await registry.run('delete_transaction', { id: 'nope' })).text, /ไม่พบ/);
  assert.equal(asked.length, 2, 'nothing to delete means no prompt');
  assert.deepEqual([store.queryLedger().count, store.bullets('profile').length], [1, 1]);
});

test('denied tools are hidden from the model and refused; unattended runs refuse "ask" tools', async (t) => {
  const { registry, asked } = setup(t, { permissions: { get_news: 'deny', query_ledger: 'ask' } });
  assert.ok(!registry.schemas().some((s) => s.function.name === 'get_news'));
  assert.equal((await registry.run('get_news', {})).ok, false);
  assert.equal((await registry.run('query_ledger', {}, { interactive: false })).ok, false);
  assert.equal(asked.length, 0);
});

test('bad arguments are caught before running and every call leaves a trace', async (t) => {
  const { registry } = setup(t);
  assert.match(registry.validate('add_transaction', { type: 'expense', amount: '60', category: 'x' }), /amount/);
  assert.match(registry.validate('nope', {}), /ไม่มีเครื่องมือ/);
  await registry.run('add_transaction', { type: 'gift' });
  assert.deepEqual([registry.traces[0].tool, registry.traces[0].status], ['add_transaction', 'error']);
});

const until = async (check, ms = 5000) => {
  const end = Date.now() + ms;
  while (!check()) { if (Date.now() > end) throw new Error('timed out waiting'); await new Promise((r) => setTimeout(r, 25)); }
};

test('skills: frontmatter, toggle, script tool, scaffold and hot reload', async (t) => {
  const dir = path.join(tempDir(t), 'skills');
  fs.cpSync(path.resolve(import.meta.dirname, '../skills'), dir, { recursive: true });
  const registry = new ToolRegistry({ confirm: async () => true });
  const disabled = [];
  const llm = { chat: async () => ({ content: '```json\n{"name":"tea-timer","description":"จับเวลาชงชา","instructions":"ถามชนิดชาแล้วบอกเวลา"}\n```' }) };
  const skills = new SkillManager({ dir, getDisabled: () => disabled, registry, llm });
  skills.reload();
  assert.deepEqual(skills.active().map((s) => s.name).sort(), ['dice', 'meeting-summary']);

  const roll = await registry.run('skill__dice__roll', { count: 3, sides: 6 });
  assert.ok(roll.ok, roll.text);
  assert.equal(JSON.parse(roll.text).rolls.length, 3);
  assert.match((await registry.run('load_skill', { name: 'meeting-summary' })).text, /ห้ามเดา/);

  disabled.push('dice');
  skills.reload();
  assert.ok(!registry.tools.has('skill__dice__roll'));

  const draft = await skills.draft('จับเวลาชงชา');
  assert.ok(!fs.existsSync(path.join(dir, 'tea-timer')), 'a draft writes nothing');
  skills.create(draft);
  assert.equal(parseSkill(fs.readFileSync(path.join(dir, 'tea-timer/SKILL.md'), 'utf8')).description, 'จับเวลาชงชา');
  assert.throws(() => skills.create(draft), /อยู่แล้ว/);
  assert.throws(() => skills.create({ ...draft, name: '../evil' }));

  skills.watch();
  t.after(() => skills.watcher.close());
  await new Promise((r) => setTimeout(r, 200)); // macOS starts file events asynchronously
  fs.writeFileSync(path.join(dir, 'tea-timer/SKILL.md'), '---\ndescription: แก้แล้ว\n---\nใหม่');
  await until(() => skills.skills.find((s) => s.name === 'tea-timer')?.description === 'แก้แล้ว');

  fs.writeFileSync(path.join(dir, 'tea-timer/SKILL.md'), 'ไม่มี frontmatter');
  await until(() => skills.skills.find((s) => s.name === 'tea-timer')?.error);
  assert.ok(!skills.active().some((s) => s.name === 'tea-timer'), 'a broken skill is off, the rest keep working');
});
