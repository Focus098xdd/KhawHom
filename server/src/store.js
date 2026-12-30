import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { atomicWrite, localDate, localTime, readText } from './files.js';
import { workbook } from './xlsx.js';

export const PREFERENCE_SECTIONS = { like: 'ชอบ', dislike: 'ไม่ชอบ', constraint: 'ข้อจำกัด' };
const PROFILE_SECTION = 'ข้อเท็จจริง';
export const LEARNED_SECTION = 'เรียนรู้จากที่คุยกัน';
const LEARN_CHARS = 4000; // small enough for one request on a free plan
const FILES = {
  profile: 'memory/profile.md',
  likes: 'preferences/likes.md',
  topics: 'conversations/frequent-topics.md',
  ledger: 'finance/ledger.jsonl',
  wallets: 'finance/wallets.json',
  notes: 'notes/notes.json',
};
const WALLETS = { primary: '1', wallets: [{ id: '1', name: 'เงินสด' }, { id: '2', name: 'ธนาคาร' }] };
const SEED = {
  profile: `# เกี่ยวกับผู้ใช้\n\n## ${PROFILE_SECTION}\n`,
  likes: `# ความชอบ\n\n${Object.values(PREFERENCE_SECTIONS).map((s) => `## ${s}\n`).join('\n')}`,
  topics: '# หัวข้อที่คุยบ่อย\n\nข้าวหอมนับให้อัตโนมัติหลังจบบทสนทนา\n\n',
  ledger: '',
  wallets: `${JSON.stringify(WALLETS, null, 2)}\n`,
  notes: '[]\n',
};
const TOPIC = /^- (.+) \((\d+) ครั้ง, ล่าสุด (\d{4}-\d{2}-\d{2})\)$/;

// Human-readable data folder. All writes are synchronous in one process, so they cannot interleave.
export class DataStore {
  constructor(root) {
    if (!path.isAbsolute(root)) throw new Error(`"${root}" ไม่ใช่ path เต็มของเครื่องนี้`);
    this.root = root;
    for (const [name, rel] of Object.entries(FILES)) if (!fs.existsSync(path.join(root, rel))) atomicWrite(path.join(root, rel), SEED[name]);
    this.excelFile = path.join(root, 'finance/รายรับรายจ่าย.xlsx');
    this.writeExcel();
  }

  file(name) { return path.join(this.root, FILES[name]); }
  text(name) { return readText(this.file(name)); }

  // --- ledger -------------------------------------------------------------------------------------------------

  addTransaction({ type, amount, category, note = '', date = localDate(), wallet }) {
    if (type !== 'income' && type !== 'expense') throw new Error('type ต้องเป็น income หรือ expense');
    const satang = Math.round(amount * 100);
    if (!Number.isFinite(amount) || satang <= 0 || satang > 1e14) throw new Error('จำนวนเงินต้องมากกว่า 0');
    assertDate(date);
    const { id: walletId } = this.findWallet(wallet);
    const entry = { id: randomUUID().slice(0, 8), date, type, amount: satang / 100, category: oneLine(category, 60), note: oneLine(note, 200, true), wallet: walletId, createdAt: new Date().toISOString() };
    const file = this.file('ledger');
    const existing = readText(file);
    // A crash can leave an unterminated last line; do not glue the new entry onto it.
    fs.appendFileSync(file, `${existing && !existing.endsWith('\n') ? '\n' : ''}${JSON.stringify(entry)}\n`);
    this.writeExcel();
    const { name, balance } = this.findWallet(walletId);
    return { ...entry, wallet: name, balance };
  }

  // --- wallets: the two places money is kept --------------------------------------------------------------------

