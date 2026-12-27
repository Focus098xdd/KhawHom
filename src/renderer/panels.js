import { action, call, check, dangerous, field, group, h, input, select } from './dom.js';

const baht = (n) => n.toLocaleString('th-TH', { minimumFractionDigits: 2 });
const list = (items, empty) => (items.length ? h('ul', { class: 'list' }, items) : h('p', { class: 'note' }, empty));
const li = (...children) => h('li', { class: 'row' }, children);
const grow = (...children) => h('div', { class: 'grow' }, children);
const note = (text) => h('p', { class: 'note' }, text);
const save = (name, value, again) => action('บันทึก', async (button) => { await call('saveConfig', { name, value }); button.textContent = 'บันทึกแล้ว'; setTimeout(() => { button.textContent = 'บันทึก'; }, 1500); await again?.(); }, { class: 'primary' });
const lines = (text) => text.split(/[\n,]/).map((s) => s.trim()).filter(Boolean);

let month = new Date().toLocaleDateString('sv-SE').slice(0, 7);

const finance = {
  title: 'การเงิน',
  async render({ again }) {
    const q = await call('ledger', { month, limit: 200 });
    const entry = { type: 'expense', date: new Date().toLocaleDateString('sv-SE') };
    return [
      h('div', { class: 'row' }, field('เดือน', h('input', { type: 'month', value: month, onchange: (e) => { if (e.target.value) { month = e.target.value; void again(); } } }))),
      h('div', { class: 'figures' }, [['รายรับ', q.income], ['รายจ่าย', q.expense], ['คงเหลือ', q.net]].map(([k, v]) => h('div', {}, h('span', { class: 'note' }, k), h('b', {}, baht(v))))),
      q.unreadableLines > 0 && h('p', { class: 'problem' }, `มี ${q.unreadableLines} บรรทัดใน ledger.jsonl ที่อ่านไม่ได้ จึงไม่รวมในยอดนี้`),
      group('เพิ่มรายการ', h('div', { class: 'row' },
        field('ประเภท', select([['expense', 'จ่าย'], ['income', 'รับ']], entry.type, (v) => { entry.type = v; })),
        field('จำนวน (บาท)', input('', (v) => { entry.amount = Number(v); }, { type: 'number', min: '0.01', step: '0.01' })),
        field('หมวด', input('', (v) => { entry.category = v; })),
        field('หมายเหตุ', input('', (v) => { entry.note = v; })),
        field('วันที่', input(entry.date, (v) => { entry.date = v; }, { type: 'date' }))),
      h('div', { class: 'row' }, action('เพิ่ม', async () => { await call('addTransaction', entry); await again(); }, { class: 'primary' }))),
      group('รายการ', q.entries.length ? h('div', { class: 'scroll' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'วันที่'), h('th', {}, 'หมวด'), h('th', {}, 'หมายเหตุ'), h('th', { class: 'num' }, 'บาท'), h('th', {}))),
        h('tbody', {}, q.entries.map((e) => h('tr', {}, h('td', {}, e.date), h('td', {}, e.category), h('td', {}, e.note), h('td', { class: 'num' }, `${e.type === 'income' ? '+' : '-'}${baht(e.amount)}`),
          h('td', {}, dangerous('ลบ', async () => { await call('deleteTransaction', e.id); await again(); }))))))) : note('เดือนนี้ยังไม่มีรายการ บอกข้าวหอมว่า "จ่ายค่าข้าว 60 บาท" ก็ได้')),
    ];
  },
};

