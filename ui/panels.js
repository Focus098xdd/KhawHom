import { action, call, check, dangerous, field, group, h, input, select } from './dom.js';
import { pageUrl } from './link.js';
import { tile } from './widgets.js';

const baht = (n) => n.toLocaleString('th-TH', { minimumFractionDigits: 2 });
const list = (items, empty) => (items.length ? h('ul', { class: 'list' }, items) : h('p', { class: 'note' }, empty));
const li = (...children) => h('li', { class: 'row' }, children.flat());
const grow = (...children) => h('div', { class: 'grow' }, children);
const note = (text) => h('p', { class: 'note' }, text);
const save = (name, value, again) => action('บันทึก', async (button) => { await call('saveConfig', { name, value }); button.textContent = 'บันทึกแล้ว'; setTimeout(() => { button.textContent = 'บันทึก'; }, 1500); await again?.(); }, { class: 'primary' });
const lines = (text) => text.split(/[\n,]/).map((s) => s.trim()).filter(Boolean);

let month = new Date().toLocaleDateString('sv-SE').slice(0, 7);
let wallet = '';

const finance = {
  title: 'การเงิน', icon: 'account_balance_wallet',
  async render({ again }) {
    const q = await call('ledger', { month, wallet, limit: 200 });
    const update = async (change) => { await call('updateWallet', change); await again(); };
    const entry = { type: 'expense', date: new Date().toLocaleDateString('sv-SE'), wallet: q.wallets.find((w) => w.primary).id };
    const names = q.wallets.map((w) => [w.id, w.name]);
    return [
      group('กระเป๋า', ...q.wallets.map((w) => {
        const change = {};
        return h('div', { class: 'row' },
          field('ชื่อ', input(w.name, (v) => { change.name = v; }, { maxLength: 30 })),
          // Sent only when edited: saving a balance starts the count again from that amount.
          field('เงินตอนนี้ (บาท)', input(w.balance, (v) => { change.balance = v === '' ? undefined : Number(v); }, { type: 'number', step: '0.01', placeholder: 'ยังไม่ได้ตั้ง' })),
          h('label', { class: 'check' }, h('input', { type: 'radio', name: 'primary-wallet', checked: w.primary, onchange: () => update({ wallet: w.id, primary: true }) }), 'หลัก'),
          action('บันทึก', () => update({ wallet: w.id, ...change })));
      }), note('ถ้าไม่บอกว่าใช้กระเป๋าไหน ข้าวหอมจะใช้กระเป๋าหลัก ตั้งเงินตอนนี้ครั้งเดียว แล้วยอดจะขยับตามรายการที่จดหลังจากนั้น')),
      h('div', { class: 'row' }, field('เดือน', h('input', { type: 'month', value: month, onchange: (e) => { if (e.target.value) { month = e.target.value; void again(); } } })),
        field('ดูกระเป๋า', select([['', 'ทั้งหมด'], ...names], wallet, (v) => { wallet = v; void again(); }))),
      h('div', { class: 'figures' }, [['รายรับ', q.income], ['รายจ่าย', q.expense], ['รับลบจ่าย', q.net]].map(([k, v]) => h('div', {}, h('span', { class: 'note' }, k), h('b', {}, baht(v))))),
      h('div', { class: 'row' }, action('เปิดไฟล์ Excel', () => call('openExcel')), h('span', { class: 'note grow' }, 'ได้สำเนาล่าสุดจากเซิร์ฟเวอร์ แก้หรือลบรายการในแอป')),
      q.excelError && h('p', { class: 'problem' }, `ไฟล์ Excel ยังไม่อัปเดต รายการถูกเก็บไว้ครบแล้ว (${q.excelError})`),
      q.unreadableLines > 0 && h('p', { class: 'problem' }, `มี ${q.unreadableLines} บรรทัดใน ledger.jsonl ที่อ่านไม่ได้ จึงไม่รวมในยอดนี้`),
      group('เพิ่มรายการ', h('div', { class: 'row' },
        field('ประเภท', select([['expense', 'จ่าย'], ['income', 'รับ']], entry.type, (v) => { entry.type = v; })),
        field('จำนวน (บาท)', input('', (v) => { entry.amount = Number(v); }, { type: 'number', min: '0.01', step: '0.01' })),
        field('กระเป๋า', select(names, entry.wallet, (v) => { entry.wallet = v; })),
        field('หมวด', input('', (v) => { entry.category = v; })),
        field('หมายเหตุ', input('', (v) => { entry.note = v; })),
        field('วันที่', input(entry.date, (v) => { entry.date = v; }, { type: 'date' }))),
      h('div', { class: 'row' }, action('เพิ่ม', async () => { await call('addTransaction', entry); await again(); }, { class: 'primary' }))),
      group('รายการ', q.entries.length ? h('div', { class: 'scroll' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'วันที่'), h('th', {}, 'หมวด'), h('th', {}, 'หมายเหตุ'), h('th', {}, 'กระเป๋า'), h('th', { class: 'num' }, 'บาท'), h('th', {}))),
        h('tbody', {}, q.entries.map((e) => h('tr', {}, h('td', {}, e.date), h('td', {}, e.category), h('td', {}, e.note), h('td', {}, e.wallet), h('td', { class: 'num' }, `${e.type === 'income' ? '+' : '-'}${baht(e.amount)}`),
          h('td', {}, dangerous('ลบ', async () => { await call('deleteTransaction', e.id); await again(); }))))))) : note('เดือนนี้ยังไม่มีรายการ บอกข้าวหอมว่า "จ่ายค่าข้าว 60 บาท" ก็ได้')),
    ];
  },
};

