import assert from 'node:assert/strict';
import test from 'node:test';
import { ChainRunner } from '../src/chain.js';
import { toResource, wavToDiscordPcm } from '../src/discord.js';
import { Speech, chooseVoice, listVoices, speakable, takeSpeakable } from '../src/speech.js';
import { encodeWav, rmsDb } from '../../ui/vad.js';
import { fastRetry, serve } from './helpers.js';

test('WAV round trip: 16 kHz mono becomes 48 kHz stereo for Discord', () => {
  const samples = Float32Array.from({ length: 1600 }, (_, i) => Math.sin(i / 5) / 2);
  const wav = Buffer.from(encodeWav([samples], 16_000));
  assert.ok(Math.abs(rmsDb(samples) + 9) < 0.5);
  const pcm = wavToDiscordPcm(wav);
  assert.equal(pcm.length, 4800 * 4);
  assert.equal(pcm.readInt16LE(300), pcm.readInt16LE(302));
  assert.equal(pcm.readInt16LE(30 * 4), wav.readInt16LE(44 + 10 * 2));
  assert.throws(() => wavToDiscordPcm(Buffer.from('ID3 not a wav')), /WAV/);
});

test('WAV becomes Opus packets without ffmpeg', async () => {
  const wav = Buffer.from(encodeWav([new Float32Array(16_000).fill(0.1)], 16_000));
  const { playStream } = await toResource({ audio: wav, format: 'wav' });
  let packets = 0;
  for await (const packet of playStream) { assert.ok(packet.length > 0); packets++; }
  assert.ok(packets >= 49, `${packets} packets of 20 ms for one second`);
});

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