const memory = {
  title: 'ความจำ',
  async render({ state, again }) {
    const m = await call('memory');
    const editable = (file, items) => list(items.map(({ section, text }) => {
      const box = h('input', { value: text, 'aria-label': 'ข้อความ' });
      return li(grow(file === 'likes' && h('span', { class: 'note' }, section), h('div', { class: 'row' }, h('div', { class: 'grow field' }, box))),
        action('แก้', async () => { if (box.value.trim() !== text) { await call('editMemory', { file, match: text, text: box.value }); await again(); } }),
        dangerous('ลืม', async () => { await call('editMemory', { file, match: text }); await again(); }));
    }), 'ยังไม่มี');
    let fact = '';
    const pref = { kind: 'like', text: '' };
    return [
      group('เกี่ยวกับคุณ', editable('profile', m.profile), h('div', { class: 'row' }, field('เรื่องใหม่ที่อยากให้จำ', input('', (v) => { fact = v; })), action('จำไว้', async () => { await call('addFact', fact); await again(); }))),
      group('ความชอบ', editable('likes', m.likes), h('div', { class: 'row' },
        field('แบบ', select([['like', 'ชอบ'], ['dislike', 'ไม่ชอบ'], ['constraint', 'ข้อจำกัด']], 'like', (v) => { pref.kind = v; })),
        field('อะไร', input('', (v) => { pref.text = v; })), action('เพิ่ม', async () => { await call('addPreference', pref); await again(); }))),
      group('หัวข้อที่คุยบ่อย', list(m.topics.map((t) => li(t.text)), 'จะขึ้นเองหลังคุยกันสักพัก')),
      group('ไฟล์', note(`ทุกอย่างเป็น Markdown และ JSONL อยู่ที่ ${state.dataDir}`), h('div', { class: 'row' }, action('เปิดโฟลเดอร์', () => call('openDataDir')))),
    ];
  },
};

const skills = {
  title: 'สกิล',
  async render({ state, again }) {
    let request = '';
    const preview = h('div', { class: 'group' });
    const showDraft = (draft) => {
      const boxes = { name: h('input', { value: draft.name }), description: h('input', { value: draft.description }), instructions: h('textarea', { value: draft.instructions, rows: 12 }) };
      preview.replaceChildren(field('ชื่อ (a-z, 0-9, -)', boxes.name), field('ใช้เมื่อไร', boxes.description), field('ขั้นตอน', boxes.instructions),
        h('div', { class: 'row' }, action('สร้างสกิลนี้', async () => { await call('createSkill', Object.fromEntries(Object.entries(boxes).map(([k, b]) => [k, b.value]))); await again(); }, { class: 'primary' })));
    };
    return [
      group(null, list(state.skills.map((s) => li(grow(s.name, h('div', { class: 'note' }, s.error ?? s.description), s.tools.length > 0 && h('div', { class: 'note' }, `สคริปต์: ${s.tools.join(', ')}`)),
        s.error ? 'ใช้ไม่ได้' : check('เปิด', s.enabled, (enabled) => call('toggleSkill', { name: s.name, enabled })))), 'ยังไม่มีสกิล'),
      h('div', { class: 'row' }, action('เปิดโฟลเดอร์สกิล', () => call('openSkills'))), note('แก้ไฟล์ SKILL.md แล้วข้าวหอมโหลดใหม่ให้เอง')),
      group('สร้างสกิลจากคำอธิบาย', h('textarea', { rows: 3, placeholder: 'เช่น ช่วยสรุปประชุมเป็นข้อ ๆ แยกงานกับกำหนดส่ง', 'aria-label': 'อธิบายสกิล', oninput: (e) => { request = e.target.value; } }),
        h('div', { class: 'row' }, action('ร่างให้ดู', async () => { if (request.trim()) showDraft(await call('draftSkill', request)); })), preview),
    ];
  },
};