const notes = {
  title: 'โน้ต', icon: 'event_note',
  async render({ again }) {
    const all = await call('notes');
    const [open, done] = [all.filter((n) => !n.done), all.filter((n) => n.done)];
    const left = ({ daysLeft: d }) => (d < 0 ? `เลยกำหนด ${-d} วัน` : ['วันนี้', 'พรุ่งนี้'][d] ?? `อีก ${d} วัน`);
    const row = (n) => {
      const slot = h('div', { class: 'group' });
      const edit = () => {
        const change = {};
        slot.replaceChildren(h('div', { class: 'row' },
          field('วิชาหรือหมวด', input(n.subject, (v) => { change.subject = v; }, { maxLength: 60 })),
          field('เรื่อง', input(n.text, (v) => { change.text = v; }, { maxLength: 500 })),
          field('กำหนด', input(n.due, (v) => { change.due = v; }, { type: 'date' }))),
        h('div', { class: 'row' }, action('บันทึก', async () => { await call('updateNote', { id: n.id, ...change }); await again(); }, { class: 'primary' }),
          dangerous('ลบ', async () => { await call('deleteNote', n.id); await again(); })));
      };
      return li(
        h('input', { type: 'checkbox', checked: n.done, 'aria-label': `เสร็จแล้ว ${n.text}`, onchange: async (e) => { await call('updateNote', { id: n.id, done: e.target.checked }); await again(); } }),
        grow(n.text, h('div', { class: 'note' }, [n.subject, n.due && new Date(n.due).toLocaleDateString('th-TH', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })].filter(Boolean).join(' · ')),
          n.due && !n.done && h('div', { class: n.daysLeft < 0 ? 'problem' : 'note' }, left(n))),
        action('แก้', () => { if (slot.childElementCount) slot.replaceChildren(); else edit(); }, { 'aria-label': `แก้โน้ต ${n.text}` }), slot);
    };
    const next = {};
    return [
      group('เพิ่มโน้ต', h('div', { class: 'row' },
        field('วิชาหรือหมวด', input('', (v) => { next.subject = v; }, { maxLength: 60 })),
        field('เรื่อง', input('', (v) => { next.text = v; }, { maxLength: 500 })),
        field('กำหนด (ถ้ามี)', input('', (v) => { next.due = v; }, { type: 'date' }))),
      h('div', { class: 'row' }, action('เพิ่ม', async () => { await call('addNote', next); await again(); }, { class: 'primary' }))),
      group('ยังไม่เสร็จ', list(open.map(row), 'ไม่มีอะไรค้าง บอกข้าวหอมว่า "จดการบ้านคณิต หน้า 20 ส่งวันศุกร์" ก็ได้')),
      done.length > 0 && group(null, h('details', {}, h('summary', {}, `เสร็จแล้ว ${done.length}`), list(done.map(row), ''))),
    ];
  },
};

const pages = {
  title: 'หน้าเว็บ', icon: 'web',
  async render({ state, again }) {
    return [
      group(null, list((await call('pages')).map(({ id, title, at }) => li(grow(title, h('div', { class: 'note' }, new Date(at).toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'short' })), h('div', { class: 'note' }, pageUrl(state.connection.url, id))),
        action('เปิด', () => call('openPage', id), { 'aria-label': `เปิด ${title}` }), dangerous('ลบ', async () => { await call('deletePage', id); await again(); }))), 'ยังไม่มีหน้าเว็บ'),
      note('บอกข้าวหอมในแชต เช่น "ทำแผนภาพวงจรน้ำให้หน่อย" แล้วสั่งแก้ต่อได้'),
      note('ใครที่ต่อถึงเซิร์ฟเวอร์และมีลิงก์จะเปิดหน้านั้นได้โดยไม่ต้องจับคู่ ลบหน้าแล้วลิงก์จะใช้ไม่ได้')),
    ];
  },
};

const memory = {
  title: 'ความจำ', icon: 'psychology',
  async render({ again }) {
    const m = await call('memory');
    const editable = (file, items) => list(items.map(({ section, text }) => {
      const box = h('input', { value: text, 'aria-label': 'ข้อความ' });
      return li(grow(h('span', { class: 'note' }, section), h('div', { class: 'row' }, h('div', { class: 'grow field' }, box))),
        action('แก้', async () => { if (box.value.trim() !== text) { await call('editMemory', { file, match: text, text: box.value }); await again(); } }),
        dangerous('ลืม', async () => { await call('editMemory', { file, match: text }); await again(); }));
    }), 'ยังไม่มี');
    let fact = '';
    const pref = { kind: 'like', text: '' };
    return [
      group('เรียนรู้จากประวัติ', note('ข้าวหอมอ่านเฉพาะสิ่งที่คุณพูด หลังหยุดคุย 10 นาที แล้วเพิ่มเรื่องที่ควรจำไว้ด้านล่าง เรื่องที่สั่งลืมจะไม่กลับมาอีก'),
        h('div', { class: 'row' }, action('เรียนรู้ตอนนี้', async (button) => {
          const added = await call('learn');
          if (added.length) await again(); else { button.textContent = 'ไม่มีเรื่องใหม่'; setTimeout(() => { button.textContent = 'เรียนรู้ตอนนี้'; }, 2500); }
        }))),
      group('เกี่ยวกับคุณ', editable('profile', m.profile), h('div', { class: 'row' }, field('เรื่องใหม่ที่อยากให้จำ', input('', (v) => { fact = v; })), action('จำไว้', async () => { await call('addFact', fact); await again(); }))),
      group('ความชอบ', editable('likes', m.likes), h('div', { class: 'row' },
        field('แบบ', select([['like', 'ชอบ'], ['dislike', 'ไม่ชอบ'], ['constraint', 'ข้อจำกัด']], 'like', (v) => { pref.kind = v; })),
        field('อะไร', input('', (v) => { pref.text = v; })), action('เพิ่ม', async () => { await call('addPreference', pref); await again(); }))),
      group('หัวข้อที่คุยบ่อย', list(m.topics.map((t) => li(t.text)), 'จะขึ้นเองหลังคุยกันสักพัก')),
      note('ทุกอย่างเป็นไฟล์ Markdown และ JSONL ในโฟลเดอร์ data ของเซิร์ฟเวอร์ ทุกเครื่องที่จับคู่เห็นเหมือนกัน'),
    ];
  },
};

