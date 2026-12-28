import assert from 'node:assert/strict';
import test from 'node:test';
import { Briefing, briefingCard, isDue } from '../src/briefing.js';
import { DiscordBot, discordToken } from '../src/discord.js';
import { parseRss } from '../src/sources.js';
import { ToolRegistry } from '../src/tools.js';

const cfg = { max_seconds: 30, news: { limit: 3, topics: ['หุ้น'] }, market_symbols: ['A', 'B'], tools: [], include_ledger: false, include_notes: false };

function setup({ config = {}, discord = {}, llm, sources = {}, tools = new ToolRegistry({}) } = {}) {
  const log = [];
  const briefing = new Briefing({
    getConfig: () => ({ ...cfg, ...config }),
    getStore: () => ({ queryLedger: () => { log.push('ledger'); return { income: 1, expense: 2, net: -1 }; }, text: () => { log.push('notes'); return 'ลับ'; } }),
    llm: { chat: llm ?? (async () => ({ content: 'บทบรีฟ', label: 'p/m', provider: 'p' })) },
    tools,
    sources: { getNews: async ({ topic }) => [{ title: topic ?? 'ข่าวเช้า', link: 'https://n' }], getMarket: async () => [{ symbol: 'A', name: 'A', price: 1, changePercent: 1 }, { symbol: 'B', name: 'B', price: 1, changePercent: -3 }], ...sources },
    discord: { state: { status: 'ready' }, post: async (e) => { log.push('post'); log.card = e; }, ...discord },
  });
  return { briefing, log, write: () => briefing.write(new AbortController().signal) };
}

test('writes a script and posts the card, with the biggest drop first and private data off', async () => {
  const { write, log } = setup();
  assert.deepEqual(await write(), { content: 'บทบรีฟ', label: 'p/m', problems: [] });
  assert.deepEqual([...log], ['post']);
  assert.match(log.card.fields[0].value, /^▼ B/);
});

test('needs no Discord bot, and a card that cannot be sent does not stop the briefing', async () => {
  const off = setup({ discord: { state: { status: 'off' } } });
  assert.deepEqual([(await off.write()).problems, [...off.log]], [[], []]);
  const broken = await setup({ discord: { post: async () => { throw new Error('ไม่มีสิทธิ์'); } } }).write();
  assert.equal(broken.content, 'บทบรีฟ');
  assert.match(broken.problems.join(), /ไม่มีสิทธิ์/);
});

test('a hung step hits the time limit', async () => {
  const { write } = setup({ config: { max_seconds: 0.1 }, llm: ({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))) });
  const keepAlive = setTimeout(() => {}, 5000); // AbortSignal.timeout does not hold the process open
  await assert.rejects(write(), /เกินเวลา/);
  clearTimeout(keepAlive);
});

test('no LLM and dead sources still produce an honest plain script', async () => {
  const r = await setup({ llm: async () => { throw new Error('หมดทุกตัว'); }, sources: { getNews: async () => { throw new Error('ข่าวล่ม'); }, getMarket: async () => { throw new Error('ตลาดล่ม'); } } }).write();
  assert.match(r.content, /ดึงข่าวไม่ได้/);
  assert.match(r.problems.join(), /ตลาดล่ม/);
});

test('ledger and notes are read only when enabled; tools that need approval are skipped', async () => {
  const tools = new ToolRegistry({ getPermissions: () => ({ good: 'allow' }) });
  tools.replaceSource('x', ['good', 'needs_ok'].map((name) => ({ name, run: () => 'ข้อมูล' })));
  const { briefing, log } = setup({ config: { include_ledger: true, tools: [{ name: 'good' }, { name: 'needs_ok' }] }, tools });
  const data = await briefing.gather();
  assert.deepEqual([[...log], data.notes, data.extras.map((e) => e.name)], [['ledger'], null, ['good']]);
  assert.match(data.problems.join(), /needs_ok/);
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

test('Discord sign-in: a code once, then renewed with a token that changes each time, and forgotten when it ends', async () => {
  const saved = { DISCORD_CLIENT_SECRET: 's' };
  const secrets = { get: (k) => saved[k], set: (k, v) => { saved[k] = v; } };
  const sent = [];
  let reply = { access_token: 'a1', refresh_token: 'r1' };
  const fetch = async (_, { body }) => { sent.push(Object.fromEntries(body)); return Response.json(reply, { status: reply.error ? 400 : 200 }); };
  const sign = (code) => discordToken({ clientId: 'c', secrets, code, fetch });
  assert.equal(await sign(), null);
  assert.equal(sent.length, 0);
  assert.equal(await sign('code'), 'a1');
  assert.deepEqual([sent[0].grant_type, sent[0].code, sent[0].redirect_uri], ['authorization_code', 'code', 'http://localhost']);
  reply = { access_token: 'a2', refresh_token: 'r2' };
  assert.equal(await sign(), 'a2');
  assert.deepEqual([sent[1].refresh_token, saved.DISCORD_REFRESH_TOKEN], ['r1', 'r2']);
  reply = { error: 'invalid_client' };
  await assert.rejects(sign(), /invalid_client/);
  assert.equal(saved.DISCORD_REFRESH_TOKEN, 'r2', 'a wrong secret must not lose the sign-in');
  reply = { error: 'invalid_grant' };
  assert.equal(await sign(), null);
  assert.equal(await sign(), null);
  assert.equal(sent.length, 4);
});
