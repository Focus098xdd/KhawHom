import assert from 'node:assert/strict';
import test from 'node:test';
import { ChainRunner } from '../src/chain.js';
import { Speech, chooseVoice, listVoices, speakable, takeSpeakable, withSpares } from '../src/speech.js';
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
