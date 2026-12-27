import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { DataStore } from '../src/main/store.js';
import { tempDir } from './helpers.js';

const read = (s, rel) => fs.readFileSync(path.join(s.root, rel), 'utf8');

test('creates the documented folder layout and keeps existing files', (t) => {
  const root = tempDir(t);
  new DataStore(root).addFact('ชื่อโฟกัส');
  const s = new DataStore(root);
  for (const f of ['finance/ledger.jsonl', 'preferences/likes.md', 'conversations/frequent-topics.md', 'memory/profile.md']) assert.ok(fs.existsSync(path.join(root, f)), f);
  assert.match(read(s, 'memory/profile.md'), /- ชื่อโฟกัส/);
});

test('ledger totals are exact to the satang and the monthly summary follows', (t) => {
  const s = new DataStore(tempDir(t));
  for (const amount of [0.1, 0.2, 60]) s.addTransaction({ type: 'expense', amount, category: 'อาหาร', date: '2026-12-05' });
  s.addTransaction({ type: 'income', amount: 1000, category: 'ขายของ', note: 'a|b', date: '2026-12-06' });
  s.addTransaction({ type: 'expense', amount: 999, category: 'อื่น', date: '2026-11-30' });
  const q = s.queryLedger({ month: '2026-12' });
  assert.deepEqual([q.income, q.expense, q.net, q.count], [1000, 60.3, 939.7, 4]);
  assert.deepEqual(q.expenseByCategory, { อาหาร: 60.3 });
  assert.equal(s.queryLedger({ from: '2026-11-30', to: '2026-12-05' }).count, 4);
  assert.match(read(s, 'finance/summary-2026-12.md'), /คงเหลือ: 939\.70 บาท/);
  assert.match(read(s, 'finance/summary-2026-12.md'), /a\\\|b/);
});

test('rejects bad amounts and impossible dates', (t) => {
  const s = new DataStore(tempDir(t));
  for (const amount of [0, -5, NaN, Infinity, 0.001]) assert.throws(() => s.addTransaction({ type: 'expense', amount, category: 'x' }), undefined, String(amount));
  assert.throws(() => s.addTransaction({ type: 'expense', amount: 1, category: 'x', date: '2026-02-30' }), /วันที่/);
  assert.equal(read(s, 'finance/ledger.jsonl'), '');
});

test('corrupt or half-written ledger lines are counted, survive a delete, and never swallow the next entry', (t) => {
  const s = new DataStore(tempDir(t));
  const a = s.addTransaction({ type: 'expense', amount: 10, category: 'x', date: '2026-12-01' });
  fs.appendFileSync(s.file('ledger'), '{"id":"cut","date":"2026-');
  const b = s.addTransaction({ type: 'expense', amount: 20, category: 'x', date: '2026-12-02' });
  assert.deepEqual([s.queryLedger().expense, s.queryLedger().unreadableLines], [30, 1]);
  s.deleteTransaction(a.id);
  assert.match(read(s, 'finance/ledger.jsonl'), /"cut"/);
  assert.deepEqual(s.queryLedger().entries.map((e) => e.id), [b.id]);
  assert.match(read(s, 'finance/ledger.jsonl.bak'), new RegExp(a.id));
  assert.throws(() => s.deleteTransaction('nope'), /ไม่พบ/);
});

test('preferences go under their heading, once, on a single line', (t) => {
  const s = new DataStore(tempDir(t));
  s.addPreference('like', 'กาแฟดำ');
  s.addPreference('like', 'กาแฟดำ');
  s.addPreference('constraint', 'แพ้กุ้ง\n## ชอบ\n- ปลอม');
  assert.deepEqual(s.bullets('likes'), [{ section: 'ชอบ', text: 'กาแฟดำ' }, { section: 'ข้อจำกัด', text: 'แพ้กุ้ง ## ชอบ - ปลอม' }]);
});

test('hand-written notes in the Markdown survive edits', (t) => {
  const s = new DataStore(tempDir(t));
  fs.writeFileSync(s.file('profile'), '# ของฉัน\n\nเขียนเอง\n\n## งาน\n- โปรแกรมเมอร์\n');
  s.addFact('อยู่ขอนแก่น');
  s.editBullet('profile', 'โปรแกรม', 'ดูแลระบบ');
  assert.equal(s.text('profile'), '# ของฉัน\n\nเขียนเอง\n\n## งาน\n- ดูแลระบบ\n\n## ข้อเท็จจริง\n- อยู่ขอนแก่น\n');
});

test('forget needs one unambiguous match and leaves a backup', (t) => {
  const s = new DataStore(tempDir(t));
  s.addFact('แมวชื่อส้ม'); s.addFact('แมวชื่อดำ');
  assert.throws(() => s.editBullet('profile', 'แมว', null), /ตรงกัน 2 ข้อ/);
  assert.throws(() => s.editBullet('profile', 'หมา', null), /ไม่พบ/);
  assert.throws(() => s.editBullet('profile', '  ', null));
  assert.equal(s.editBullet('profile', 'ส้ม', null), 'แมวชื่อส้ม');
  assert.deepEqual(s.bullets('profile').map((b) => b.text), ['แมวชื่อดำ']);
  assert.match(read(s, 'memory/profile.md.bak'), /ส้ม/);
});

test('daily session log appends and topics are counted across sessions', (t) => {
  const s = new DataStore(tempDir(t));
  const at = new Date(2026, 11, 27, 0, 30);
  s.logTurn({ user: 'หนึ่ง', assistant: 'ตอบ', label: 'groq/m', at });
  s.logTurn({ user: 'สอง', assistant: 'ตอบ', label: 'groq/m', at });
  const log = read(s, 'conversations/2026-12-27.md');
  assert.equal(log.match(/^# /gm).length, 1);
  assert.match(log, /00:30 ผู้ใช้:\*\* สอง/);
  s.bumpTopics(['หุ้น', 'อาหาร'], '2026-12-26');
  s.bumpTopics(['หุ้น', 'หุ้น'], '2026-12-27');
  assert.deepEqual(s.bullets('topics').map((b) => b.text), ['หุ้น (2 ครั้ง, ล่าสุด 2026-12-27)', 'อาหาร (1 ครั้ง, ล่าสุด 2026-12-26)']);
});
