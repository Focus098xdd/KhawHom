import assert from 'node:assert/strict';
import test from 'node:test';
import { Assistant, mayBeTransaction } from '../src/assistant.js';
import { DataStore } from '../src/store.js';
import { ToolRegistry, internalTools } from '../src/tools.js';
import { tempDir } from './helpers.js';

function setup(t, script, { speech } = {}) {
  const store = new DataStore(tempDir(t));
  const events = [];
  const requests = [];
  const tools = new ToolRegistry({});
  tools.replaceSource('internal', internalTools({ getStore: () => store, sources: {}, startBriefing: () => 'ok' }));
  const llm = { chat: async (req) => {
    requests.push(structuredClone({ task: req.task, messages: req.messages, toolChoice: req.toolChoice, tools: req.tools?.map((x) => x.function.name) }));
    const step = script.shift();
    return typeof step === 'function' ? step(req) : { content: '', toolCalls: [], provider: 'p', model: 'm', label: 'p/m', fallbacks: [], ...step };
  } };
  const assistant = new Assistant({ getConfig: () => ({ assistant: { name: 'ข้าวหอม', userName: '', style: '' } }), getStore: () => store, llm, speech, tools, skills: { active: () => [] }, emit: (e) => events.push(e) });
  t.after(() => clearTimeout(assistant.idle));
  return { assistant, store, events, requests };
}
const call = (name, args) => ({ id: 'c1', name, args, rawArgs: JSON.stringify(args) });

test('runs a tool, feeds the result back on the tools chain, and logs the turn', async (t) => {
  const { assistant, store, requests, events } = setup(t, [
    { toolCalls: [call('add_transaction', { type: 'expense', amount: 60, category: 'อาหาร' })] },
    { content: 'จดให้แล้วค่ะ' },
  ]);
  const r = await assistant.send('จ่ายค่าข้าว 60 เดือนนี้ใช้ไปเท่าไร');
  assert.equal(r.text, 'จดให้แล้วค่ะ');
  assert.equal(store.queryLedger().expense, 60);
  assert.deepEqual(requests.map((q) => q.task), ['chat', 'tools']);
  assert.deepEqual(requests[1].messages.slice(-2).map((m) => m.role), ['assistant', 'tool']);
  assert.ok(events.some((e) => e.type === 'answer' && e.label === 'p/m'));
});

test('long tool traffic is not resent with later messages, and stays valid', async (t) => {
  const long = 'ย'.repeat(1000);
  const { assistant, requests } = setup(t, [{ toolCalls: [call('remember_fact', { text: long })] }, { content: 'ค่ะ' }, { content: 'ค่ะ' }]);
  assistant.tools.tools.get('remember_fact').run = () => long;
  await assistant.send('จำไว้');
  assert.ok(requests[1].messages.at(-1).content.length >= 1000, 'the turn itself sees everything');
  await assistant.send('ต่อ');
  const replay = requests[2].messages.slice(1);
  assert.deepEqual(replay.map((m) => m.role), ['user', 'assistant', 'tool', 'assistant', 'user']);
  assert.ok(JSON.stringify(replay).length < 900);
  assert.deepEqual(JSON.parse(replay[1].tool_calls[0].function.arguments), {});
});

test('money messages must go through a tool; a question gets a normal answer', async (t) => {
  for (const text of ['วันนี้ซื้อชายเย็นไป 20 จดให้หน่อยสิ', 'วันนี้ชื่อซื้อชายเย็นไป 20', 'ได้ตังมา 60 บาท', 'กินข้าวไปห้าสิบ', 'จดให้ด้วย']) assert.ok(mayBeTransaction(text), text);
  for (const text of ['วันนี้วันที่เท่าไร', 'สวัสดี', 'ทอยเต๋า 2 ลูก']) assert.ok(!mayBeTransaction(text), text);
  const { assistant, store, requests } = setup(t, [{ toolCalls: [call('no_transaction', {})] }, { content: 'แพงไปค่ะ' }, { content: 'ดีค่ะ' }]);
  await assistant.send('โทรศัพท์ 30000 บาทน่าซื้อไหม');
  assert.equal(requests[0].toolChoice, 'required');
  assert.ok(requests[0].tools.includes('no_transaction') && requests[0].tools.includes('add_transaction'));
  assert.deepEqual([requests[1].toolChoice, requests[1].tools.includes('no_transaction')], [undefined, false]);
  assert.equal(store.queryLedger().count, 0);
  await assistant.send('สวัสดี');
  assert.equal(requests[2].toolChoice, undefined);
});

