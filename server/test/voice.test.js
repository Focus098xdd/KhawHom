import assert from 'node:assert/strict';
import test from 'node:test';
import { ChainRunner } from '../src/chain.js';
import { Speaker, Speech, chooseVoice, listVoices, speakable, takeSpeakable, withSpares } from '../src/speech.js';
import { fastRetry, serve } from './helpers.js';

test('Thai text is cut at natural points and never inside a word', () => {
  const [pieces, rest] = takeSpeakable('สวัสดีค่ะ วันนี้อากาศดีมากเลยนะคะ อยากไปไหนไหม\nราคา 3.5 บาท');
  assert.equal(pieces.join('|').replaceAll(' ', ''), 'สวัสดีค่ะวันนี้อากาศดีมากเลยนะคะอยากไปไหนไหม');
  assert.equal(rest, 'ราคา 3.5 บาท');
  const long = 'ข้าวหอมมะลิ'.repeat(60);
  const [cut] = takeSpeakable(long, { final: true });
  assert.ok(cut.length > 1 && cut.every((p) => p.length <= 220));
  assert.equal(cut.join(''), long);
});

test('markup, links and emoji are not read aloud', () => {
  assert.equal(speakable('**สวัสดี** [ข่าว](https://x.y) https://a.b 🎉\n- ข้อหนึ่ง'), 'สวัสดี ข่าว ข้อหนึ่ง');
  assert.equal(speakable('---'), '');
  assert.equal(speakable('งาน [Section 4] เสร็จ'), 'งาน Section 4 เสร็จ', 'HeyGen would skip what is in brackets');
});

test('choosing a voice puts it first, keeps fallbacks and does not grow the chain', () => {
  const edge = (voice) => ({ provider: 'edge', voice });
  const kore = { provider: 'openrouter', model: 'm', voice: 'Kore' };
  const [premwadee, niwat, ava, emma] = ['th-TH-PremwadeeNeural', 'th-TH-NiwatNeural', 'en-US-AvaMultilingualNeural', 'en-US-EmmaMultilingualNeural'].map(edge);
  const start = [premwadee, niwat, kore];
  assert.deepEqual(chooseVoice(start, niwat), [niwat, premwadee, kore]);
  assert.deepEqual(chooseVoice(chooseVoice(start, ava), emma), [emma, niwat, kore]);
  assert.deepEqual(chooseVoice([kore, niwat], ava), [ava, kore, niwat], 'a paid voice stays as a fallback');
  assert.deepEqual(start, [premwadee, niwat, kore], 'the saved chain is not changed in place');
  const nadine = listVoices(start).find((v) => v.name === 'Nadine').entry;
  assert.deepEqual(chooseVoice([premwadee], nadine), [nadine, premwadee], 'the free voice in use stays as the fallback');
  const slow = { ...nadine, timeoutMs: 60_000 };
  assert.deepEqual(chooseVoice([premwadee, slow], listVoices([premwadee, slow])[0].entry)[0], slow, 'settings made by hand are kept');
  const listed = listVoices([kore, niwat]);
  assert.equal(new Set(listed.map((v) => v.id)).size, listed.length);
  assert.deepEqual(listed.filter((v) => v.selected).map((v) => [v.name, v.detail]), [['Kore', 'openrouter m']]);
});

test('STT and TTS use the same fallback chain', async (t) => {
  const hits = [];
  const base = await serve(t, async (req, res) => {
    let body = Buffer.alloc(0);
    for await (const c of req) body = Buffer.concat([body, c]);
    hits.push(req.url);
    if (req.url.startsWith('/down')) { res.writeHead(500); res.end(); return; }
    if (req.url.endsWith('/transcriptions')) { assert.match(body.toString('latin1'), /name="language"\r\n\r\nth/); res.end('{"text":" สวัสดี "}'); return; }
    assert.deepEqual(JSON.parse(body), { model: 'tts', input: 'ลอง', voice: 'v', response_format: 'wav' });
    res.end('RIFF');
  });
  const chain = (model, voice) => [{ provider: 'down', model, voice }, { provider: 'up', model, voice }];
  const config = { retry: { ...fastRetry, attempts: 1 }, voice: { language: 'th', rate: 1 }, providers: { down: { baseUrl: `${base}/down`, keyName: null }, up: { baseUrl: `${base}/up`, keyName: null } }, chains: { stt: chain('stt'), tts: chain('tts', 'v') } };
  const speech = new Speech({ getConfig: () => config, secrets: {}, runner: new ChainRunner({ retry: () => config.retry }) });
  assert.deepEqual(await speech.transcribe(Buffer.from('wav')), { text: 'สวัสดี', label: 'up/stt' });
  assert.equal((await speech.synthesize('ลอง')).label, 'up/tts/v');
  assert.equal(hits.length, 4);
});

test('a single chosen voice still has others to fall back on, same gender first, and nobody is moved to Edge unasked', () => {
  const voices = (chain) => withSpares(chain).map((e) => e.voice);
  assert.deepEqual(voices([{ provider: 'edge', voice: 'th-TH-PremwadeeNeural' }]).slice(0, 4), ['th-TH-PremwadeeNeural', 'en-US-AvaMultilingualNeural', 'en-US-EmmaMultilingualNeural', 'th-TH-NiwatNeural']);
  assert.equal(voices([{ provider: 'edge', voice: 'en-US-BrianMultilingualNeural' }])[1], 'th-TH-NiwatNeural');
  assert.equal(new Set(voices([{ provider: 'edge', voice: 'th-TH-NiwatNeural' }, { provider: 'edge', voice: 'th-TH-PremwadeeNeural' }])).size, 6);
  const own = [{ provider: 'openrouter', model: 'm', voice: 'Kore' }];
  assert.deepEqual(withSpares(own), own);
});