const skills = {
  title: 'สกิล', icon: 'extension',
  async render({ state, again }) {
    let request = '';
    const preview = h('div', { class: 'group' });
    // Same steps for a new skill and an old one: look at it, give advice, save, try it for real in the chat.
    const edit = (slot, draft, update) => {
      const boxes = { name: h('input', { value: draft.name, readOnly: update }), description: h('input', { value: draft.description }), instructions: h('textarea', { value: draft.instructions, rows: 12 }), example: h('input', { value: draft.example ?? '' }) };
      const read = () => Object.fromEntries(Object.entries(boxes).map(([k, b]) => [k, b.value.trim()]));
      const advice = h('textarea', { rows: 2, placeholder: 'เช่น ตอบสั้นกว่านี้ ขอแค่ 2 ข้อ' });
      const save = () => call('saveSkill', { draft: read(), update });
      slot.replaceChildren(field('ชื่อ (a-z, 0-9, -)', boxes.name), field('ทำอะไร ใช้เมื่อไร', boxes.description), field('ขั้นตอน', boxes.instructions),
        field('คำแนะนำของคุณ', advice), h('div', { class: 'row' }, action('ปรับตามคำแนะนำ', async () => { if (advice.value.trim()) edit(slot, await call('draftSkill', { request: advice.value, current: read() }), update); })),
        field('ประโยคสำหรับลอง', boxes.example),
        h('div', { class: 'row' }, action('บันทึกแล้วลองในแชต', async () => { const { example } = read(); if (!example) throw new Error('ใส่ประโยคสำหรับลองก่อน'); await save(); await call('send', example); }, { class: 'primary' }),
          action('บันทึก', async () => { await save(); await again(); })));
    };
    const row = (s) => {
      const slot = h('div', { class: 'group' });
      return li(grow(s.name, h('div', { class: 'note' }, s.error ?? s.description), s.tools.length > 0 && h('div', { class: 'note' }, `สคริปต์: ${s.tools.join(', ')}`)),
        s.error ? 'ใช้ไม่ได้' : [check('เปิด', s.enabled, (enabled) => call('toggleSkill', { name: s.name, enabled })), action('ปรับ', () => { if (slot.childElementCount) slot.replaceChildren(); else edit(slot, { ...s, instructions: s.body }, true); }, { 'aria-label': `ปรับสกิล ${s.name}` })], slot);
    };
    return [
      group(null, list(state.skills.map(row), 'ยังไม่มีสกิล'),
        note('แก้ไฟล์ SKILL.md ในโฟลเดอร์ data/skills ของเซิร์ฟเวอร์ก็ได้ ข้าวหอมโหลดใหม่ให้เอง')),
      group('สร้างสกิลใหม่', note('บอกข้าวหอมในแชตก็ได้ เช่น "สร้างสกิลคิดเมนูเย็น" ข้าวหอมจะถามให้ครบก่อนเขียน'), h('textarea', { rows: 3, placeholder: 'เช่น ช่วยสรุปประชุมเป็นข้อ ๆ แยกงานกับกำหนดส่ง', 'aria-label': 'อธิบายสกิล', oninput: (e) => { request = e.target.value; } }),
        h('div', { class: 'row' }, action('ร่างให้ดู', async () => { if (request.trim()) edit(preview, await call('draftSkill', { request }), false); })), preview),
    ];
  },
};

const STATUS = { connected: 'ต่อแล้ว', connecting: 'กำลังต่อ', disabled: 'ปิดไว้', disconnected: 'หลุด', error: 'ต่อไม่ได้' };
const tools = {
  title: 'เครื่องมือ', icon: 'build',
  async render({ state, again }) {
    const box = h('textarea', { rows: 12, value: JSON.stringify(state.configs.mcp, null, 2), 'aria-label': 'config/mcp.json', spellcheck: false });
    return [
      group('MCP servers', list(state.mcp.map((s) => li(grow(s.name, s.error && h('div', { class: 'note' }, s.error)), `${STATUS[s.status]}${s.status === 'connected' ? ` ${s.toolCount} เครื่องมือ` : ''}`)), 'ยังไม่มี'),
        h('details', {}, h('summary', {}, 'แก้ config/mcp.json'), box, note('ใช้ ${ชื่อ} แทนคีย์ แล้วเก็บค่าจริงในหน้าตั้งค่า'), h('div', { class: 'row' }, action('บันทึกและต่อใหม่', async () => { await call('saveConfig', { name: 'mcp', value: JSON.parse(box.value) }); await again(); }, { class: 'primary' }))),
        h('div', { class: 'row' }, action('ต่อใหม่ทั้งหมด', async () => { await call('reloadMcp'); await again(); }))),
      group('สิทธิ์รายเครื่องมือ', note('เครื่องมือที่แก้หรือลบข้อมูลจะถามทุกครั้ง ตั้งให้ทำเองไม่ได้'), list(state.tools.map((t) => li(grow(t.name, h('div', { class: 'note' }, t.description.slice(0, 160))),
        h('label', {}, select([...(t.destructive ? [] : [['allow', 'ทำได้เลย']]), ['ask', 'ถามก่อน'], ['deny', 'ห้ามใช้']], t.permission, (permission) => call('setPermission', { tool: t.name, permission }))))), 'ไม่มี')),
      group('ที่เรียกใช้ล่าสุด', list(state.traces.slice(0, 30).map((t) => h('li', {}, h('details', {}, h('summary', {}, `${new Date(t.at).toLocaleTimeString('th-TH')}  ${t.tool}  ${t.status}${t.ms === undefined ? '' : `  ${t.ms} ms`}`), h('pre', { class: 'note scroll' }, `${JSON.stringify(t.args, null, 2)}\n\n${t.result ?? ''}`)))), 'ยังไม่มีการเรียกใช้')),
    ];
  },
};

