import assert from 'node:assert/strict';
import test from 'node:test';
import { ChainExhaustedError, ChainRunner, ProviderError } from '../src/chain.js';
import { Llm } from '../src/llm.js';
import { fastRetry, say, serve, sse, toolCall } from './helpers.js';

const messages = [{ role: 'user', content: 'hi' }];

// Two fake providers on one HTTP server: /a and /b. Each handler gets the 1-based call count.
async function setup(t, { a, b, chain, retry = fastRetry, keys = { A: 'key-a', B: 'key-b' } }) {
  const calls = { a: 0, b: 0 };
  const base = await serve(t, async (req, res) => {
    const which = req.url[1];
    let body = '';
    for await (const c of req) body += c;
    calls[which]++;
    await { a, b }[which](res, calls[which], JSON.parse(body), req);
  });
  const config = {
    retry,
    providers: { a: { baseUrl: `${base}/a`, keyName: 'A' }, b: { baseUrl: `${base}/b/`, keyName: 'B' } },
    chains: { chat: chain ?? [{ provider: 'a', model: 'm1' }, { provider: 'b', model: 'm2' }, { provider: 'mock' }] },
  };
  const runner = new ChainRunner({ retry: () => config.retry });
  return { calls, runner, llm: new Llm({ getConfig: () => config, secrets: { get: (k) => keys[k] }, runner }) };
}
const ok = (text) => (res) => sse(res, say(text), say('', 'stop'), '[DONE]');
const fail = (status, headers = {}, body = '{}') => (res) => { res.writeHead(status, headers); res.end(body); };

test('streams from the first provider and reports who answered', async (t) => {
  const { llm, calls } = await setup(t, { a: (res, n, body, req) => {
    assert.equal(req.headers.authorization, 'Bearer key-a');
    assert.equal(body.model, 'm1');
    sse(res, say('สวัส'), say('ดี', 'stop'), '[DONE]');
  }, b: ok('no') });
  const deltas = [];
  const r = await llm.chat({ task: 'chat', messages, onDelta: (d) => deltas.push(d) });
  assert.deepEqual([r.content, r.label, r.fallbacks, deltas], ['สวัสดี', 'a/m1', [], ['สวัส', 'ดี']]);
  assert.deepEqual(calls, { a: 1, b: 0 });
});

test('5xx is retried on the same provider before falling back', async (t) => {
  const { llm, calls } = await setup(t, { a: (res, n) => (n === 1 ? fail(503)(res) : ok('ok')(res)), b: ok('no') });
  assert.equal((await llm.chat({ task: 'chat', messages })).label, 'a/m1');
  assert.deepEqual(calls, { a: 2, b: 0 });
});

test('429 with a long Retry-After moves on at once and the provider then cools down', async (t) => {
  const { llm, calls } = await setup(t, { a: fail(429, { 'Retry-After': '30' }), b: ok('จาก b') });
  const first = await llm.chat({ task: 'chat', messages });
  assert.equal(first.label, 'b/m2');
  assert.match(first.fallbacks[0].error, /429/);
  const second = await llm.chat({ task: 'chat', messages });
  assert.deepEqual([second.fallbacks, second.isFallback], [[], true], 'still labelled as a fallback while the primary rests');
  assert.deepEqual(calls, { a: 1, b: 2 }, 'the cooling provider is not asked again');
});

test('when every provider is out, a short rate limit is waited out instead of dropping the message', async (t) => {
  const { llm, calls } = await setup(t, { a: (res, n) => (n === 1 ? fail(429, { 'Retry-After': '0.2' })(res) : ok('รอแล้วได้')(res)), b: fail(401), retry: { ...fastRetry, attempts: 1 }, chain: [{ provider: 'a', model: 'm1' }, { provider: 'b', model: 'm2' }] });
  const started = Date.now();
  assert.equal((await llm.chat({ task: 'chat', messages })).content, 'รอแล้วได้');
  assert.ok(Date.now() - started >= 190);
  assert.deepEqual(calls, { a: 2, b: 1 });
});

test('a bad key is not retried', async (t) => {
  const { llm, calls } = await setup(t, { a: fail(401), b: ok('b') });
  assert.equal((await llm.chat({ task: 'chat', messages })).label, 'b/m2');
  assert.equal(calls.a, 1);
});

test('a missing key skips the provider without a request', async (t) => {
  const { llm, calls } = await setup(t, { a: ok('a'), b: ok('b'), keys: { B: 'key-b' } });
  assert.equal((await llm.chat({ task: 'chat', messages })).label, 'b/m2');
  assert.equal(calls.a, 0);
});