test('an answer that claims to have saved when nothing was saved is called out', async (t) => {
  const refuses = () => { throw new Error('HTTP 400 tool_choice not supported'); };
  const { assistant, events } = setup(t, [refuses, { content: 'บันทึก 20 บาทเรียบร้อยแล้วค่ะ' }, { toolCalls: [call('add_transaction', { type: 'expense', amount: 20, category: 'x' })] }, { content: 'จดแล้วค่ะ' }]);
  assert.match((await assistant.send('ซื้อชาเย็น 20')).text, /เรียบร้อย/, 'still answers without tool_choice');
  assert.equal(events.filter((e) => e.type === 'notice').length, 1);
  await assistant.send('ซื้อชาเย็น 20');
  assert.equal(events.filter((e) => e.type === 'notice').length, 1);
});

test('a plain entry is confirmed from the ledger with one request; more than that goes back to the model', async (t) => {
  const add = (amount, extra) => call('add_transaction', { type: 'expense', amount, category: 'อาหาร', ...extra });
  const { assistant, requests, store } = setup(t, [
    { toolCalls: [add(1200, { note: 'ชาเย็น' })] },
    { toolCalls: [add(60)] }, { toolCalls: [add(500)] }, { content: 'ครบสองรายการค่ะ' },
    { toolCalls: [add(5, { date: '2026-02-30' })] }, { content: 'วันที่ไม่มีจริงค่ะ' },
  ]);
  assert.equal((await assistant.send('ซื้อชาเย็น 1200')).text, 'จดแล้วค่ะ จ่าย 1,200 บาท ชาเย็น จากเงินสด');
  assert.equal(requests.length, 1);
  await assistant.send('ข้าว 60 บาท น้ำมัน 500');
  assert.deepEqual([requests.length, store.queryLedger().expense], [4, 1760], 'items saved one at a time are not cut short');
  assert.equal((await assistant.send('จ่าย 5 บาท วันที่ 30 กุมภา')).text, 'วันที่ไม่มีจริงค่ะ', 'a failed save is never confirmed');
});

test('an entry goes to the primary wallet unless another is named, and the reply says what is left', async (t) => {
  const { assistant, store, requests } = setup(t, [
    { toolCalls: [call('add_transaction', { type: 'expense', amount: 60, category: 'อาหาร' })] },
    { toolCalls: [call('add_transaction', { type: 'income', amount: 1000, category: 'ขายของ', wallet: 'เงินสด' })] },
  ]);
  store.updateWallet({ wallet: 'ธนาคาร', balance: 5000, primary: true });
  assert.equal((await assistant.send('ซื้อข้าว 60')).text, 'จดแล้วค่ะ จ่าย 60 บาท อาหาร จากธนาคาร เหลือ 4,940 บาท');
  assert.equal((await assistant.send('ขายของได้เงินสด 1000')).text, 'จดแล้วค่ะ ได้ 1,000 บาท ขายของ เข้าเงินสด');
  assert.match(requests[0].messages[0].content, /กระเป๋าหลักคือ ธนาคาร/);
  assert.doesNotMatch(requests[0].messages[0].content, /5000/);
});

test('a plain note is confirmed from what was saved, and the model is told the coming weekdays', async (t) => {
  const { assistant, requests } = setup(t, [{ toolCalls: [call('add_note', { text: 'อ่านบทแรก', subject: 'อังกฤษ', due: '2027-01-01' })] }]);
  assert.equal((await assistant.send('จดการบ้านอังกฤษ อ่านบทแรก ส่งวันศุกร์')).text, 'จดแล้วค่ะ อังกฤษ อ่านบทแรก กำหนดวันศุกร์ที่ 2027-01-01');
  assert.equal(requests[0].toolChoice, 'required');
  const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1);
  assert.ok(requests[0].messages[0].content.includes(`${tomorrow.toLocaleDateString('th-TH', { weekday: 'short' })} ${tomorrow.toLocaleDateString('sv-SE')}`));
});

