import { randomUUID } from 'node:crypto';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { PREFERENCE_SECTIONS } from './store.js';

const MAX_RESULT = 8000;
const about = ({ description }) => (typeof description === 'function' ? description() : description);

/**
 * Every tool the model can call: internal, skill and MCP.
 * tool = { name, description (text, or a function when it depends on the device asking), parameters, permission?: 'allow'|'ask', destructive?, preview?(args), run(args, { signal }) }
 * preview returns the exact data a destructive call will touch, and throws if there is nothing to touch.
 */
export class ToolRegistry {
  constructor({ getPermissions = () => ({}), confirm = async () => false, log, onTrace }) {
    Object.assign(this, { getPermissions, confirm, log, onTrace });
    this.tools = new Map();
    this.traces = [];
  }

  replaceSource(source, tools) {
    for (const [name, t] of this.tools) if (t.source === source) this.tools.delete(name);
    for (const tool of tools) {
      if (this.tools.has(tool.name)) { this.log?.warn('tool.duplicate', { name: tool.name, source }); continue; }
      const { $schema, ...parameters } = tool.parameters ?? { type: 'object', properties: {} };
      let check = null;
      // A server can ship a schema ajv cannot compile; the server still validates its own input.
      try { check = new Ajv2020({ strict: false, logger: false }).compile(parameters); } catch (err) { this.log?.warn('tool.schema', { name: tool.name, error: err.message }); }
      this.tools.set(tool.name, { ...tool, parameters, source, check });
    }
  }

  // Destructive tools can be denied but never set to run without asking.
  permission(tool) {
    const chosen = this.getPermissions()[tool.name] ?? tool.permission ?? 'ask';
    return tool.destructive && chosen === 'allow' ? 'ask' : chosen;
  }

  list() {
    return [...this.tools.values()].map((t) => ({ name: t.name, description: about(t), source: t.source, destructive: !!t.destructive, permission: this.permission(t) }));
  }

  schemas() {
    return [...this.tools.values()].filter((t) => this.permission(t) !== 'deny')
      .map((t) => ({ type: 'function', function: { name: t.name, description: about(t), parameters: t.parameters } }));
  }

  validate(name, args) {
    const tool = this.tools.get(name);
    if (!tool) return `ไม่มีเครื่องมือชื่อ ${name}`;
    if (!tool.check || tool.check(args)) return null;
    return tool.check.errors.map((e) => `${e.instancePath || '/'} ${e.message}`).join('; ');
  }

  /** Never throws for a tool problem: the model gets the error text. `interactive: false` refuses 'ask' tools. */
  async run(name, args, { signal, interactive = true } = {}) {
    const started = Date.now();
    const trace = { id: randomUUID().slice(0, 8), at: new Date().toISOString(), tool: name, args, status: 'running' };
    this.traces = [trace, ...this.traces.slice(0, 99)];
    this.onTrace?.(trace);
    const finish = (status, text) => {
      Object.assign(trace, { status, ms: Date.now() - started, result: text.slice(0, 500) });
      this.log?.info('tool.call', { tool: name, status, ms: trace.ms });
      this.onTrace?.(trace);
      return { ok: status === 'ok', text: text.length > MAX_RESULT ? `${text.slice(0, MAX_RESULT)}\n[ตัดให้สั้นลง]` : text };
    };
    const problem = this.validate(name, args);
    if (problem) return finish('error', problem);
    const tool = this.tools.get(name);
    const permission = this.permission(tool);
    if (permission === 'deny') return finish('denied', 'ผู้ใช้ปิดเครื่องมือนี้ไว้');
    if (permission === 'ask') {
      if (!interactive) return finish('denied', `ต้องตั้งสิทธิ์ ${name} เป็น allow ก่อน จึงจะใช้แบบอัตโนมัติได้`);
      let preview;
      try { preview = tool.preview?.(args); } catch (err) { return finish('error', `ผิดพลาด: ${err.message}`); }
      if (!(await this.confirm({ id: trace.id, tool: name, args, preview, destructive: !!tool.destructive }, signal))) return finish('denied', 'ผู้ใช้ไม่อนุญาต');
    }
    try {
      signal?.throwIfAborted();
      const result = await tool.run(args, { signal });
      return finish('ok', typeof result === 'string' ? result : JSON.stringify(result));
    } catch (err) {
      return finish('error', `ผิดพลาด: ${err.message}`);
    }
  }
}

const params = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const s = (description, extra) => ({ type: 'string', description, ...extra });
const date = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' };

const noteFields = { text: s('สิ่งที่ต้องทำหรือจำ สั้นแต่ครบ เช่น แบบฝึกหัดหน้า 20 ข้อ 1-5'), subject: s('วิชาหรือหมวดสั้น ๆ เช่น คณิต'), due: { ...date, description: 'วันส่งหรือกำหนด ใส่เฉพาะเมื่อผู้ใช้บอก' } };
const noteLine = (n) => [n.subject, n.text, n.due && `กำหนด ${n.due}`].filter(Boolean).join(' / ');
const walletSummary = (store) => store.wallets().map(({ name, primary, balance }) => ({ name, primary, balance }));