  // A damaged file must never stop an entry from being saved, so it counts as the default.
  #walletConfig() {
    try {
      const config = JSON.parse(this.text('wallets'));
      if (config.wallets.length && config.wallets.every((w) => w.id && w.name)) return config;
    } catch { /* fall through */ }
    return structuredClone(WALLETS);
  }

  /** balance = the amount the user set, plus what came in and minus what went out since. Null until it is set. */
  wallets() {
    const { primary, wallets } = this.#walletConfig();
    const entries = this.#ledgerLines().map((l) => l.entry).filter(Boolean);
    const main = wallets.find((w) => w.id === primary) ?? wallets[0];
    return wallets.map((w) => {
      let balance = null;
      if (Number.isFinite(w.set?.amount)) {
        // An entry dated before that day is already part of the amount the user counted.
        const since = entries.filter((e) => walletOf(e, wallets) === w && (e.createdAt ?? '') > w.set.after && e.date >= w.set.on);
        balance = since.reduce((sum, e) => sum + Math.round(e.amount * 100) * (e.type === 'income' ? 1 : -1), Math.round(w.set.amount * 100)) / 100;
      }
      return { id: w.id, name: w.name, primary: w === main, balance };
    });
  }

  /** By id or name, or part of a name when only one fits. Nothing given means the primary one. */
  findWallet(wanted) {
    const all = this.wallets();
    const plain = (x) => String(x ?? '').replace(/\s+/g, '').toLowerCase();
    const key = plain(wanted);
    if (!key) return all.find((w) => w.primary);
    const close = all.filter((w) => plain(w.name).includes(key) || key.includes(plain(w.name)));
    const found = all.find((w) => w.id === key) ?? all.find((w) => plain(w.name) === key) ?? (close.length === 1 ? close[0] : null);
    if (!found) throw new Error(`ไม่มีกระเป๋า "${wanted}" มีแค่ ${all.map((w) => w.name).join(', ')} ถ้าผู้ใช้ไม่ได้ระบุ ไม่ต้องใส่ wallet`);
    return found;
  }

  updateWallet({ wallet, name, balance, primary }) {
    const { id } = this.findWallet(wallet);
    const config = this.#walletConfig();
    const target = config.wallets.find((w) => w.id === id);
    if (name === undefined && balance === undefined && !primary) throw new Error('ไม่มีอะไรให้เปลี่ยน');
    if (name !== undefined) {
      const clean = oneLine(name, 30);
      if (config.wallets.some((w) => w !== target && w.name.toLowerCase() === clean.toLowerCase())) throw new Error(`มีกระเป๋าชื่อ ${clean} อยู่แล้ว`);
      target.name = clean;
    }
    if (balance !== undefined) {
      if (!Number.isFinite(balance) || Math.abs(balance) > 1e12) throw new Error('ยอดเงินไม่ถูกต้อง');
      const after = this.#ledgerLines().reduce((last, { entry }) => (entry?.createdAt > last ? entry.createdAt : last), '');
      target.set = { amount: Math.round(balance * 100) / 100, on: localDate(), after };
    }
    if (primary) config.primary = id;
    atomicWrite(this.file('wallets'), `${JSON.stringify(config, null, 2)}\n`, { backup: true });
    this.writeExcel();
    return this.findWallet(id);
  }

  // Read from disk every time, because the file may be edited by hand, but parsed only when it changed.
  #ledgerLines() {
    const text = this.text('ledger');
    if (text !== this.ledger?.text) this.ledger = { text, lines: text.split(/\r?\n/).filter((l) => l.trim()).map(parseEntry) };
    return this.ledger.lines;
  }

  // Balances stay out of this: the briefing can post the result to a whole Discord channel.
  queryLedger({ from, to, month, type, category, wallet, limit = 50 } = {}) {
    if (month && !/^\d{4}-\d{2}$/.test(month)) throw new Error('month ต้องเป็น YYYY-MM');
    for (const d of [from, to]) if (d) assertDate(d);
    const lines = this.#ledgerLines();
    const { wallets } = this.#walletConfig();
    const only = wallet && this.findWallet(wallet).id;
    const rows = lines.map((l) => l.entry).filter((e) => e
      && (!month || e.date.startsWith(month)) && (!from || e.date >= from) && (!to || e.date <= to)
      && (!type || e.type === type) && (!category || e.category.toLowerCase() === category.toLowerCase())
      && (!only || walletOf(e, wallets).id === only));
    rows.sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
    const satang = { income: 0, expense: 0 };
    const byCategory = {};
    for (const e of rows) {
      const s = Math.round(e.amount * 100);
      satang[e.type] += s;
      if (e.type === 'expense') byCategory[e.category] = (byCategory[e.category] ?? 0) + s;
    }
    return {
      currency: 'THB', count: rows.length,
      income: satang.income / 100, expense: satang.expense / 100, net: (satang.income - satang.expense) / 100,
      expenseByCategory: Object.fromEntries(Object.entries(byCategory).sort((a, b) => b[1] - a[1]).map(([c, s]) => [c, s / 100])),
      entries: rows.slice(0, limit).map((e) => ({ ...e, wallet: walletOf(e, wallets).name })),
      unreadableLines: lines.filter((l) => !l.entry).length,
    };
  }

  transaction(id) {
    const entry = this.#ledgerLines().find((l) => l.entry?.id === id)?.entry;
    if (!entry) throw new Error(`ไม่พบรายการ ${id}`);
    return { ...entry, wallet: walletOf(entry, this.#walletConfig().wallets).name };
  }

  // Unreadable lines are kept verbatim: deleting one entry must not destroy anything else.
  deleteTransaction(id) {
    const entry = this.transaction(id);
    atomicWrite(this.file('ledger'), this.#ledgerLines().filter((l) => l.entry?.id !== id).map((l) => `${l.raw}\n`).join(''), { backup: true });
    this.writeExcel();
    return entry;
  }

  /** The Excel copy of the ledger. Never throws: while the file is open in Excel it cannot be replaced, and the entry itself is already safe. */
  writeExcel() {
    try {
      const { entries } = this.queryLedger({ limit: Infinity });
      const months = [...new Set(entries.map((e) => e.date.slice(0, 7)))].map((month) => [month, this.queryLedger({ month, limit: 0 })]);
      const money = (title) => ({ title, width: 15, type: 'money' });
      atomicWrite(this.excelFile, workbook([
        { name: 'รายการ', columns: [{ title: 'วันที่', width: 13, type: 'date' }, { title: 'หมวด', width: 18 }, { title: 'หมายเหตุ', width: 36 }, money('รายรับ'), money('รายจ่าย'), { title: 'กระเป๋า', width: 18 }],
          rows: entries.map((e) => [e.date, e.category, e.note, e.type === 'income' ? e.amount : null, e.type === 'expense' ? e.amount : null, e.wallet]) },
        { name: 'สรุปรายเดือน', columns: [{ title: 'เดือน', width: 13 }, money('รายรับ'), money('รายจ่าย'), money('รับลบจ่าย')],
          rows: months.map(([month, q]) => [month, q.income, q.expense, q.net]) },
        { name: 'รายจ่ายตามหมวด', columns: [{ title: 'เดือน', width: 13 }, { title: 'หมวด', width: 24 }, money('รายจ่าย')],
          rows: months.flatMap(([month, q]) => Object.entries(q.expenseByCategory).map(([category, amount]) => [month, category, amount])) },
        { name: 'กระเป๋า', columns: [{ title: 'กระเป๋า', width: 18 }, money('เงินตอนนี้'), { title: '', width: 12 }],
          rows: this.wallets().map((w) => [w.name, w.balance, w.primary ? 'หลัก' : null]) },
      ]));
      this.excelError = null;
    } catch (err) { this.excelError = err.message; }
  }

  // --- notes: homework and other things to do --------------------------------------------------------------------

  // A damaged file throws instead of counting as empty, or the next note would overwrite the rest.
  #notes() {
    try { return JSON.parse(this.text('notes')); } catch { throw new Error('notes/notes.json มีปัญหา แก้ไฟล์ก่อน'); }
  }

  #saveNotes(list) { atomicWrite(this.file('notes'), `${JSON.stringify(list, null, 2)}\n`, { backup: true }); }

  /** Open ones first, the nearest due date on top, then the finished ones. `day` and `daysLeft` are worked out here because models get them wrong. */
  notes() {
    const today = Date.parse(localDate());
    return this.#notes()
      .map((n) => ({ ...n, ...(n.due && { day: new Date(n.due).toLocaleDateString('th-TH', { weekday: 'long', timeZone: 'UTC' }), daysLeft: (Date.parse(n.due) - today) / 86_400_000 }) }))
      .sort((a, b) => a.done - b.done || (a.due ?? '9').localeCompare(b.due ?? '9') || b.createdAt.localeCompare(a.createdAt));
  }

  note(id) {
    const note = this.notes().find((n) => n.id === id);
    if (!note) throw new Error(`ไม่พบโน้ต ${id}`);
    return note;
  }

  addNote({ text, subject, due }) {
    const note = { id: randomUUID().slice(0, 8), ...cleanNote({ text, subject: subject ?? '', due: due ?? null }), done: false, createdAt: new Date().toISOString() };
    const list = this.#notes();
    const same = list.find((n) => !n.done && n.text === note.text && n.subject === note.subject && n.due === note.due); // said twice, or a retry
    if (!same) this.#saveNotes([...list, note]);
    return this.note((same ?? note).id);
  }

  updateNote({ id, ...change }) {
    this.note(id);
    const next = cleanNote(change);
    this.#saveNotes(this.#notes().map((n) => (n.id === id ? { ...n, ...next } : n)));
    return this.note(id);
  }

  deleteNote(id) {
    const note = this.note(id);
    this.#saveNotes(this.#notes().filter((n) => n.id !== id));
    return note;
  }

  // --- markdown bullet lists (profile, likes) -----------------------------------------------------------------

  addPreference(kind, text) { return this.#addBullet('likes', PREFERENCE_SECTIONS[kind], text); }
  addFact(text, section = PROFILE_SECTION) { return this.#addBullet('profile', section, text); }

  #addBullet(name, section, text) {
    text = oneLine(text, 500);
    const lines = this.text(name).split(/\r?\n/);
    if (lines.some((l) => l.trim() === `- ${text}`)) return text;
    let at = lines.findIndex((l) => l.trim() === `## ${section}`);
    if (at < 0) { while (lines.at(-1) === '') lines.pop(); lines.push('', `## ${section}`, ''); at = lines.length - 2; }
    let insert = at + 1;
    for (let i = at + 1; i < lines.length && !lines[i].startsWith('#'); i++) if (lines[i].trim()) insert = i + 1;
    lines.splice(insert, 0, `- ${text}`);
    if (lines[insert + 1]?.startsWith('#')) lines.splice(insert + 1, 0, '');
    atomicWrite(this.file(name), `${lines.join('\n').trimEnd()}\n`, { backup: true });
    return text;
  }

  bullets(name) {
    let section = '';
    return this.text(name).split(/\r?\n/).flatMap((l) => {
      if (l.startsWith('## ')) section = l.slice(3).trim();
      return l.startsWith('- ') ? [{ section, text: l.slice(2).trim() }] : [];
    });
  }

  // `match` must identify exactly one bullet, so a vague request can never edit the wrong memory.
  findBullet(name, match) {
    const lines = this.text(name).split(/\r?\n/);
    const needle = match.trim().toLowerCase();
    if (!needle) throw new Error('ต้องระบุข้อความที่จะแก้');
    const bullets = lines.map((l, i) => ({ i, text: l.startsWith('- ') ? l.slice(2).trim() : null })).filter((b) => b.text !== null);
    const exact = bullets.filter((b) => b.text.toLowerCase() === needle);
    const hits = exact.length ? exact : bullets.filter((b) => b.text.toLowerCase().includes(needle));
    if (hits.length !== 1) throw new Error(hits.length ? `ตรงกัน ${hits.length} ข้อ: ${hits.map((h) => h.text).join(' / ')}` : `ไม่พบ "${match}"`);
    return { lines, ...hits[0] };
  }

  editBullet(name, match, replacement) {
    const { lines, i, text } = this.findBullet(name, match);
    if (replacement === null) lines.splice(i, 1);
    else lines[i] = `- ${oneLine(replacement, 500)}`;
    atomicWrite(this.file(name), lines.join('\n'), { backup: true });
    const learned = this.learned();
    this.saveLearned({ ...learned, forgotten: [...learned.forgotten, text].slice(-100) });
    return text;
  }

  // --- learning from past conversations -----------------------------------------------------------------------

  /** How far the conversation files have been read, and what the user removed, so it is not learned again. */
  learned() {
    try { return { file: '', at: 0, forgotten: [], ...JSON.parse(readText(path.join(this.root, 'memory/learned.json')) || '{}') }; } catch { return { file: '', at: 0, forgotten: [] }; }
  }

  saveLearned(value) { atomicWrite(path.join(this.root, 'memory/learned.json'), JSON.stringify(value)); }

  /** The next unread messages, or null. Only what the user said: replies can hold mistakes, news and tool text. */
  unlearned() {
    const { file: lastFile, at: lastAt } = this.learned();
    const dir = path.join(this.root, 'conversations');
    for (const file of fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f) && f >= lastFile).sort()) {
      const text = readText(path.join(dir, file));
      const start = file === lastFile ? lastAt : 0;
      const messages = [];
      let at = start;
      let size = 0;
      for (const m of text.slice(start).matchAll(/^\*\*\d\d:\d\d ผู้ใช้:\*\* ([\s\S]*?)\n\n\*\*ข้าวหอม\*\* _\(/gm)) {
        const said = m[1].slice(0, 2000);
        if (messages.length && size + said.length > LEARN_CHARS) break;
        messages.push(said);
        size += said.length;
        at = start + m.index + m[0].length;
      }
      if (messages.length) return { day: file.slice(0, 10), messages, cursor: { file, at } };
    }
    return null;
  }

  // --- conversations ------------------------------------------------------------------------------------------

  logTurn({ user, assistant, label, at = new Date() }) {
    const file = path.join(this.root, `conversations/${localDate(at)}.md`);
    const head = fs.existsSync(file) ? '' : `# บทสนทนา ${localDate(at)}\n\n`;
    fs.appendFileSync(file, `${head}**${localTime(at)} ผู้ใช้:** ${user}\n\n**ข้าวหอม** _(${label})_: ${assistant}\n\n`);
  }

  bumpTopics(topics, today = localDate()) {
    const lines = this.text('topics').split(/\r?\n/);
    const counts = new Map();
    for (const l of lines) { const m = TOPIC.exec(l); if (m) counts.set(m[1], { n: Number(m[2]), last: m[3] }); }
    for (const t of new Set(topics.map((x) => oneLine(x, 60)))) counts.set(t, { n: (counts.get(t)?.n ?? 0) + 1, last: today });
    const rest = lines.filter((l) => !TOPIC.test(l)).join('\n').trimEnd();
    const list = [...counts].sort((a, b) => b[1].n - a[1].n || b[1].last.localeCompare(a[1].last)).map(([t, c]) => `- ${t} (${c.n} ครั้ง, ล่าสุด ${c.last})`);
    atomicWrite(this.file('topics'), `${rest}\n\n${list.join('\n')}\n`);
  }
}

function parseEntry(raw) {
  try {
    const entry = JSON.parse(raw);
    const ok = entry.id && /^\d{4}-\d{2}-\d{2}$/.test(entry.date) && ['income', 'expense'].includes(entry.type) && entry.amount > 0;
    return { raw, entry: ok ? entry : null };
  } catch { return { raw, entry: null }; }
}

// Entries from before there were wallets belong to the first one, whichever is primary now.
const walletOf = (entry, wallets) => wallets.find((w) => w.id === entry.wallet) ?? wallets[0];

// Only the fields that were given.
function cleanNote({ text, subject, due, done }) {
  if (due) assertDate(due);
  return { ...(text !== undefined && { text: oneLine(text, 500) }), ...(subject !== undefined && { subject: oneLine(subject, 60, true) }), ...(due !== undefined && { due: due || null }), ...(done !== undefined && { done: done === true }) };
}

function oneLine(text, max, allowEmpty = false) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  if (!clean && !allowEmpty) throw new Error('ข้อความว่างเปล่า');
  return clean;
}

function assertDate(date) {
  const d = new Date(`${date}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== date) throw new Error(`วันที่ไม่ถูกต้อง: ${date} (ต้องเป็น YYYY-MM-DD)`);
}