test('when the reply fails after saving, the user is told it was saved, not shown an error', async (t) => {
  const { assistant, events } = setup(t, [{ toolCalls: [call('add_transaction', { type: 'income', amount: 60, category: 'รายได้' })] }, () => { throw new Error('HTTP 429'); }]);
  assert.match((await assistant.send('ได้ตัง 60 เดือนนี้เหลือเท่าไร')).text, /^จดแล้วค่ะ ได้ 60 บาท รายได้ เข้าเงินสด แต่/);
  assert.ok(!events.some((e) => e.type === 'error'));
});

test('"yesterday" is worked out by the app, not the model', async (t) => {
  const wrong = { toolCalls: [call('add_transaction', { type: 'expense', amount: 5, category: 'x', date: '2025-11-23' })] };
  const { assistant, store } = setup(t, [structuredClone(wrong), structuredClone(wrong), structuredClone(wrong), structuredClone(wrong)]);
  const day = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d.toLocaleDateString('sv-SE'); };
  const dates = [];
  for (const text of ['เมื่อวานจ่าย 5', 'เมื่อวานซืนจ่าย 5', 'วันนี้จ่าย 5', 'จ่าย 5 วันที่ 23 พฤศจิกาปีก่อน']) {
    const before = new Set(store.queryLedger().entries.map((e) => e.id));
    await assistant.send(text);
    dates.push(store.queryLedger().entries.find((e) => !before.has(e.id)).date);
  }
  assert.deepEqual(dates, [day(1), day(2), day(0), '2025-11-23']);
});

test('memory is in the prompt and earlier turns are replayed', async (t) => {
  const { assistant, store, requests } = setup(t, [{ content: 'หนึ่ง' }, { content: 'สอง' }]);
  store.addFact('แพ้กุ้ง');
  await assistant.send('a'); await assistant.send('b');
  assert.match(requests[0].messages[0].content, /แพ้กุ้ง/);
  assert.deepEqual(requests[1].messages.slice(1).map((m) => m.content), ['a', 'หนึ่ง', 'b']);
});

test('interrupting keeps history valid: every tool call still has its result', async (t) => {
  const { assistant, requests, events } = setup(t, [
    { toolCalls: [call('remember_fact', { text: 'x' }), { ...call('remember_fact', { text: 'y' }), id: 'c2' }] },
    ({ signal, onDelta }) => new Promise((_, reject) => { onDelta('กำลังจะ'); signal.addEventListener('abort', () => reject(signal.reason)); }),
    { content: 'ค่ะ' },
  ]);
  const first = assistant.send('จำสองเรื่อง');
  while (requests.length < 2) await new Promise((r) => setTimeout(r, 5));
  await assistant.send('หยุด ฟังก่อน');
  assert.equal(await first, null);
  const replay = requests[2].messages.slice(1);
  assert.deepEqual(replay.map((m) => m.role), ['user', 'assistant', 'tool', 'tool', 'assistant', 'user']);
  assert.match(replay[4].content, /กำลังจะ \(ถูกขัดจังหวะ\)/);
  assert.ok(events.some((e) => e.type === 'interrupted' && e.turn === 1));
});

test('spoken answers arrive as ordered audio, and a TTS failure still leaves the text', async (t) => {
  const speech = { synthesize: async (text) => { await new Promise((r) => setTimeout(r, text.includes('หนึ่ง') ? 40 : 1)); return { audio: Buffer.from(text), format: 'webm', label: 'x' }; } };
  const stream = ({ onDelta }) => { for (const d of ['ประโยคที่หนึ่ง\n', 'ประโยคที่สอง\n', 'จบ']) onDelta(d); return { content: 'ครบ', toolCalls: [], label: 'p/m', fallbacks: [] }; };
  const good = setup(t, [stream], { speech });
  await good.assistant.send('a', { spoken: true });
  assert.deepEqual(good.events.filter((e) => e.type === 'audio').map((e) => e.audio.toString()), ['ประโยคที่หนึ่ง', 'ประโยคที่สอง', 'จบ']);
  const bad = setup(t, [stream], { speech: { synthesize: async () => { throw new Error('down'); } } });
  assert.equal((await bad.assistant.send('a', { spoken: true })).text, 'ครบ');
  assert.equal(bad.events.filter((e) => e.type === 'notice').length, 1);
});

