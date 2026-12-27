import assert from 'node:assert/strict';
import test from 'node:test';
import { Assistant } from '../src/main/assistant.js';
import { DataStore } from '../src/main/store.js';
import { ToolRegistry, internalTools } from '../src/main/tools.js';
import { tempDir } from './helpers.js';

function setup(t, script, { speech } = {}) {
  const store = new DataStore(tempDir(t));
  const events = [];
  const requests = [];
  const tools = new ToolRegistry({});
  tools.replaceSource('internal', internalTools({ getStore: () => store, sources: {}, startBriefing: () => 'ok' }));
  const llm = { chat: async (req) => {
    requests.push(structuredClone({ task: req.task, messages: req.messages }));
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
  const r = await assistant.send('จ่ายค่าข้าว 60');
  assert.equal(r.text, 'จดให้แล้วค่ะ');
  assert.equal(store.queryLedger().expense, 60);
  assert.deepEqual(requests.map((q) => q.task), ['chat', 'tools']);
  assert.deepEqual(requests[1].messages.slice(-2).map((m) => m.role), ['assistant', 'tool']);
  assert.ok(events.some((e) => e.type === 'answer' && e.label === 'p/m'));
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

test('topics are counted when a session ends, but never from the mock', async (t) => {
  const { assistant, store } = setup(t, [{ content: 'ok' }, { content: '["หุ้นไทย"]' }, { content: 'ok' }, { content: '["ปลอม"]', provider: 'mock' }]);
  await assistant.send('หุ้น'); await assistant.endSession();
  await assistant.send('x'); await assistant.endSession();
  assert.equal(store.bullets('topics').length, 1);
});
