import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { atomicWrite, localDate, localTime, readText } from './files.js';

export const PREFERENCE_SECTIONS = { like: 'ชอบ', dislike: 'ไม่ชอบ', constraint: 'ข้อจำกัด' };
const PROFILE_SECTION = 'ข้อเท็จจริง';
const FILES = {
  profile: 'memory/profile.md',
  likes: 'preferences/likes.md',
  topics: 'conversations/frequent-topics.md',
  ledger: 'finance/ledger.jsonl',
};
const SEED = {
  profile: `# เกี่ยวกับผู้ใช้\n\n## ${PROFILE_SECTION}\n`,
  likes: `# ความชอบ\n\n${Object.values(PREFERENCE_SECTIONS).map((s) => `## ${s}\n`).join('\n')}`,
  topics: '# หัวข้อที่คุยบ่อย\n\nข้าวหอมนับให้อัตโนมัติหลังจบบทสนทนา\n\n',
  ledger: '',
};
const TOPIC = /^- (.+) \((\d+) ครั้ง, ล่าสุด (\d{4}-\d{2}-\d{2})\)$/;

// Human-readable data folder. All writes are synchronous in one process, so they cannot interleave.
export class DataStore {
  constructor(root) {
    if (!path.isAbsolute(root)) throw new Error(`"${root}" ไม่ใช่ path เต็มของเครื่องนี้`);
    this.root = root;
    for (const [name, rel] of Object.entries(FILES)) if (!fs.existsSync(path.join(root, rel))) atomicWrite(path.join(root, rel), SEED[name]);
  }

  file(name) { return path.join(this.root, FILES[name]); }
  text(name) { return readText(this.file(name)); }

  // --- ledger -------------------------------------------------------------------------------------------------

  addTransaction({ type, amount, category, note = '', date = localDate() }) {
    if (type !== 'income' && type !== 'expense') throw new Error('type ต้องเป็น income หรือ expense');
    const satang = Math.round(amount * 100);
    if (!Number.isFinite(amount) || satang <= 0 || satang > 1e14) throw new Error('จำนวนเงินต้องมากกว่า 0');
    assertDate(date);
    const entry = { id: randomUUID().slice(0, 8), date, type, amount: satang / 100, category: oneLine(category, 60), note: oneLine(note, 200, true), createdAt: new Date().toISOString() };
    const file = this.file('ledger');
    const existing = readText(file);
    // A crash can leave an unterminated last line; do not glue the new entry onto it.
    fs.appendFileSync(file, `${existing && !existing.endsWith('\n') ? '\n' : ''}${JSON.stringify(entry)}\n`);
    this.#writeSummary(date.slice(0, 7));
    return entry;
  }

  #ledgerLines() {
    return this.text('ledger').split(/\r?\n/).filter((l) => l.trim()).map((raw) => {
      try {
        const entry = JSON.parse(raw);
        const ok = entry.id && /^\d{4}-\d{2}-\d{2}$/.test(entry.date) && ['income', 'expense'].includes(entry.type) && entry.amount > 0;
        return { raw, entry: ok ? entry : null };
      } catch { return { raw, entry: null }; }
    });
  }

  queryLedger({ from, to, month, type, category, limit = 50 } = {}) {
    if (month && !/^\d{4}-\d{2}$/.test(month)) throw new Error('month ต้องเป็น YYYY-MM');
    for (const d of [from, to]) if (d) assertDate(d);
    const lines = this.#ledgerLines();
    const rows = lines.map((l) => l.entry).filter((e) => e
      && (!month || e.date.startsWith(month)) && (!from || e.date >= from) && (!to || e.date <= to)
      && (!type || e.type === type) && (!category || e.category.toLowerCase() === category.toLowerCase()));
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
      entries: rows.slice(0, limit),
      unreadableLines: lines.filter((l) => !l.entry).length,
    };
  }

  transaction(id) {
    const entry = this.#ledgerLines().find((l) => l.entry?.id === id)?.entry;
    if (!entry) throw new Error(`ไม่พบรายการ ${id}`);
    return entry;
  }

  // Unreadable lines are kept verbatim: deleting one entry must not destroy anything else.
  deleteTransaction(id) {
    const entry = this.transaction(id);
    atomicWrite(this.file('ledger'), this.#ledgerLines().filter((l) => l.entry?.id !== id).map((l) => `${l.raw}\n`).join(''), { backup: true });
    this.#writeSummary(entry.date.slice(0, 7));
    return entry;
  }

  #writeSummary(month) {
    const q = this.queryLedger({ month, limit: Infinity });
    const baht = (n) => n.toLocaleString('en-US', { minimumFractionDigits: 2 });
    const cell = (s) => s.replaceAll('|', '\\|');
    atomicWrite(path.join(this.root, `finance/summary-${month}.md`), [
      `# สรุปการเงิน ${month}`, '',
      `- รายรับ: ${baht(q.income)} บาท`, `- รายจ่าย: ${baht(q.expense)} บาท`, `- คงเหลือ: ${baht(q.net)} บาท`, '',
      '## รายจ่ายตามหมวด', '', ...Object.entries(q.expenseByCategory).map(([c, n]) => `- ${c}: ${baht(n)}`), '',
      '## รายการ', '', '| วันที่ | ประเภท | หมวด | จำนวน | หมายเหตุ |', '|---|---|---|---:|---|',
      ...q.entries.map((e) => `| ${e.date} | ${e.type === 'income' ? 'รับ' : 'จ่าย'} | ${cell(e.category)} | ${baht(e.amount)} | ${cell(e.note)} |`), '',
    ].join('\n'));
  }

  // --- markdown bullet lists (profile, likes) -----------------------------------------------------------------

  addPreference(kind, text) { return this.#addBullet('likes', PREFERENCE_SECTIONS[kind], text); }
  addFact(text) { return this.#addBullet('profile', PROFILE_SECTION, text); }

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
    return text;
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

function oneLine(text, max, allowEmpty = false) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  if (!clean && !allowEmpty) throw new Error('ข้อความว่างเปล่า');
  return clean;
}

function assertDate(date) {
  const d = new Date(`${date}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== date) throw new Error(`วันที่ไม่ถูกต้อง: ${date} (ต้องเป็น YYYY-MM-DD)`);
}