const STATUS = { connected: 'ต่อแล้ว', connecting: 'กำลังต่อ', disabled: 'ปิดไว้', disconnected: 'หลุด', error: 'ต่อไม่ได้' };
const tools = {
  title: 'เครื่องมือ',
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
  title: 'บรีฟ Discord',
  async render({ state, again }) {
    const cfg = structuredClone(state.configs.briefing);
    const id = (label, k) => field(label, input(cfg[k], (v) => { cfg[k] = v; }, { inputMode: 'numeric', placeholder: 'ตัวเลข 17-20 หลัก' }));
    const report = h('div', { class: 'group' });
    return [
      group(null, h('p', {}, `บอต: ${{ off: 'ปิดอยู่', connecting: 'กำลังต่อ', ready: 'พร้อม', error: state.discord.error }[state.discord.status]}`),
        h('div', { class: 'row' }, action('บรีฟตอนนี้', async () => {
          report.replaceChildren(note('กำลังทำบรีฟ'));
          const r = await call('briefing');
          report.replaceChildren(h('p', {}, `${r.spoken ? 'อ่านในห้องเสียงแล้ว' : 'ไม่ได้อ่านในห้องเสียง'} / ${r.posted ? 'ส่งการ์ดแล้ว' : 'ไม่ได้ส่งการ์ด'}`), ...r.errors.map((e) => h('p', { class: 'problem' }, e)), r.script && h('p', { class: 'note' }, r.script));
        })), report),
      group('การเชื่อมต่อ', check('เปิดบอต', cfg.enabled, (v) => { cfg.enabled = v; }), h('div', { class: 'row' }, id('guild_id', 'guild_id'), id('voice_channel_id', 'voice_channel_id'), id('text_channel_id', 'text_channel_id')),
        field('คนที่สั่ง /briefing ได้ (user id คั่นด้วยจุลภาค เว้นว่าง = ใครก็ตามที่ Discord ให้สิทธิ์ Manage Server)', input(cfg.allowed_user_ids.join(', '), (v) => { cfg.allowed_user_ids = lines(v); }))),
      group('ตั้งเวลา', h('div', { class: 'row' }, check('บรีฟเองทุกวันที่เลือก', cfg.schedule.enabled, (v) => { cfg.schedule.enabled = v; }), field('เวลา', input(cfg.schedule.time, (v) => { cfg.schedule.time = v; }, { type: 'time' }))),
        h('div', { class: 'row' }, ['อา', 'จ', 'อ', 'พ', 'พฤ', 'ศ', 'ส'].map((d, i) => check(d, cfg.schedule.days.includes(i), (on) => { cfg.schedule.days = on ? [...cfg.schedule.days, i].sort() : cfg.schedule.days.filter((x) => x !== i); })))),
      group('เนื้อหา', field('หุ้นและดัชนี (สัญลักษณ์ Yahoo Finance)', input(cfg.market_symbols.join(', '), (v) => { cfg.market_symbols = lines(v); })), field('หัวข้อข่าวเพิ่มเติม', input(cfg.news.topics.join(', '), (v) => { cfg.news.topics = lines(v); })),
        check('รวมยอดรายรับรายจ่ายเดือนนี้ (คนในห้องจะได้ยิน)', cfg.include_ledger, (v) => { cfg.include_ledger = v; }), check('รวมความจำเกี่ยวกับฉัน (คนในห้องจะได้ยิน)', cfg.include_notes, (v) => { cfg.include_notes = v; }),
        note('เพิ่มเครื่องมือ MCP ได้ที่ "tools" ใน config/briefing.json')),
      h('div', { class: 'row' }, save('briefing', cfg, again)),
    ];
  },
};