/** @param getStore a getter, because the user can move the data folder while the app runs */
export function internalTools({ getStore, sources, startBriefing, pages }) {
  return [
    {
      name: 'add_transaction', permission: 'allow',
      description: 'บันทึกรายรับหรือรายจ่ายหนึ่งรายการ (บาท) เมื่อผู้ใช้บอกว่าได้เงินหรือจ่ายเงิน',
      parameters: params({
        type: { enum: ['income', 'expense'] }, amount: { type: 'number', exclusiveMinimum: 0 },
        category: s('หมวดสั้น ๆ เช่น อาหาร เดินทาง เงินเดือน'), note: s('รายละเอียด'), date: { ...date, description: 'ไม่ใส่ = วันนี้' },
        wallet: s('ชื่อกระเป๋า ใส่เฉพาะเมื่อผู้ใช้บอกเอง ไม่ใส่ = กระเป๋าหลัก'),
      }, ['type', 'amount', 'category']),
      run: (a) => getStore().addTransaction(a),
    },
    {
      name: 'query_ledger', permission: 'allow',
      description: 'ดูยอดรวม รายการรายรับรายจ่าย และเงินที่มีตอนนี้ในแต่ละกระเป๋า (wallets, balance null = ผู้ใช้ยังไม่ได้ตั้งยอด) ใช้ก่อนตอบเรื่องตัวเลขการเงินเสมอ ห้ามเดา',
      parameters: params({ month: { type: 'string', pattern: '^\\d{4}-\\d{2}$' }, from: date, to: date, type: { enum: ['income', 'expense'] }, category: s('หมวด'), wallet: s('ชื่อกระเป๋า'), limit: { type: 'integer', minimum: 1, maximum: 100 } }),
      run: (a) => ({ ...getStore().queryLedger(a), wallets: walletSummary(getStore()) }),
    },
    {
      name: 'update_wallet', permission: 'allow',
      description: 'ตั้งยอดเงินที่มีอยู่ตอนนี้ในกระเป๋า หรือตั้งให้เป็นกระเป๋าหลัก ใช้เมื่อผู้ใช้บอกว่าตอนนี้มีเงินเท่าไร ไม่ใช่เมื่อได้เงินหรือจ่ายเงิน',
      parameters: params({ wallet: s('ชื่อกระเป๋า ไม่ใส่ = กระเป๋าหลัก'), balance: { type: 'number', description: 'เงินที่มีอยู่ตอนนี้ (บาท)' }, primary: { type: 'boolean', description: 'true = ตั้งเป็นกระเป๋าหลัก' } }),
      run: (a) => { getStore().updateWallet(a); return { wallets: walletSummary(getStore()) }; },
    },
    {
      name: 'delete_transaction', destructive: true,
      description: 'ลบรายการการเงินด้วย id จาก query_ledger',
      parameters: params({ id: s('id 8 ตัว') }, ['id']),
      preview: (a) => { const e = getStore().transaction(a.id); return `${e.date} ${e.type === 'income' ? 'รับ' : 'จ่าย'} ${e.amount} บาท ${e.category} ${e.note}`.trim() + ` (${e.wallet})`; },
      run: (a) => ({ deleted: getStore().deleteTransaction(a.id) }),
    },
    {
      name: 'add_note', permission: 'allow',
      description: 'จดการบ้าน งาน นัด หรือเรื่องที่ต้องทำหนึ่งเรื่อง ไม่ใช่เรื่องเงิน',
      parameters: params(noteFields, ['text']),
      run: (a) => getStore().addNote(a),
    },
    {
      name: 'list_notes', permission: 'allow',
      description: 'ดูการบ้านและโน้ต ใช้ก่อนตอบว่ามีการบ้านหรืองานอะไรค้าง daysLeft ติดลบ = เลยกำหนด',
      parameters: params({ done: { type: 'boolean', description: 'true = ดูอันที่เสร็จแล้ว' } }),
      run: ({ done = false }) => getStore().notes().filter((n) => n.done === done).map(({ createdAt, done: _, ...n }) => n),
    },
    {
      name: 'finish_note', permission: 'allow',
      description: 'ติ๊กว่าโน้ตเสร็จแล้ว หรือยังไม่เสร็จ (done false) ใช้ id จาก list_notes',
      parameters: params({ id: s('id 8 ตัว'), done: { type: 'boolean' } }, ['id']),
      run: ({ id, done = true }) => getStore().updateNote({ id, done }),
    },
    {
      name: 'edit_note', destructive: true,
      description: 'แก้โน้ตด้วย id จาก list_notes ใส่เฉพาะที่เปลี่ยน ใส่แค่ id = ลบ',
      parameters: params({ id: s('id 8 ตัว'), ...Object.fromEntries(Object.entries(noteFields).map(([k, { description, ...rest }]) => [k, rest])) }, ['id']),
      preview: ({ id, ...change }) => { const old = getStore().note(id); return Object.keys(change).length ? `${noteLine(old)}\n→ ${noteLine({ ...old, ...change })}` : `ลบ: ${noteLine(old)}`; },
      run: ({ id, ...change }) => (Object.keys(change).length ? getStore().updateNote({ id, ...change }) : { deleted: getStore().deleteNote(id) }),
    },
    {
      name: 'build_page', permission: 'allow',
      description: 'สร้างหน้าเว็บแล้วเปิดให้ดูผ่านลิงก์ทันที ใช้เมื่อผู้ใช้ขอแผนภาพ แผนผัง ตาราง สรุป เครื่องมือเล็ก ๆ หรือหน้าเว็บ แอปแสดงปุ่มเปิดให้เอง บอกแค่ว่าเสร็จแล้ว',
      parameters: params({ title: s('ชื่อสั้น', { minLength: 1, maxLength: 80 }), request: s('สิ่งที่ต้องอยู่ในหน้า ใส่เนื้อหา ข้อมูล และตัวเลขให้ครบ เพราะคนเขียนหน้าไม่เห็นบทสนทนานี้', { maxLength: 12000 }) }, ['title', 'request']),
      run: async (a, { signal }) => ({ built: (await pages.build(a, signal)).title }),
    },
    {
      name: 'edit_page', // asks first unless the user allows it: only one older version is kept
      description: 'แก้หน้าเว็บที่เคยสร้าง ลิงก์เดิม',
      parameters: params({ title: s('ชื่อหน้าเดิม'), change: s('สิ่งที่ต้องแก้ พร้อมข้อมูลที่ต้องใช้', { maxLength: 12000 }) }, ['title', 'change']),
      preview: (a) => `${pages.find(a.title).title}\n→ ${a.change}`,
      run: async (a, { signal }) => ({ changed: (await pages.edit(a, signal)).title }),
    },
    {
      name: 'add_preference', permission: 'allow',
      description: 'จำสิ่งที่ผู้ใช้ชอบ ไม่ชอบ หรือข้อจำกัด (เช่น แพ้อาหาร)',
      parameters: params({ kind: { enum: Object.keys(PREFERENCE_SECTIONS) }, text: s('ข้อความสั้นหนึ่งเรื่อง') }, ['kind', 'text']),
      run: (a) => ({ saved: getStore().addPreference(a.kind, a.text) }),
    },
    {
      name: 'remember_fact', permission: 'allow',
      description: 'จำข้อเท็จจริงระยะยาวเกี่ยวกับผู้ใช้ เมื่อผู้ใช้ขอให้จำ หรือเป็นเรื่องที่ใช้ได้นาน ห้ามจำรหัสผ่านหรือคีย์',
      parameters: params({ text: s('ข้อเท็จจริงหนึ่งเรื่อง') }, ['text']),
      run: (a) => ({ saved: getStore().addFact(a.text) }),
    },
    {
      name: 'edit_memory', destructive: true,
      description: 'แก้หรือลบความจำหนึ่งข้อใน profile (ข้อเท็จจริง) หรือ likes (ความชอบ) ไม่ใส่ new_text = ลบ/ลืม',
      parameters: params({ file: { enum: ['profile', 'likes'] }, match: s('ข้อความเดิมหรือส่วนที่ไม่ซ้ำกับข้ออื่น'), new_text: s('ข้อความใหม่') }, ['file', 'match']),
      preview: (a) => `${getStore().findBullet(a.file, a.match).text}${a.new_text ? `\n→ ${a.new_text}` : ''}`,
      run: (a) => ({ changed: getStore().editBullet(a.file, a.match, a.new_text ?? null), to: a.new_text ?? '(ลบแล้ว)' }),
    },
    {
      name: 'get_news', permission: 'allow',
      description: 'หัวข้อข่าวล่าสุดจาก Google News ไทย ใส่ topic เพื่อค้นเฉพาะเรื่อง',
      parameters: params({ topic: s('คำค้น'), limit: { type: 'integer', minimum: 1, maximum: 15 } }),
      run: (a, { signal }) => sources.getNews({ ...a, signal }),
    },
    {
      name: 'get_market', permission: 'allow',
      description: 'ราคาและ % เปลี่ยนแปลงล่าสุดของหุ้น ดัชนี คริปโต ค่าเงิน ใช้สัญลักษณ์ Yahoo Finance เช่น PTT.BK ^SET.BK AAPL BTC-USD THB=X',
      parameters: params({ symbols: { type: 'array', minItems: 1, maxItems: 10, items: { type: 'string' } } }, ['symbols']),
      run: (a, { signal }) => sources.getMarket(a.symbols, { signal }),
    },
    {
      name: 'start_briefing', permission: 'allow',
      description: 'อ่านบรีฟประจำวัน (ข่าว ตลาด) ให้ฟังในแอป ใช้เมื่อผู้ใช้ขอบรีฟ',
      parameters: params({}),
      run: () => startBriefing(),
    },
  ];
}
