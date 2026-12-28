import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { localDate } from '../src/files.js';
import zlib from 'node:zlib';
import { DataStore } from '../src/store.js';
import { workbook } from '../src/xlsx.js';
import { tempDir } from './helpers.js';

const read = (s, rel) => fs.readFileSync(path.join(s.root, rel), 'utf8');

test('creates the documented folder layout and keeps existing files', (t) => {
  const root = tempDir(t);
  new DataStore(root).addFact('ชื่อโฟกัส');
  const s = new DataStore(root);
  for (const f of ['finance/ledger.jsonl', 'preferences/likes.md', 'conversations/frequent-topics.md', 'memory/profile.md']) assert.ok(fs.existsSync(path.join(root, f)), f);
  assert.match(read(s, 'memory/profile.md'), /- ชื่อโฟกัส/);
});

// Reads the parts back through the zip directory, the way Excel finds them.
function unzip(buffer) {
  const end = buffer.lastIndexOf('PK\x05\x06', undefined, 'latin1');
  const files = {};
  for (let i = 0, at = buffer.readUInt32LE(end + 16); i < buffer.readUInt16LE(end + 10); i++) {
    const nameLength = buffer.readUInt16LE(at + 28);
    const name = buffer.toString('utf8', at + 46, at + 46 + nameLength);
    const local = buffer.readUInt32LE(at + 42);
    const data = zlib.inflateRawSync(buffer.subarray(local + 30 + nameLength, local + 30 + nameLength + buffer.readUInt32LE(at + 20)));
    assert.equal(zlib.crc32(data), buffer.readUInt32LE(at + 16));
    files[name] = data.toString();
    at += 46 + nameLength;
  }
  return files;
}
const sheet = (s, n) => unzip(fs.readFileSync(s.excelFile))[`xl/worksheets/sheet${n}.xml`];