test('a stalled provider times out and falls back', async (t) => {
  const { llm } = await setup(t, { a: () => {}, b: ok('b'), retry: { ...fastRetry, attempts: 1, timeoutMs: 80 } });
  const r = await llm.chat({ task: 'chat', messages });
  assert.equal(r.label, 'b/m2');
  assert.match(r.fallbacks[0].error, /หมดเวลา/);
});

test('invalid tool output (bad JSON, then bad schema) is retried and then falls back', async (t) => {
  const { llm, calls } = await setup(t, {
    a: (res, n) => sse(res, toolCall('add', n === 1 ? '{"x":' : '{"x":"no"}'), '[DONE]'),
    b: (res) => sse(res, toolCall('add', '{"x":1}'), '[DONE]'),
  });
  const r = await llm.chat({ task: 'chat', messages, validateToolCall: (_, args) => (typeof args.x === 'number' ? null : 'x ต้องเป็นตัวเลข') });
  assert.equal(r.label, 'b/m2');
  assert.deepEqual(r.toolCalls[0].args, { x: 1 });
  assert.equal(calls.a, 2);
  assert.match(r.fallbacks[1].error, /x ต้องเป็นตัวเลข/);
});

test('Groq tool_use_failed (HTTP 400) counts as invalid tool output', async (t) => {
  const { llm, calls } = await setup(t, { a: (res, n) => (n === 1 ? fail(400, {}, '{"error":{"code":"tool_use_failed"}}')(res) : ok('ok')(res)), b: ok('b') });
  assert.equal((await llm.chat({ task: 'chat', messages })).label, 'a/m1');
  assert.equal(calls.a, 2);
});

test('text from a provider that dies mid-answer is reset before the next one speaks', async (t) => {
  const { llm } = await setup(t, { a: (res) => sse(res, say('ครึ่ง'), { error: { code: 502, message: 'upstream died' } }), b: ok('เต็ม'), retry: { ...fastRetry, attempts: 1 } });
  let shown = '';
  const r = await llm.chat({ task: 'chat', messages, onDelta: (d) => { shown += d; }, onReset: () => { shown = ''; } });
  assert.deepEqual([r.content, shown], ['เต็ม', 'เต็ม']);
});

test('a stream cut off without a finish marker is a failure, not a short answer', async (t) => {
  const { llm } = await setup(t, { a: (res) => sse(res, say('ขาด')), b: ok('ครบ'), retry: { ...fastRetry, attempts: 1 } });
  assert.equal((await llm.chat({ task: 'chat', messages })).content, 'ครบ');
});

test('the mock answers last, labelled as mock; without it the error lists every attempt', async (t) => {
  const { llm } = await setup(t, { a: fail(500), b: fail(500) });
  assert.equal((await llm.chat({ task: 'chat', messages })).provider, 'mock');
  const bare = await setup(t, { a: fail(500), b: fail(401), chain: [{ provider: 'a', model: 'm1' }, { provider: 'b', model: 'm2' }] });
  await assert.rejects(bare.llm.chat({ task: 'chat', messages }), (e) => e instanceof ChainExhaustedError && e.attempts.length === 3);
});

test('cooling providers are still tried before the mock, and the cooldown grows', async () => {
  let now = 0;
  const runner = new ChainRunner({ retry: () => ({ ...fastRetry, attempts: 1 }), now: () => now });
  const chain = [{ provider: 'x' }, { provider: 'mock' }];
  const down = async (e) => { if (e.provider === 'mock') return 'mock'; throw new ProviderError('down', { retryable: true }); };
  await runner.run('t', chain, down);
  assert.equal(runner.cooling.get('x').until, 60_000);
  now = 70_000;
  await runner.run('t', chain, down);
  assert.equal(runner.cooling.get('x').until, 70_000 + 120_000);
  assert.equal((await runner.run('t', chain, async (e) => e.provider)).value, 'x');
  assert.equal(runner.cooling.size, 0);
});

test('user abort stops the chain instead of falling back', async (t) => {
  const { llm, calls } = await setup(t, { a: () => {}, b: ok('b') });
  const ac = new AbortController();
  setTimeout(() => ac.abort(new Error('stop')), 40);
  await assert.rejects(llm.chat({ task: 'chat', messages, signal: ac.signal }), /stop/);
  assert.equal(calls.b, 0);
});
