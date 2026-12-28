import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { DataStore } from '../src/store.js';
import { ToolRegistry, internalTools } from '../src/tools.js';
import { SkillManager, parseSkill } from '../src/skills.js';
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

test('the current money can be set by voice and is reported with the ledger', async (t) => {
  const { registry, asked } = setup(t);
  assert.ok((await registry.run('update_wallet', { balance: 500 })).ok);
  await registry.run('add_transaction', { type: 'expense', amount: 60, category: 'อาหาร' });
  assert.deepEqual(JSON.parse((await registry.run('query_ledger', {})).text).wallets, [{ name: 'เงินสด', primary: true, balance: 440 }, { name: 'ธนาคาร', primary: false, balance: null }]);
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
  assert.deepEqual(skills.active().map((s) => s.name).sort(), ['dice', 'meeting-summary', 'skill-creator']);

  const roll = await registry.run('skill__dice__roll', { count: 3, sides: 6 });
  assert.ok(roll.ok, roll.text);
  assert.equal(JSON.parse(roll.text).rolls.length, 3);
  assert.match((await registry.run('load_skill', { name: 'meeting-summary' })).text, /ห้ามเดา/);

  disabled.push('dice');
  skills.reload();
  assert.ok(!registry.tools.has('skill__dice__roll'));

  const draft = await skills.draft('จับเวลาชงชา');
  assert.ok(!fs.existsSync(path.join(dir, 'tea-timer')), 'a draft writes nothing');
  skills.save(draft);
  assert.equal(parseSkill(fs.readFileSync(path.join(dir, 'tea-timer/SKILL.md'), 'utf8')).description, 'จับเวลาชงชา');
  assert.throws(() => skills.save(draft), /อยู่แล้ว/);
  assert.throws(() => skills.save({ ...draft, name: '../evil' }));

  skills.watch();
  t.after(() => skills.watcher.close());
  await new Promise((r) => setTimeout(r, 200)); // macOS starts file events asynchronously
  fs.writeFileSync(path.join(dir, 'tea-timer/SKILL.md'), '---\ndescription: แก้แล้ว\n---\nใหม่');
  await until(() => skills.skills.find((s) => s.name === 'tea-timer')?.description === 'แก้แล้ว');

  fs.writeFileSync(path.join(dir, 'tea-timer/SKILL.md'), 'ไม่มี frontmatter');
  await until(() => skills.skills.find((s) => s.name === 'tea-timer')?.error);
  assert.ok(!skills.active().some((s) => s.name === 'tea-timer'), 'a broken skill is off, the rest keep working');
});

test('skills improve from advice: approved every time, old text kept, scripts and name untouched', async (t) => {
  const dir = path.join(tempDir(t), 'skills');
  fs.cpSync(path.resolve(import.meta.dirname, '../skills'), dir, { recursive: true });
  const asked = [];
  let answer = true;
  const sent = [];
  const registry = new ToolRegistry({ getPermissions: () => ({ update_skill: 'allow' }), confirm: async (r) => { asked.push(r); return answer; } });
  const llm = { chat: async ({ messages }) => { sent.push(messages[1].content); return { content: '{"name":"renamed","description":"ทอยลูกเต๋าแบบใหม่","instructions":"ทอยแล้วบอกผลสั้น ๆ","example":"ทอยเต๋าให้หน่อย"}' }; } };
  const skills = new SkillManager({ dir, getDisabled: () => [], registry, llm });
  skills.reload();
  const draft = await skills.draft('ตอบสั้นลง', { name: 'dice', description: 'เดิมของเดิม', instructions: 'ขั้นตอนเดิมทั้งหมด' });
  assert.equal(draft.name, 'dice');
  assert.match(sent[0], /ขั้นตอนเดิมทั้งหมด.*ตอบสั้นลง/);
  const file = path.join(dir, 'dice/SKILL.md');
  const before = fs.readFileSync(file, 'utf8');
  answer = false;
  assert.equal((await registry.run('update_skill', draft)).ok, false);
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'nothing changes without a yes, even when set to allow');
  assert.match(asked[0].preview, /^dice\nทอยลูกเต๋าแบบใหม่\n\nทอยแล้วบอกผลสั้น ๆ$/);
  answer = true;
  assert.ok((await registry.run('update_skill', draft)).ok);
  assert.equal(fs.readFileSync(`${file}.bak`, 'utf8'), before);
  assert.ok(registry.tools.has('skill__dice__roll'));
  assert.match((await registry.run('update_skill', { ...draft, name: 'no-such' })).text, /ไม่มีสกิล/);
  assert.equal(asked.length, 2, 'a missing skill is refused before asking');
});

test('homework is noted and ticked off without a prompt; changing or deleting it asks and shows what changes', async (t) => {
  const { registry, store, asked } = setup(t);
  const { id } = JSON.parse((await registry.run('add_note', { text: 'หน้า 20', subject: 'คณิต' })).text);
  assert.equal(JSON.parse((await registry.run('list_notes', {})).text)[0].id, id);
  assert.ok((await registry.run('finish_note', { id })).ok);
  assert.equal((await registry.run('list_notes', {})).text, '[]');
  assert.equal(asked.length, 0);
  await registry.run('edit_note', { id, due: '2026-12-31' });
  assert.equal(asked[0].preview, 'คณิต / หน้า 20\n→ คณิต / หน้า 20 / กำหนด 2026-12-31');
  await registry.run('edit_note', { id });
  assert.match(asked[1].preview, /^ลบ: คณิต/);
  assert.equal(store.notes().length, 0);
});