test('text in the Excel file is escaped and never becomes a formula', () => {
  const xml = unzip(workbook([{ name: 'a', columns: [{ title: 't', width: 9 }], rows: [['=1+1 <b>&\u0001']] }]))['xl/worksheets/sheet1.xml'];
  assert.match(xml, /t="inlineStr"><is><t xml:space="preserve">=1\+1 &#60;b&#62;&#38;<\/t>/);
});

test('an Excel file that cannot be replaced never loses the entry, and catches up later', (t) => {
  const s = new DataStore(tempDir(t));
  fs.rmSync(s.excelFile);
  fs.mkdirSync(path.join(s.excelFile, 'open'), { recursive: true }); // stands in for the lock Excel holds
  s.addTransaction({ type: 'expense', amount: 20, category: 'เครื่องดื่ม', note: 'ชาเย็น' });
  assert.equal(s.queryLedger().expense, 20);
  assert.ok(s.excelError);
  assert.deepEqual(fs.readdirSync(path.dirname(s.excelFile)).filter((f) => f.endsWith('.tmp')), []);
  fs.rmSync(s.excelFile, { recursive: true });
  s.writeExcel();
  assert.equal(s.excelError, null);
  assert.match(sheet(s, 1), /ชาเย็น/);
});

test('ledger totals are exact to the satang and the Excel file follows', (t) => {
  const s = new DataStore(tempDir(t));
  for (const amount of [0.1, 0.2, 60]) s.addTransaction({ type: 'expense', amount, category: 'อาหาร', date: '2026-12-05' });
  s.addTransaction({ type: 'income', amount: 1000, category: 'ขายของ', note: 'a|b', date: '2026-12-06' });
  s.addTransaction({ type: 'expense', amount: 999, category: 'อื่น', date: '2026-11-30' });
  const q = s.queryLedger({ month: '2026-12' });
  assert.deepEqual([q.income, q.expense, q.net, q.count], [1000, 60.3, 939.7, 4]);
  assert.deepEqual(q.expenseByCategory, { อาหาร: 60.3 });
  assert.equal(s.queryLedger({ from: '2026-11-30', to: '2026-12-05' }).count, 4);
  assert.match(sheet(s, 1), /<v>46362<\/v>.*ขายของ.*a\|b.*<v>1000<\/v>/, '2026-12-06 is day 46362 in Excel');
  assert.match(sheet(s, 2), /2026-12<\/t><\/is><\/c><c r="B2" s="3"><v>1000<\/v><\/c><c r="C2" s="3"><v>60\.3<\/v><\/c><c r="D2" s="3"><v>939\.7<\/v>/);
  s.deleteTransaction(q.entries[0].id);
  assert.doesNotMatch(sheet(s, 1), /ขายของ/);
});

test('a wallet balance starts at the amount set and follows only its own later entries', (t) => {
  const s = new DataStore(tempDir(t));
  const add = (type, amount, extra) => s.addTransaction({ type, amount, category: 'x', ...extra });
  const balances = () => s.wallets().map((w) => w.balance);
  fs.writeFileSync(s.file('ledger'), '{"id":"old","date":"2026-01-01","type":"expense","amount":7,"category":"x","note":""}\n');
  const before = add('expense', 100);
  assert.deepEqual(balances(), [null, null]);
  s.updateWallet({ wallet: 'เงินสด', balance: 500.1 });
  s.updateWallet({ wallet: 'บัญชีธนาคาร', balance: 5000 });
  const spent = add('expense', 0.2);
  assert.deepEqual([spent.wallet, spent.balance], ['เงินสด', 499.9]);
  assert.equal(add('income', 1000, { wallet: 'ธนาคาร' }).balance, 6000);
  assert.equal(add('expense', 50, { date: '2026-01-02' }).balance, 499.9, 'dated before the money was counted');
  s.deleteTransaction(before.id);
  assert.deepEqual(balances(), [499.9, 6000]);
  s.deleteTransaction(spent.id);
  assert.deepEqual(balances(), [500.1, 6000]);

  s.updateWallet({ wallet: '2', name: 'กสิกร', primary: true });
  assert.equal(add('expense', 1).wallet, 'กสิกร');
  assert.equal(s.queryLedger({ wallet: 'กสิกร' }).count, 2);
  assert.equal(s.transaction('old').wallet, 'เงินสด', 'older entries do not follow the primary');
  assert.match(sheet(s, 4), /กสิกร.*<v>5999<\/v>.*หลัก/);
  assert.ok(!JSON.stringify(s.queryLedger()).includes('5999'), 'the briefing shares this result');
  assert.throws(() => add('expense', 1, { wallet: 'บัตรเครดิต' }), /ไม่มีกระเป๋า/);
  for (const bad of [{ balance: NaN }, { name: ' ' }, { name: 'เงินสด' }, {}]) assert.throws(() => s.updateWallet({ wallet: '2', ...bad }));
  fs.writeFileSync(s.file('wallets'), '{"wal');
  assert.equal(add('expense', 1).wallet, 'เงินสด', 'a damaged file never blocks an entry');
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

test('unread history comes oldest first, in pieces, and survives a restart', (t) => {
  const root = tempDir(t);
  const s = new DataStore(root);
  const say = (user, day) => s.logTurn({ user, assistant: 'ค่ะ', label: 'groq/m', at: new Date(2026, 11, day, 9) });
  say('ก'.repeat(3000), 26); say('ข'.repeat(3000), 26); say('บรรทัดหนึ่ง\n\nบรรทัดสอง', 27);
  const seen = [];
  for (let b; (b = new DataStore(root).unlearned());) { seen.push([b.day, b.messages.map((m) => m.slice(0, 1) + m.length)]); s.saveLearned({ ...s.learned(), ...b.cursor }); }
  assert.deepEqual(seen, [['2026-12-26', ['ก2000', 'ข2000']], ['2026-12-27', ['บ22']]]);
  say('ใหม่', 27);
  assert.deepEqual(s.unlearned().messages, ['ใหม่']);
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

test('notes: nearest due date first, said twice is saved once, and a damaged file is never overwritten', (t) => {
  const store = new DataStore(tempDir(t));
  const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return localDate(d); };
  const free = store.addNote({ text: 'ซื้อสมุด' });
  const late = store.addNote({ text: 'รายงาน', subject: 'ไทย', due: day(-2) });
  const soon = store.addNote({ text: 'หน้า 20', subject: 'คณิต', due: day(1) });
  assert.equal(store.addNote({ text: ' หน้า  20 ', subject: 'คณิต', due: day(1) }).id, soon.id);
  assert.deepEqual(store.notes().map((n) => [n.id, n.daysLeft]), [[late.id, -2], [soon.id, 1], [free.id, undefined]]);
  assert.match(soon.day, /^วัน/);
  store.updateNote({ id: late.id, done: true });
  assert.equal(store.notes().at(-1).id, late.id, 'finished ones go last');
  assert.deepEqual([store.updateNote({ id: soon.id, due: '' }).due, store.note(soon.id).text], [null, 'หน้า 20'], 'other fields stay');
  for (const bad of [{ text: ' ' }, { text: 'x', due: '2026-02-30' }]) assert.throws(() => store.addNote(bad));
  store.deleteNote(free.id);
  assert.throws(() => store.deleteNote(free.id), /ไม่พบ/);
  fs.writeFileSync(store.file('notes'), '[{"id":');
  assert.throws(() => store.addNote({ text: 'y' }), /มีปัญหา/);
  assert.equal(fs.readFileSync(store.file('notes'), 'utf8'), '[{"id":');
});