const briefing = {
  title: 'บรีฟ', icon: 'campaign',
  async render({ state, again }) {
    const cfg = structuredClone(state.configs.briefing);
    const id = (label, k) => field(label, input(cfg[k], (v) => { cfg[k] = v.trim(); }, { inputMode: 'numeric', placeholder: 'ตัวเลข 17-20 หลัก' }));
    const pc = state.discordVoice; // only the Windows app can see the Discord app
    let secret = '';
    return [
      group(null, h('div', { class: 'row' }, action('บรีฟตอนนี้', () => call('briefing'))), note('อ่านออกเสียงในแอปนี้')),
      group('เมื่อฉันเข้าห้องเสียง Discord',
        h('div', { class: 'row' }, field('บรีฟให้ฟัง', select([['daily', 'ครั้งแรกของวัน'], ['always', 'ทุกครั้งที่เข้า'], ['off', 'ไม่ต้อง']], cfg.on_join, (v) => { cfg.on_join = v; }))),
        note('รู้ได้ทุกห้องทุกเซิร์ฟเวอร์ รวมถึงการโทร เมื่อใช้แอป Discord บนคอมที่เปิดข้าวหอมอยู่ เสียงออกในข้าวหอม ไม่มีอะไรเข้าไปในห้อง'),
        pc ? h('p', { class: pc.status === 'error' ? 'problem' : '' }, { off: 'ยังไม่ได้เชื่อม', waiting: 'ยังไม่พบแอป Discord ที่เปิดอยู่บนคอมนี้', on: 'เชื่อมแล้ว', error: pc.error }[pc.status]) : note('เชื่อมได้จากแอปบนคอม'),
        pc && h('div', { class: 'row' }, id('Client ID', 'client_id'),
          field('Client Secret', input('', (v) => { secret = v; }, { type: 'password', autocomplete: 'off', placeholder: state.secrets.some((s) => s.name === 'DISCORD_CLIENT_SECRET' && s.source) ? 'บันทึกไว้แล้ว' : '' })),
          action('เชื่อม Discord', async () => {
            await call('saveConfig', { name: 'briefing', value: cfg });
            if (secret) await call('setSecret', { name: 'DISCORD_CLIENT_SECRET', value: secret });
            await call('linkDiscord');
            await again();
          }, { class: 'primary' })),
        pc && note('สร้างแอปที่ discord.com/developers/applications แล้วเปิดหน้า OAuth2 เพิ่ม Redirect เป็น http://localhost และคัดลอก Client ID กับ Client Secret มาใส่ พอกดเชื่อม Discord จะเด้งถาม ให้กดอนุญาต')),
      group('ส่งการ์ดสรุปเข้าห้องแชต (ไม่บังคับ)', h('p', {}, `บอต: ${{ off: 'ปิดอยู่', connecting: 'กำลังต่อ', ready: 'พร้อม', error: state.discord.error }[state.discord.status]}`),
        check('เปิดบอต', cfg.enabled, (v) => { cfg.enabled = v; }), h('div', { class: 'row' }, id('guild_id', 'guild_id'), id('text_channel_id', 'text_channel_id')),
        field('คนที่สั่ง /briefing ได้ (user id คั่นด้วยจุลภาค เว้นว่าง = ใครก็ตามที่ Discord ให้สิทธิ์ Manage Server)', input(cfg.allowed_user_ids.join(', '), (v) => { cfg.allowed_user_ids = lines(v); }))),
      group('ตั้งเวลา', h('div', { class: 'row' }, check('บรีฟเองทุกวันที่เลือก', cfg.schedule.enabled, (v) => { cfg.schedule.enabled = v; }), field('เวลา', input(cfg.schedule.time, (v) => { cfg.schedule.time = v; }, { type: 'time' }))),
        h('div', { class: 'row' }, ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'].map((d, i) => check(d, cfg.schedule.days.includes(i), (on) => { cfg.schedule.days = on ? [...cfg.schedule.days, i].sort() : cfg.schedule.days.filter((x) => x !== i); })))),
      group('เนื้อหา', field('หุ้นและดัชนี (สัญลักษณ์ Yahoo Finance)', input(cfg.market_symbols.join(', '), (v) => { cfg.market_symbols = lines(v); })), field('หัวข้อข่าวเพิ่มเติม', input(cfg.news.topics.join(', '), (v) => { cfg.news.topics = lines(v); })),
        check('รวมยอดรายรับรายจ่ายเดือนนี้ (อยู่ในการ์ดที่ส่งเข้า Discord ด้วย)', cfg.include_ledger, (v) => { cfg.include_ledger = v; }), check('รวมความจำเกี่ยวกับฉัน (อยู่ในการ์ดที่ส่งเข้า Discord ด้วย)', cfg.include_notes, (v) => { cfg.include_notes = v; }),
        note('เพิ่มเครื่องมือ MCP ได้ที่ "tools" ใน config/briefing.json')),
      h('div', { class: 'row' }, save('briefing', cfg, again)),
    ];
  },
};

const ACTIONS = [['summon', 'เรียกข้าวหอม'], ['push-to-talk', 'กดค้างเพื่อพูด'], ['toggle-hands-free', 'เปิดปิดคุยต่อเนื่อง'], ['stop', 'หยุดพูด'], ['briefing', 'บรีฟ Discord']];
const TRIGGERS = [['double-tap', 'แตะสองครั้ง'], ['hold', 'กดค้าง'], ['hotkey', 'ปุ่มผสม']];
const shortcuts = {
  title: 'ทางลัด', icon: 'keyboard',
  async render({ state, again }) {
    const cfg = structuredClone(state.configs.shortcuts);
    const { hook, error, hotkeys } = state.shortcuts;
    const rows = h('div', { class: 'group' });
    const drawRows = () => rows.replaceChildren(...cfg.bindings.map((b, i) => {
      const t = b.trigger;
      const failed = t.type === 'hotkey' && hotkeys.find((k) => k.accelerator === t.accelerator)?.ok === false;
      return h('div', { class: 'card' },
        h('div', { class: 'row' }, field('ทำอะไร', select(ACTIONS, b.action, (v) => { b.action = v; drawRows(); })),
          field('แบบ', select(TRIGGERS, t.type, (v) => { b.trigger = v === 'hotkey' ? { type: v, accelerator: 'Control+Alt+K' } : { type: v, key: t.key ?? 'MediaPlayPause' }; drawRows(); })),
          t.type === 'hotkey' ? field('ปุ่ม เช่น Control+Alt+K', input(t.accelerator, (v) => { t.accelerator = v; }))
            : h('div', { class: 'field' }, h('span', {}, 'ปุ่ม'), action(t.key, async (button) => { button.textContent = 'กดปุ่มที่ต้องการ'; const key = await call('captureKey'); if (key) t.key = key; drawRows(); }, { disabled: hook !== 'on' })),
          t.type === 'double-tap' && field('ห่างกันไม่เกิน (ms)', input(t.windowMs ?? 450, (v) => { t.windowMs = Number(v); }, { type: 'number', min: 150, max: 1000, step: 10 })),
          t.type === 'hold' && field('ค้างนาน (ms)', input(t.holdMs ?? 250, (v) => { t.holdMs = Number(v); }, { type: 'number', min: 0, max: 2000, step: 10 }))),
        failed && h('p', { class: 'problem' }, 'โปรแกรมอื่นจองปุ่มนี้อยู่ หรือเขียนชื่อปุ่มไม่ถูก'),
        h('div', { class: 'row' }, check('ใช้งาน', b.enabled !== false, (v) => { b.enabled = v; }), b.action === 'summon' && check('ฟังทันที', !!b.listen, (v) => { b.listen = v; }), dangerous('ลบ', () => { cfg.bindings.splice(i, 1); drawRows(); })));
    }));
    drawRows();

    const box = h('div', { class: 'keys', role: 'log' }, 'กด "เริ่มทดสอบ" แล้วลองกดปุ่ม');
    const seen = [];
    let testing = false;
    const onKey = ({ detail: e }) => {
      if (!box.isConnected) { document.removeEventListener('key-test', onKey); return; }
      seen.unshift(e.kind === 'action' ? `>> ${ACTIONS.find(([a]) => a === e.action)[1]} (${e.trigger}${e.gap ? ` ห่าง ${Math.round(e.gap)} ms` : ''}${e.phase === 'end' ? ' ปล่อย' : ''})` : `${e.key} ${e.type === 'down' ? 'กด' : 'ปล่อย'}`);
      seen.length = Math.min(seen.length, 8);
      box.replaceChildren(...seen.map((s) => h('div', {}, s)));
    };
    document.addEventListener('key-test', onKey);
    return [
      group(null, h('p', {}, { on: 'ตัวดักปุ่มทำงานอยู่', off: 'ตัวดักปุ่มปิดอยู่', unsupported: 'ตัวดักปุ่มใช้ได้เฉพาะ Windows ตอนนี้ใช้ได้แค่ปุ่มผสม', error: `ตัวดักปุ่มเปิดไม่ได้: ${error}` }[hook]),
        note('ปุ่มที่กดยังไปถึงโปรแกรมอื่นตามปกติ แตะ Play/Pause สองครั้งเพลงจึงกลับมาสถานะเดิม')),
      group('ทดสอบปุ่ม', box, h('div', { class: 'row' },
        action('เริ่มทดสอบ', async (button) => { testing = !testing; await call('keyTest', testing); button.textContent = testing ? 'หยุดทดสอบ' : 'เริ่มทดสอบ'; if (testing) box.textContent = 'รอปุ่ม ระหว่างนี้ทางลัดจะไม่ทำงานจริง'; }, { disabled: hook !== 'on' }),
        action('ติดตั้งตัวดักปุ่มใหม่', async () => { await call('restartHook'); await again(); })),
      note('ถ้ากดปุ่มสื่อแล้วไม่ขึ้นที่นี่ แปลว่าโปรแกรมอื่นแย่งไปก่อน ลองติดตั้งตัวดักใหม่เพื่อให้ข้าวหอมได้คิวแรก หรือใช้ปุ่มผสมแทน')),
      group('ปุ่มที่ตั้งไว้', rows, h('div', { class: 'row' }, action('เพิ่มทางลัด', () => { cfg.bindings.push({ action: 'summon', trigger: { type: 'hotkey', accelerator: 'Control+Alt+K' } }); drawRows(); }), save('shortcuts', cfg, again))),
    ];
  },
};

const sound = {
  title: 'เสียง', icon: 'graphic_eq',
  async render({ state, voice }) {
    const cfg = structuredClone(state.device.voice);
    const speech = state.configs.app.voice; // shared by every device; the rest belongs to this one
    const problem = h('p', { class: 'problem', role: 'alert', hidden: true });
    // Everything here applies at once, so "ลองฟังเสียง" and the next question use what is on screen.
    const attempt = async (job) => { try { await job(); problem.hidden = true; } catch (err) { problem.textContent = err.message; problem.hidden = false; } };
    const apply = (patch) => { Object.assign(cfg, patch); return attempt(() => call('setVoice', patch)); };
    const play = async (id) => { voice.stopPlayback(); voice.enqueue((await call('testVoice', id)).audio); };
    const pickers = { audioinput: 'inputDevice', audiooutput: 'outputDevice' };
    const boxes = Object.fromEntries(Object.entries(pickers).map(([kind, k]) => [kind, select([], '', (v) => apply({ [k]: v }))]));
    const fill = async () => {
      const devices = await navigator.mediaDevices.enumerateDevices();
      for (const [kind, k] of Object.entries(pickers)) {
        const found = devices.filter((d) => d.kind === kind && !['default', 'communications'].includes(d.deviceId)).map((d) => [d.deviceId, d.label || 'อุปกรณ์ไม่มีชื่อ']);
        if (cfg[k] && !found.some(([v]) => v === cfg[k])) found.push([cfg[k], 'อุปกรณ์เดิม (ไม่ได้เสียบอยู่)']);
        boxes[kind].replaceChildren(...[['', 'ค่าเริ่มต้นของเครื่อง'], ...found].map(([value, text]) => h('option', { value, selected: value === cfg[k] }, text)));
      }
    };
    await fill();
    navigator.mediaDevices.ondevicechange = fill; // plugging in a headset updates the open lists
    const number = (value, patch, props) => input(value, (v) => apply(patch(Number(v))), { type: 'number', ...props });
    const vad = (k, props) => number(cfg.vad[k], (v) => ({ vad: { ...cfg.vad, [k]: v } }), props);
    return [
      group(null, h('div', { class: 'row' }, field('ไมค์', boxes.audioinput), state.platform === 'windows' && field('ลำโพง', boxes.audiooutput)), problem,
        h('div', { class: 'row' }, action('ลองฟังเสียง', () => play()))),
      group('เสียงของข้าวหอม', note('ถ้าเสียงที่เลือกใช้ไม่ได้ จะใช้เสียงสำรองแทน เพิ่มเสียงอื่นได้ที่ตั้งค่า'),
        list(state.voices.map((v) => h('li', { class: 'row voice' },
          h('label', { class: 'check' }, h('input', { type: 'radio', name: 'voice', value: v.id, checked: v.selected, onchange: () => attempt(() => call('chooseVoice', v.id)) }), v.name, h('span', { class: 'note' }, v.detail)),
          action('ฟัง', () => play(v.id), { 'aria-label': `ฟังเสียง ${v.name}` }))), '')),
      group('การพูด', h('div', { class: 'row' }, field('ความเร็วเสียงพูด', input(speech.rate, (v) => attempt(() => call('setSpeech', { rate: Number(v) })), { type: 'number', min: 0.5, max: 2, step: 0.05 })), field('เงียบนานเท่าไรถือว่าพูดจบ (ms)', vad('silenceMs', { min: 300, max: 5000, step: 50 })),
        field('ต้องดังกว่าเสียงรอบข้าง (dB)', vad('marginDb', { min: 3, max: 40 })), field('เผื่อเสียงลำโพงตอนพูดแทรก (dB)', vad('bargeInBoostDb', { min: 0, max: 40 }))),
      check('พูดแทรกเพื่อหยุดข้าวหอมได้', cfg.bargeIn, (bargeIn) => apply({ bargeIn })), check('อ่านคำตอบออกเสียงแม้พิมพ์ถาม', speech.speakTyped, (speakTyped) => attempt(() => call('setSpeech', { speakTyped })))),
    ];
  },
};

const TASKS = [['chat', 'คุยทั่วไป'], ['tools', 'หลังใช้เครื่องมือ'], ['briefing', 'บรีฟ'], ['stt', 'ถอดเสียง'], ['tts', 'อ่านออกเสียง']];
const settings = {
  title: 'ตั้งค่า', icon: 'settings',
  async render({ state, again }) {
    const cfg = structuredClone(state.configs.app);
    const chains = h('div', { class: 'group' });
    const drawChains = () => chains.replaceChildren(...TASKS.map(([task, title]) => {
      const entries = cfg.chains[task];
      const speech = task === 'tts' || task === 'stt';
      const providers = [...Object.keys(cfg.providers), ...(task === 'tts' ? ['edge'] : speech ? [] : ['mock'])];
      return h('div', { class: 'card' }, h('strong', {}, title), entries.map((e, i) => h('div', { class: 'row' }, `${i + 1}.`,
        select(providers.map((p) => [p, p]), e.provider, (v) => { entries[i] = { provider: v }; drawChains(); }),
        !['mock', 'edge'].includes(e.provider) && h('div', { class: 'grow field' }, input(e.model, (v) => { e.model = v; }, { placeholder: 'model', 'aria-label': 'model' })),
        task === 'tts' && h('div', { class: 'grow field' }, input(e.voice, (v) => { e.voice = v; }, { placeholder: 'voice', 'aria-label': 'voice' })),
        action('ขึ้น', () => { [entries[i - 1], entries[i]] = [entries[i], entries[i - 1]]; drawChains(); }, { disabled: i === 0, class: 'quiet' }),
        action('เอาออก', () => { entries.splice(i, 1); drawChains(); }, { disabled: entries.length === 1, class: 'quiet' }))),
      h('div', { class: 'row' }, action('เพิ่มตัวสำรอง', () => { entries.push({ provider: providers[0], model: '' }); drawChains(); }, { class: 'quiet' })));
    }));
    drawChains();
    let secretName = '';
    const secretRow = ({ name, source }) => {
      const box = h('input', { type: 'password', autocomplete: 'off', placeholder: source ? 'ตั้งไว้แล้ว พิมพ์เพื่อเปลี่ยน' : 'ยังไม่ได้ตั้ง', 'aria-label': name });
      return li(grow(name, h('div', { class: 'note' }, { server: 'เก็บไว้ในเซิร์ฟเวอร์', env: 'มาจาก .env ของเซิร์ฟเวอร์' }[source] ?? 'ยังไม่มี')), h('div', { class: 'grow field' }, box),
        action('บันทึก', async () => { if (box.value.trim()) { await call('setSecret', { name, value: box.value }); await again(); } }), source === 'server' && dangerous('ลบ', async () => { await call('setSecret', { name, value: '' }); await again(); }));
    };
    const text = (o, k) => input(o[k], (v) => { o[k] = v; });
    return [
      group('คีย์', note('เก็บในเซิร์ฟเวอร์ที่เดียว ค่าที่บันทึกจะไม่ถูกส่งกลับมาที่เครื่องไหนอีก'), list(state.secrets.map(secretRow), ''), h('div', { class: 'row' }, field('เพิ่มคีย์อื่นสำหรับ MCP เช่น GITHUB_TOKEN', input('', (v) => { secretName = v; })), action('เพิ่มช่อง', () => { if (/^[A-Z][A-Z0-9_]{2,63}$/.test(secretName)) { state.secrets.push({ name: secretName, source: null }); document.querySelector('#panel .list').append(secretRow({ name: secretName, source: null })); } else throw new Error('ใช้ A-Z, 0-9 และ _ เท่านั้น'); }))),
      group('ลำดับ provider', note('ลองจากบนลงล่าง ตัวที่ไม่มีคีย์จะถูกข้าม'), chains, check('แสดงว่าใครเป็นคนตอบ', cfg.ui.showProvider, (v) => { cfg.ui.showProvider = v; })),
      group('ตัวตน', h('div', { class: 'row' }, field('ชื่อผู้ช่วย', text(cfg.assistant, 'name')), field('เรียกคุณว่า', text(cfg.assistant, 'userName'))), field('บุคลิก', text(cfg.assistant, 'style'))),
      h('div', { class: 'row' }, save('app', cfg), action('เริ่มบทสนทนาใหม่', () => call('newConversation'))),
    ];
  },
};

const VIEWS = [['value', 'ตัวเลขหรือข้อความ'], ['chart', 'กราฟเส้น'], ['bar', 'แถบ'], ['list', 'รายการ']];
const SYSTEM = [['cpu', 'CPU'], ['memory', 'แรม'], ['gpu', 'การ์ดจอ (NVIDIA)'], ['disk', 'ดิสก์'], ['network', 'เน็ต'], ['battery', 'แบตเตอรี่คอม'], ['uptime', 'เปิดคอมมานาน'], ['clock', 'นาฬิกา']];
const EXAMPLE = {
  html: '<svg viewBox="0 0 36 36"><circle cx="18" cy="18" r="15"/><circle class="on" cx="18" cy="18" r="15" pathLength="100"/></svg>\n<b>{{value}}<small>{{unit}}</small></b>\n<p>{{title}}</p>',
  css: ':host { text-align: center; justify-items: center }\nsvg { width: 72px; fill: none; stroke: #ffffff40; stroke-width: 4; transform: rotate(-90deg) }\n.on { stroke: #bf5af2; stroke-dasharray: var(--percent) 100; transition: stroke-dasharray .5s }',
};
const widgets = {
  title: 'วิดเจ็ต', icon: 'widgets',
  async render({ state, again }) {
    const { mqtt, widgets: all } = state.configs.widgets;
    // Changes the newest version, in case ข้าวหอม added a widget while this page was open.
    const change = async (edit) => {
      const value = (await call('state')).configs.widgets;
      edit(value);
      await call('saveConfig', { name: 'widgets', value });
      await again();
    };
    const slot = h('div', { class: 'group' });
    const edit = (old) => {
      const w = { view: 'value', ...old };
      let kind = ['topic', 'system'].find((k) => w[k]) ?? 'url';
      if (kind === 'url' && !old) w.system = 'cpu'; // so choosing the PC starts with something valid
      const text = (k, props) => input(w[k], (v) => { w[k] = v; }, props);
      const number = (k, props) => input(w[k], (v) => { w[k] = v === '' ? undefined : Number(v); }, { type: 'number', ...props });
      const ready = () => Object.fromEntries(Object.entries(w).filter(([k, v]) => v !== '' && v !== undefined && !{ topic: ['url', 'system', 'header', 'every'], url: ['topic', 'system'], system: ['url', 'topic', 'header'] }[kind].includes(k) && (w.view === 'bar' || w.html || !['min', 'max'].includes(k))));
      const result = h('div', { class: 'group' });
      const draw = () => slot.replaceChildren(
        h('div', { class: 'row' }, field('ชื่อ', text('title', { maxLength: 40 })), field('ข้อมูลจาก', select([['url', 'API (URL)'], ['topic', 'MQTT'], ['system', 'คอม Windows']], kind, (v) => { kind = v; draw(); })), field('แสดงแบบ', select(VIEWS, w.view, (v) => { w.view = v; draw(); }))),
        kind === 'system' ? h('div', { class: 'row' }, field('อ่านอะไร', select(SYSTEM, w.system ??= 'cpu', (v) => { w.system = v; })), field('อ่านทุกกี่วินาที', number('every', { min: 1, placeholder: 'อัตโนมัติ' })))
          : kind === 'topic' ? field('Topic', text('topic', { placeholder: 'home/livingroom/temperature' })) : field('URL ที่ตอบเป็น JSON', text('url', { placeholder: 'https://' })),
        kind === 'url' && h('div', { class: 'row' }, field('Header ถ้า API ต้องใช้คีย์', text('header', { placeholder: 'Authorization: Bearer ${ชื่อคีย์}' })), field('ดึงทุกกี่วินาที', number('every', { min: 10, placeholder: '60' }))),
        h('div', { class: 'row' }, field('ค่าที่จะแสดง', text('path', { placeholder: kind === 'system' ? 'เว้นว่าง = ค่าหลัก' : 'เช่น current.temperature_2m' })), field('หน่วย', text('unit', { maxLength: 12 })),
          (w.view === 'bar' || w.html) && [field('ต่ำสุด', number('min', { step: 'any' })), field('สูงสุด', number('max', { step: 'any' }))]),
        kind === 'url' && note('เก็บคีย์ในหน้าตั้งค่า แล้วอ้างด้วย ${ชื่อคีย์} ใน header หรือ URL'),
        h('details', { open: !!(w.html || w.css) }, h('summary', {}, 'แต่งหน้าตาเองด้วย HTML และ CSS'), h('div', { class: 'group' },
          field('HTML (เว้นว่าง = หน้าตาปกติ)', h('textarea', { class: 'code', rows: 5, value: w.html ?? '', spellcheck: false, onchange: (e) => { w.html = e.target.value.trim(); } })),
          field('CSS', h('textarea', { class: 'code', rows: 6, value: w.css ?? '', spellcheck: false, onchange: (e) => { w.css = e.target.value.trim(); } })),
          note('ใส่ข้อมูลด้วย {{value}} {{unit}} {{title}} {{time}} หรือ {{path}} อื่นจากข้อมูลดิบ ใน CSS :host คือทั้งการ์ด และมี var(--value) กับ var(--percent) ใช้ JavaScript และรูปจากเว็บไม่ได้'),
          h('div', { class: 'row' }, action('ใส่ตัวอย่างให้', () => { if (!w.html && !w.css) { Object.assign(w, EXAMPLE); draw(); } else throw new Error('ล้าง HTML กับ CSS ก่อน จะได้ไม่ทับของเดิม'); })))),
        h('div', { class: 'row' },
          action('ลองดึงข้อมูล', async () => {
            result.replaceChildren(note('กำลังรอข้อมูล'));
            try {
              const r = await call('testWidget', ready());
              result.replaceChildren(...(r.waiting ? [note('ต่อ broker ได้ แต่ยังไม่มีข้อความเข้ามาที่ topic นี้')] : [
                r.error ? h('p', { class: 'problem' }, r.error) : h('p', {}, `ค่าที่ได้: ${Array.isArray(r.value) ? r.value.map((x) => [x.label, x.value].filter((y) => y !== '').join(' ')).join(', ') : r.value ?? 'ตามที่ HTML เลือก'} ${w.unit ?? ''}`),
                !r.error && h('div', { class: 'preview' }, tile({ history: [], ...ready(), value: r.value, fields: r.fields, at: Date.now(), error: null })),
                h('pre', { class: 'note scroll' }, r.sample)].filter(Boolean)));
            } catch (err) { result.replaceChildren(); throw err; }
          }),
          action('บันทึกวิดเจ็ต', () => change((value) => {
            const at = value.widgets.findIndex((x) => x.title === old?.title);
            if (at < 0) value.widgets.push(ready()); else value.widgets[at] = ready();
          }), { class: 'primary' }),
          action('ยกเลิก', () => slot.replaceChildren(), { class: 'quiet' })),
        result);
      draw();
      slot.querySelector('input').focus();
    };
    const row = (w) => li(grow(w.title, h('div', { class: 'note' }, w.topic ? `MQTT ${w.topic}` : w.url ?? `คอม: ${SYSTEM.find(([k]) => k === w.system)[1]}`), h('div', { class: 'note' }, state.widgets.find((x) => x.title === w.title)?.error)),
      action('ขึ้น', () => change(({ widgets: list }) => { const at = list.findIndex((x) => x.title === w.title); if (at > 0) list.splice(at - 1, 0, ...list.splice(at, 1)); }), { class: 'quiet', disabled: w === all[0] }),
      action('แก้', () => edit(w), { 'aria-label': `แก้วิดเจ็ต ${w.title}` }),
      dangerous('ลบ', () => change((value) => { value.widgets = value.widgets.filter((x) => x.title !== w.title); })));
    return [
      group(null, list(all.map(row), 'ยังไม่มีวิดเจ็ต'), note('บอกข้าวหอมในแชตก็ได้ เช่น "ทำวิดเจ็ตราคาบิตคอยน์เป็นบาท" ข้าวหอมจะให้ดูก่อนว่าจะดึงจากไหน'), h('div', { class: 'row' }, action('เพิ่มวิดเจ็ต', () => edit())), slot),
      group('MQTT broker', h('div', { class: 'row' }, field('ที่อยู่', input(mqtt.url, (v) => { mqtt.url = v; }, { placeholder: 'mqtt://192.168.1.10:1883' })), field('ชื่อผู้ใช้ (ถ้ามี)', input(mqtt.username, (v) => { mqtt.username = v; }))),
        note('รหัสผ่านใส่ในหน้าตั้งค่า > คีย์ > MQTT_PASSWORD'),
        state.broker.error && h('p', { class: 'problem' }, state.broker.error),
        h('div', { class: 'row' }, action('บันทึก broker', () => change((value) => { value.mqtt = mqtt; }), { class: 'primary' }), h('span', { class: 'note' }, { connected: 'ต่ออยู่', connecting: 'กำลังต่อ', off: 'จะต่อเมื่อมีวิดเจ็ตที่ใช้ MQTT' }[state.broker.status]))),
    ];
  },
};

const devices = {
  title: 'อุปกรณ์', icon: 'devices',
  async render({ state, again }) {
    const windows = state.platform === 'windows';
    const code = h('div', { class: 'group' });
    return [
      group('เซิร์ฟเวอร์', h('p', {}, state.connection.url), note('ข้อมูล คีย์ และการตั้งค่าทั้งหมดอยู่ที่เซิร์ฟเวอร์ เครื่องนี้เก็บแค่การจับคู่กับเรื่องไมค์'),
        h('div', { class: 'row' }, dangerous('เลิกใช้เซิร์ฟเวอร์นี้', async () => { await call('removeDevice', state.devices.find((d) => d.me).id).catch(() => {}); await call('disconnect'); }))),
      state.oldData && group('ข้อมูลเดิมในคอมเครื่องนี้', note(`พบข้อมูลของข้าวหอมรุ่นก่อนที่ ${state.oldData} ย้ายขึ้นเซิร์ฟเวอร์ใหม่ได้ครั้งเดียว ทั้งรายรับรายจ่าย ความจำ สกิล การตั้งค่า และคีย์ ไฟล์เดิมจะยังอยู่ครบ`),
        h('div', { class: 'row' }, action('ย้ายขึ้นเซิร์ฟเวอร์', async (button) => { const { files, entries } = await call('moveOldData'); button.replaceWith(note(`ย้ายแล้ว ${files} ไฟล์ รายรับรายจ่าย ${entries} รายการ`)); }, { class: 'primary' }))),
      state.canFindOldData && !state.oldData && group('เคยใช้ข้าวหอมรุ่นก่อนในคอมนี้', note('เลือกโฟลเดอร์โปรแกรมเดิม แล้วจะย้ายรายรับรายจ่าย ความจำ สกิล การตั้งค่า และคีย์ขึ้นเซิร์ฟเวอร์ได้'),
        h('div', { class: 'row' }, action('เลือกโฟลเดอร์เดิม', async () => { await call('findOldData'); await again(); }))),
      !windows && group('กดปุ่มเปิดเครื่องค้างเพื่อเรียก', note(state.assistant ? 'ข้าวหอมเป็นผู้ช่วยเริ่มต้นของเครื่องนี้แล้ว ถ้ากดปุ่มค้างแล้วยังไม่ขึ้น ให้ตั้งปุ่มเปิดเครื่องเป็น ผู้ช่วยดิจิทัล ในการตั้งค่าของเครื่อง' : 'เลือกข้าวหอมเป็นแอปผู้ช่วยดิจิทัลเริ่มต้นก่อน'),
        h('div', { class: 'row' }, action('เปิดหน้าเลือกผู้ช่วย', () => call('assistantSettings'), { class: state.assistant ? '' : 'primary' }))),
      group('เครื่องที่จับคู่แล้ว', list(state.devices.map((d) => li(grow(d.name, h('div', { class: 'note' }, `${{ windows: 'Windows', android: 'Android' }[d.platform]} · ${d.me ? 'เครื่องนี้' : d.online ? 'ต่ออยู่' : 'ไม่ได้ต่อ'} · จับคู่ ${new Date(d.addedAt).toLocaleDateString('th-TH')}`)),
        !d.me && dangerous('ถอดออก', async () => { await call('removeDevice', d.id); await again(); }))), ''), note('วิดเจ็ตเป็นของใครของมัน ถอดเครื่องไหนออก วิดเจ็ตของเครื่องนั้นจะถูกลบด้วย')),
      group('เพิ่มเครื่อง', note('เปิดข้าวหอมในเครื่องใหม่ ใส่ที่อยู่เซิร์ฟเวอร์กับโค้ดนี้ เครื่องที่จับคู่แล้วเห็นและแก้ข้อมูลทั้งหมดได้'),
        h('div', { class: 'row' }, action('สร้างโค้ดจับคู่', async () => { const c = await call('pairingCode'); code.replaceChildren(h('p', { class: 'code' }, `${c.slice(0, 4)} ${c.slice(4)}`), note('ใช้ได้ครั้งเดียว ภายใน 10 นาที')); })), code),
      group('รุ่นของแอป', h('div', { class: 'row' }, h('span', { class: 'grow' }, state.version), action('ตรวจหาอัปเดต', async (button) => { const found = await call('checkUpdate'); button.textContent = found ? `มีรุ่น ${found.version}` : 'เป็นรุ่นล่าสุดแล้ว'; })),
        note(windows ? 'อัปเดตเองตอนไม่ได้ใช้คอมเกิน 5 นาที หรือกดอัปเดตเมื่อมีแจ้งด้านบน' : 'เมื่อมีรุ่นใหม่จะแจ้งด้านบน กดอัปเดตแล้ว Android จะถามก่อนติดตั้ง')),
      windows && group('คอมเครื่องนี้', field('คืนหน่วยความจำหลังซ่อนกี่นาที', input(state.device.releaseAfterMinutes, (v) => void call('setDevice', { releaseAfterMinutes: Number(v) }), { type: 'number', min: 0, max: 1440 }))),
    ];
  },
};

export const panels = { sound, finance, notes, pages, memory, widgets, skills, tools, briefing, shortcuts, devices, settings };