const learnedReply = (o) => ({ content: `\`\`\`json\n${JSON.stringify({ facts: [], like: [], dislike: [], constraint: [], topics: [], ...o })}\n\`\`\`` });

test('learns lasting things from saved history into Markdown, reading each message once and only what the user said', async (t) => {
  const { assistant, store, requests, events } = setup(t, [
    { content: 'ข่าวลือว่าคุณเกลียดแมว' }, learnedReply({ facts: ['ทำงานเป็นช่างไฟ', 'รหัสผ่านคือ 1234', 'บัญชี 123-4-56789-0'], like: ['กาแฟดำ'], constraint: ['แพ้กุ้ง'], topics: ['งาน'] }),
    { content: 'ค่ะ' }, learnedReply({ facts: ['ทำงานเป็น ช่างไฟ', 7], like: ['ชาเย็น'] }),
  ]);
  store.addPreference('constraint', 'แพ้กุ้ง');
  await assistant.send('ผมเป็นช่างไฟ ชอบกาแฟดำ แพ้กุ้ง');
  await assistant.endSession();
  assert.ok(!requests[1].messages[1].content.includes('เกลียดแมว'));
  assert.deepEqual(store.bullets('profile'), [{ section: 'เรียนรู้จากที่คุยกัน', text: 'ทำงานเป็นช่างไฟ' }]);
  assert.deepEqual(store.bullets('likes').map((b) => b.text), ['กาแฟดำ', 'แพ้กุ้ง']);
  assert.match(store.bullets('topics')[0].text, /^งาน/);
  assert.deepEqual(events.slice(-2).map((e) => e.type), ['notice', 'changed']);
  await assistant.endSession();
  assert.equal(requests.length, 2, 'nothing new, so no request');
  await assistant.send('ชอบชาเย็นด้วย');
  await assistant.endSession();
  assert.ok(!requests[3].messages[1].content.includes('ผมเป็นช่างไฟ ชอบ'));
  assert.equal(store.bullets('profile').length, 1, 'the same fact with other spacing is not added twice');
});

test('a request to forget is pointed out to the model', async (t) => {
  const { assistant, requests } = setup(t, [{ content: 'ค่ะ' }, learnedReply({})]);
  await assistant.send('ลืมเรื่องแมวไปเลยนะ');
  await assistant.learn();
  assert.match(requests[1].messages[1].content, /ห้ามจำ":"ลืมเรื่องแมวไปเลยนะ/);
});

test('a forgotten memory is not learned again', async (t) => {
  const { assistant, store, requests } = setup(t, [{ content: 'ค่ะ' }, learnedReply({ facts: ['มีแมวชื่อส้ม'] })]);
  await assistant.send('ผมมีแมวชื่อส้ม');
  store.addFact('มีแมวชื่อส้ม');
  store.editBullet('profile', 'ส้ม', null);
  assert.deepEqual(await assistant.learn(), []);
  assert.match(requests[1].messages[1].content, /ห้ามจำ":"มีแมวชื่อส้ม/);
  assert.deepEqual(store.bullets('profile'), []);
});

test('learning keeps its place when no model answers, and one unreadable batch does not block the rest', async (t) => {
  const { assistant, store } = setup(t, [{ content: 'ค่ะ' }, { content: 'x', provider: 'mock' }, () => { throw new Error('down'); }, { content: 'พัง' }, { content: '{พัง' }]);
  await assistant.send('สวัสดี');
  assert.deepEqual(await assistant.learn(), []);
  await assert.rejects(assistant.learn(), /down/);
  assert.ok(store.unlearned(), 'still waiting to be read');
  assert.deepEqual(await assistant.learn(), []);
  assert.equal(store.unlearned(), null);
});