// A pretend OpenRouter: `answer` handles each request, `sent` holds what was asked for.
async function heygen(t, answer, { key = 'sk-or-test-key', params } = {}) {
  const sent = [];
  const base = await serve(t, async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    if (req.url.startsWith('/spare')) { res.end('RIFFspare'); return; }
    sent.push({ url: req.url, auth: req.headers.authorization, ...JSON.parse(body) });
    answer(res, sent.length);
  });
  const nadine = { provider: 'openrouter', model: 'heygen/heygen-voice-1-turbo:free', voice: 'nadine', format: 'pcm', ...(params && { params }) };
  const config = {
    retry: fastRetry, voice: { language: 'th', rate: 1 },
    providers: { openrouter: { baseUrl: base, keyName: 'OPENROUTER_API_KEY' }, spare: { baseUrl: `${base}/spare`, keyName: null } },
    chains: { tts: [nadine, { provider: 'spare', model: 's' }] },
  };
  const logged = [];
  const runner = new ChainRunner({ retry: () => config.retry, log: { info() {}, warn: (...a) => logged.push(JSON.stringify(a)) } });
  return { speech: new Speech({ getConfig: () => config, secrets: { get: () => key }, runner }), sent, runner, logged };
}
const pcm = (res, bytes = Buffer.from([1, 0, 2, 0, 3])) => { res.writeHead(200, { 'Content-Type': 'audio/pcm;rate=44100;channels=1' }); res.end(bytes); };

test('HeyGen PCM is asked for as documented and comes back as a WAV at its own sample rate', async (t) => {
  const { speech, sent } = await heygen(t, (res) => pcm(res));
  const { audio, format, label } = await speech.synthesize('เช็ก Docker container ให้ก่อนนะคะ');
  assert.deepEqual(sent, [{ url: '/audio/speech', auth: 'Bearer sk-or-test-key', model: 'heygen/heygen-voice-1-turbo:free', input: 'เช็ก Docker container ให้ก่อนนะคะ', voice: 'nadine', response_format: 'pcm' }]);
  assert.deepEqual([format, label], ['wav', 'openrouter/heygen/heygen-voice-1-turbo:free/nadine']);
  assert.deepEqual([audio.toString('latin1', 0, 4), audio.toString('latin1', 8, 16), audio.readUInt16LE(22), audio.readUInt32LE(24), audio.readUInt32LE(28), audio.readUInt16LE(34), audio.readUInt32LE(40)], ['RIFF', 'WAVEfmt ', 1, 44100, 88200, 16, 4]);
  assert.equal(audio.length, 48, 'half a sample at the end is dropped');
  await speech.synthesize('เช็ก Docker container ให้ก่อนนะคะ');
  assert.equal(sent.length, 1, 'the same sentence is not bought twice');
});

test('a fixed language goes to HeyGen only when it is set', async (t) => {
  const params = { provider: { options: { heygen: { language: 'th' } } } };
  const { speech, sent } = await heygen(t, (res) => pcm(res), { params });
  await speech.synthesize('ลอง');
  assert.deepEqual(sent[0].provider, params.provider);
});

test('no key, no quota, or something that is not sound: the next voice speaks, and the key is never logged', async (t) => {
  const label = async (...args) => { const made = await heygen(t, ...args); return { ...made, label: (await made.speech.synthesize('ลอง')).label }; };
  const none = await label(() => {}, { key: '' });
  assert.deepEqual([none.label, none.sent.length], ['spare/s', 0]);
  const tomorrow = Date.now() + 3_600_000;
  const spent = await label((res) => { res.writeHead(429, { 'X-RateLimit-Reset': tomorrow }); res.end('{"error":{"message":"free-models-per-day"}}'); });
  assert.deepEqual([spent.label, spent.sent.length], ['spare/s', 1], 'a used-up day is not retried');
  assert.ok(Math.abs(spent.runner.cooling.get('openrouter/heygen/heygen-voice-1-turbo:free/nadine').until - tomorrow) < 2000, 'and HeyGen rests until it resets');
  await spent.speech.synthesize('อีกครั้ง');
  assert.equal(spent.sent.length, 1);
  for (const answer of [
    (res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"error":"x"}'); },
    (res) => pcm(res, Buffer.alloc(0)),
    (res) => { res.writeHead(200, { 'Content-Type': 'audio/pcm' }); res.end('1234'); },
    (res) => res.destroy(),
    (res) => { res.writeHead(402); res.end('{}'); },
  ]) {
    const bad = await label(answer);
    assert.equal(bad.label, 'spare/s');
    assert.ok(bad.logged.length && !bad.logged.join().includes('sk-or-test-key'));
  }
});

test('where requests are counted, a normal answer costs one, and a long one starts before it is complete', async (t) => {
  const { speech, sent } = await heygen(t, (res) => pcm(res));
  const say = async (text) => {
    sent.length = 0;
    const speaker = new Speaker({ speech, onAudio() {}, onError: assert.fail });
    for (const word of text.split(/(?<= )/)) speaker.push(word);
    const early = speaker.count;
    await speaker.finish();
    return { early, inputs: sent.map((s) => s.input) };
  };
  const answer = 'สวัสดีค่ะ ข้าวหอมพร้อมช่วยแล้วนะคะ วันนี้อยากให้ช่วยทำอะไรดีคะ?\nตอนนี้ Ollama is running normally แล้วค่ะ';
  assert.deepEqual(await say(answer), { early: 0, inputs: [answer.replace('\n', ' ')] });
  const long = await say('วันนี้มีข่าวสำคัญหลายเรื่องค่ะ '.repeat(30));
  assert.ok(long.early > 0 && long.inputs.length <= 4, `${long.inputs.length} requests`);
});