const ACTIONS = [['summon', 'เรียกข้าวหอม'], ['push-to-talk', 'กดค้างเพื่อพูด'], ['toggle-hands-free', 'เปิดปิดคุยต่อเนื่อง'], ['stop', 'หยุดพูด'], ['briefing', 'บรีฟ Discord']];
const TRIGGERS = [['double-tap', 'แตะสองครั้ง'], ['hold', 'กดค้าง'], ['hotkey', 'ปุ่มผสม']];
const shortcuts = {
  title: 'ทางลัด',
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

const TASKS = [['chat', 'คุยทั่วไป'], ['tools', 'หลังใช้เครื่องมือ'], ['briefing', 'บรีฟ'], ['stt', 'ถอดเสียง'], ['tts', 'อ่านออกเสียง']];
const settings = {
  title: 'ตั้งค่า',
  async render({ state, voice, again }) {
    const cfg = structuredClone(state.configs.app);
    const devices = await navigator.mediaDevices.enumerateDevices();
    const pick = (kind, k) => {
      const found = devices.filter((d) => d.kind === kind && !['default', 'communications'].includes(d.deviceId)).map((d) => [d.deviceId, d.label || 'อุปกรณ์ไม่มีชื่อ']);
      if (cfg.voice[k] && !found.some(([v]) => v === cfg.voice[k])) found.push([cfg.voice[k], 'อุปกรณ์เดิม (ไม่ได้เสียบอยู่)']);
      return select([['', 'ค่าเริ่มต้นของ Windows'], ...found], cfg.voice[k], (v) => { cfg.voice[k] = v; });
    };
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
      return li(grow(name, h('div', { class: 'note' }, { dpapi: 'เข้ารหัสด้วย Windows DPAPI', env: 'มาจาก .env' }[source] ?? 'ยังไม่มี')), h('div', { class: 'grow field' }, box),
        action('บันทึก', async () => { if (box.value.trim()) { await call('setSecret', { name, value: box.value }); await again(); } }), source === 'dpapi' && dangerous('ลบ', async () => { await call('setSecret', { name, value: '' }); await again(); }));
    };
    const number = (o, k, props) => input(o[k], (v) => { o[k] = Number(v); }, { type: 'number', ...props });
    const text = (o, k) => input(o[k], (v) => { o[k] = v; });
    return [
      group('คีย์', note('ค่าที่บันทึกจะไม่ถูกส่งกลับมาแสดงอีก'), list(state.secrets.map(secretRow), ''), h('div', { class: 'row' }, field('เพิ่มคีย์อื่นสำหรับ MCP เช่น GITHUB_TOKEN', input('', (v) => { secretName = v; })), action('เพิ่มช่อง', () => { if (/^[A-Z][A-Z0-9_]{2,63}$/.test(secretName)) { state.secrets.push({ name: secretName, source: null }); document.querySelector('#panel .list').append(secretRow({ name: secretName, source: null })); } else throw new Error('ใช้ A-Z, 0-9 และ _ เท่านั้น'); }))),
      group('ลำดับ provider', note('ลองจากบนลงล่าง ตัวที่ไม่มีคีย์จะถูกข้าม'), chains, check('แสดงว่าใครเป็นคนตอบ', cfg.ui.showProvider, (v) => { cfg.ui.showProvider = v; })),
      group('เสียง', h('div', { class: 'row' }, field('ไมค์', pick('audioinput', 'inputDevice')), field('ลำโพง', pick('audiooutput', 'outputDevice'))),
        h('div', { class: 'row' }, field('ความเร็วเสียงพูด', number(cfg.voice, 'rate', { min: 0.5, max: 2, step: 0.05 })), field('เงียบนานเท่าไรถือว่าพูดจบ (ms)', number(cfg.voice.vad, 'silenceMs', { min: 300, max: 5000, step: 50 })),
          field('ต้องดังกว่าเสียงรอบข้าง (dB)', number(cfg.voice.vad, 'marginDb', { min: 3, max: 40 })), field('เผื่อเสียงลำโพงตอนพูดแทรก (dB)', number(cfg.voice.vad, 'bargeInBoostDb', { min: 0, max: 40 }))),
        check('พูดแทรกเพื่อหยุดข้าวหอมได้', cfg.voice.bargeIn, (v) => { cfg.voice.bargeIn = v; }), check('อ่านคำตอบออกเสียงแม้พิมพ์ถาม', cfg.voice.speakTyped, (v) => { cfg.voice.speakTyped = v; }),
        h('div', { class: 'row' }, action('ลองฟังเสียง', async () => { voice.enqueue((await call('testVoice')).audio); }))),
      group('ตัวตน', h('div', { class: 'row' }, field('ชื่อผู้ช่วย', text(cfg.assistant, 'name')), field('เรียกคุณว่า', text(cfg.assistant, 'userName'))), field('บุคลิก', text(cfg.assistant, 'style'))),
      group('ข้อมูล', h('div', { class: 'row' }, h('span', { class: 'grow' }, cfg.dataDir), action('เลือกโฟลเดอร์', async (button) => { const dir = await call('pickFolder'); if (dir) { cfg.dataDir = dir; button.previousElementSibling.textContent = dir; } })),
        note('เปลี่ยนโฟลเดอร์แล้วไฟล์เดิมจะไม่ถูกย้ายให้'), field('คืนหน่วยความจำหลังซ่อนกี่นาที', number(cfg.ui, 'releaseAfterMinutes', { min: 0, max: 1440 }))),
      h('div', { class: 'row' }, save('app', cfg), action('เริ่มบทสนทนาใหม่', () => call('newConversation'))),
    ];
  },
};

export const panels = { finance, memory, skills, tools, briefing, shortcuts, settings };
