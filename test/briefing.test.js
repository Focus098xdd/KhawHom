import assert from 'node:assert/strict';
import test from 'node:test';
import { Briefing, briefingCard, isDue } from '../src/main/briefing.js';
import { DiscordBot } from '../src/main/discord.js';
import { parseRss } from '../src/main/sources.js';
import { ToolRegistry } from '../src/main/tools.js';

const cfg = { max_seconds: 30, news: { limit: 3, topics: ['หุ้น'] }, market_symbols: ['A', 'B'], tools: [], include_ledger: false, include_notes: false };

function setup({ config = {}, discord = {}, llm, synthesize, sources = {}, tools = new ToolRegistry({}) } = {}) {
  const log = [];
  const voice = { play: async (a) => { log.push(`play:${a.text}`); }, leave: () => log.push('leave') };
  const briefing = new Briefing({
    getConfig: () => ({ ...cfg, ...config }),
    getStore: () => ({ queryLedger: () => { log.push('ledger'); return { income: 1, expense: 2, net: -1 }; }, text: () => { log.push('notes'); return 'ลับ'; } }),
    llm: { chat: llm ?? (async () => ({ content: 'บทบรีฟ', label: 'p/m', provider: 'p' })) },
    speech: { synthesize: synthesize ?? (async (text) => ({ text })) },
    tools,
    sources: { getNews: async ({ topic }) => [{ title: topic ?? 'ข่าวเช้า', link: 'https://n' }], getMarket: async () => [{ symbol: 'A', name: 'A', price: 1, changePercent: 1 }, { symbol: 'B', name: 'B', price: 1, changePercent: -3 }], ...sources },
    discord: { join: async () => { log.push('join'); return voice; }, post: async (e) => { log.push('post'); log.card = e; }, ...discord },
  });
  return { briefing, log };
}

test('joins, posts, speaks and leaves, with the biggest drop first and private data off', async () => {
  const { briefing, log } = setup();
  const r = await briefing.run();
  assert.deepEqual([...log], ['join', 'post', 'play:บทบรีฟ', 'leave']);
  assert.deepEqual([r.spoken, r.posted, r.errors], [true, true, []]);
  assert.match(log.card.fields[0].value, /^▼ B/);
});

test('leaves the channel when speaking fails', async () => {
  const { briefing, log } = setup({ synthesize: async () => { throw new Error('TTS ล่ม'); } });
  const r = await briefing.run();
  assert.equal(log.at(-1), 'leave');
  assert.deepEqual([r.spoken, r.posted], [false, true]);
  assert.match(r.errors.join(), /TTS ล่ม/);
});

test('a hung step hits the time limit and still leaves', async () => {
  const { briefing, log } = setup({ config: { max_seconds: 0.1 }, synthesize: (_, { signal }) => new Promise((_r, reject) => signal.addEventListener('abort', () => reject(signal.reason))) });
  const keepAlive = setTimeout(() => {}, 5000); // AbortSignal.timeout does not hold the process open
  const r = await briefing.run();
  clearTimeout(keepAlive);
  assert.equal(log.at(-1), 'leave');
  assert.match(r.errors.join(), /เกินเวลา/);
});

test('without voice the text channel still gets the briefing', async () => {
  const { briefing, log } = setup({ discord: { join: async () => { throw new Error('ไม่มีสิทธิ์'); } } });
  const r = await briefing.run();
  assert.deepEqual([...log], ['post']);
  assert.match(r.errors[0], /ไม่มีสิทธิ์/);
});

test('no LLM and dead sources still produce an honest plain script', async () => {
  const { briefing } = setup({ llm: async () => { throw new Error('หมดทุกตัว'); }, sources: { getNews: async () => { throw new Error('ข่าวล่ม'); }, getMarket: async () => { throw new Error('ตลาดล่ม'); } } });
  const r = await briefing.run();
  assert.match(r.script, /ดึงข่าวไม่ได้/);
  assert.match(r.errors.join(), /ตลาดล่ม/);
  assert.equal(r.spoken, true);
});

test('ledger and notes are read only when enabled; tools that need approval are skipped', async () => {
  const tools = new ToolRegistry({ getPermissions: () => ({ good: 'allow' }) });
  tools.replaceSource('x', ['good', 'needs_ok'].map((name) => ({ name, run: () => 'ข้อมูล' })));
  const { briefing, log } = setup({ config: { include_ledger: true, tools: [{ name: 'good' }, { name: 'needs_ok' }] }, tools });
  const data = await briefing.gather();
  assert.deepEqual([[...log], data.notes, data.extras.map((e) => e.name)], [['ledger'], null, ['good']]);
  assert.match(data.problems.join(), /needs_ok/);
});

test('two triggers at once share one run', async () => {
  const { briefing, log } = setup();
  await Promise.all([briefing.run(), briefing.run()]);
  assert.equal(log.filter((x) => x === 'join').length, 1);
});

test('schedule: right day and minute, once a day, with a short grace period', () => {
  const c = { schedule: { enabled: true, time: '08:00', days: [1] } };
  const monday = (h, m) => new Date(2026, 11, 28, h, m);
  assert.equal(isDue(c, monday(7, 59)), false);
  assert.equal(isDue(c, monday(8, 0)), true);
  assert.equal(isDue(c, monday(8, 9)), true);
  assert.equal(isDue(c, monday(8, 10)), false);
  assert.equal(isDue(c, monday(8, 1), '2026-12-28'), false);
  assert.equal(isDue(c, new Date(2026, 11, 29, 8, 0)), false);
});

test('cards stay inside Discord limits', () => {
  const news = Array.from({ length: 40 }, (_, i) => ({ title: `[ข่าว] ${i} ${'ย'.repeat(80)}`, link: `https://n/${i}` }));
  const card = briefingCard({ date: 'd', news, market: [], ledger: null, problems: [] }, 'ย'.repeat(5000), 'x');
  assert.ok(card.description.length <= 4096 && card.fields.every((f) => f.value.length <= 1024 && f.value));
});

test('/briefing honours the guild and the allow-list', () => {
  const bot = new DiscordBot({ getConfig: () => ({ guild_id: 'g', allowed_user_ids: ['me'] }) });
  const from = (guildId, id) => bot.isAllowed({ guildId, user: { id } });
  assert.deepEqual([from('g', 'me'), from('g', 'other'), from('h', 'me')], [true, false, false]);
});

test('RSS: entities decoded, publisher suffix removed', () => {
  const xml = '<item><title>ก &amp; ข &#3588; - ไทยรัฐ</title><link>https://a</link><source url="x">ไทยรัฐ</source></item><item><title><![CDATA[สอง]]></title></item>';
  assert.deepEqual(parseRss(xml, 5).map((n) => n.title), ['ก & ข ค', 'สอง']);
});
