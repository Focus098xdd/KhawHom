import { ProviderError, entryLabel } from './chain.js';
import { endpoint, timedFetch } from './llm.js';

const segmenter = new Intl.Segmenter('th', { granularity: 'word' });

/**
 * Cuts streamed text into speakable pieces. Thai has no full stop, so a space also ends a piece once it is long enough.
 * @param sentence the shortest piece a line break or full stop may end
 * @returns {[string[], string]} finished pieces and the remainder to keep buffering
 */
export function takeSpeakable(buffer, { final = false, min = 40, max = 220, sentence = 2 } = {}) {
  const pieces = [];
  let start = 0;
  for (let i = 0; i < buffer.length; i++) {
    const next = buffer[i + 1];
    const size = i + 1 - start;
    const sentenceEnd = buffer[i] === '\n' || (/[.!?…]/.test(buffer[i]) && next !== undefined && /\s/.test(next));
    if ((sentenceEnd && size >= sentence) || (/\s/.test(buffer[i]) && size >= min)) {
      pieces.push(buffer.slice(start, i + 1));
      start = i + 1;
    } else if (size >= max) {
      const words = [...segmenter.segment(buffer.slice(start, i + 1))];
      const cut = words.length > 1 ? start + words.at(-1).index : i + 1; // never split inside a word
      pieces.push(buffer.slice(start, cut));
      start = cut;
    }
  }
  let rest = buffer.slice(start);
  if (final) { pieces.push(rest); rest = ''; }
  return [pieces.map(speakable).filter(Boolean), rest];
}

export const speakable = (text) => text
  .replace(/```[\s\S]*?```/g, ' ')
  .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  .replace(/https?:\/\/\S+/g, ' ')
  .replace(/[*_`#>|~[\]]+/g, '') // HeyGen takes [words in brackets] as directions and skips them
  .replace(/^\s*[-•]\s+/gm, '')
  .replace(/\p{Extended_Pictographic}/gu, '')
  .replace(/\s+/g, ' ')
  .trim()
  .replace(/^[\p{P}\s]+$/u, '');

const xml = (t) => t.replace(/[<>&'"]/g, (c) => `&#${c.charCodeAt(0)};`);

// Free Edge voices for Thai. Voices from elsewhere in the chain are listed after these.
const EDGE_VOICES = {
  'th-TH-PremwadeeNeural': ['เปรมวดี', 'หญิง ไทย'],
  'th-TH-NiwatNeural': ['นิวัฒน์', 'ชาย ไทย'],
  'en-US-AvaMultilingualNeural': ['Ava', 'หญิง หลายภาษา'],
  'en-US-EmmaMultilingualNeural': ['Emma', 'หญิง หลายภาษา'],
  'en-US-BrianMultilingualNeural': ['Brian', 'ชาย หลายภาษา'],
  'en-AU-WilliamMultilingualNeural': ['William', 'ชาย หลายภาษา'],
};

const NADINE = { provider: 'openrouter', model: 'heygen/heygen-voice-1-turbo:free', voice: 'nadine', format: 'pcm' };

/** The voices to choose from. The first entry of the chain is the one in use. */
export function listVoices(chain) {
  const saved = (entry) => chain.find((e) => entryLabel(e) === entryLabel(entry)) ?? entry; // it may carry the user's own timeout or language
  const known = [
    { entry: saved(NADINE), name: 'Nadine', detail: 'หญิง หลายภาษา (HeyGen ผ่าน OpenRouter ปรับความเร็วไม่ได้)' },
    ...Object.entries(EDGE_VOICES).map(([voice, [name, detail]]) => ({ entry: saved({ provider: 'edge', voice }), name, detail })),
  ];
  const custom = chain.filter((e) => !known.some((v) => v.entry === e))
    .map((entry) => ({ entry, name: entry.voice ?? entry.model, detail: [entry.provider, entry.voice && entry.model].filter(Boolean).join(' ') }));
  return [...known, ...custom].map((v) => ({ ...v, id: entryLabel(v.entry), selected: entryLabel(v.entry) === entryLabel(chain[0]) }));
}

/** Puts a voice first and keeps the others as fallbacks. A new Edge voice replaces the last chosen one, so trying many does not grow the chain. */
export function chooseVoice(chain, entry) {
  const at = chain.findIndex((e) => entryLabel(e) === entryLabel(entry));
  if (at >= 0) return [chain[at], ...chain.toSpliced(at, 1)];
  return [entry, ...(entry.provider === 'edge' && chain[0].provider === 'edge' ? chain.slice(1) : chain)];
}

/** The chain plus every other free voice, same gender first, because Microsoft's voices go down one at a time. Only for someone who already uses Edge. */
export function withSpares(chain) {
  const edge = chain.find((e) => e.provider === 'edge');
  if (!edge) return chain;
  const gender = (voice) => EDGE_VOICES[voice]?.[1].split(' ')[0];
  const spares = Object.keys(EDGE_VOICES).filter((voice) => !chain.some((e) => e.voice === voice));
  return [...chain, ...spares.sort((a, b) => (gender(b) === gender(edge.voice)) - (gender(a) === gender(edge.voice))).map((voice) => ({ provider: 'edge', voice }))];
}

export class Speech {
  constructor({ getConfig, secrets, runner }) {
    Object.assign(this, { getConfig, secrets, runner, clips: new Map() });
  }

  /** OpenRouter's free plan counts requests (20 a minute, 50 a day), not characters. */
  get countsRequests() { return !!this.getConfig().chains.tts[0].model?.endsWith(':free'); }

  async transcribe(wav, { signal } = {}) {
    const config = this.getConfig();
    const { value, label } = await this.runner.run('stt', config.chains.stt, async (entry) => {
      const { baseUrl, headers } = endpoint(config, this.secrets, entry);
      const form = new FormData();
      form.set('file', new Blob([wav], { type: 'audio/wav' }), 'speech.wav');
      form.set('model', entry.model);
      form.set('language', config.voice.language);
      form.set('response_format', 'json');
      const { res, done, rethrow } = await timedFetch(`${baseUrl}/audio/transcriptions`, { method: 'POST', headers, body: form }, { timeoutMs: entry.timeoutMs ?? config.retry.timeoutMs, signal });
      try { return String((await res.json()).text ?? '').trim(); } catch (err) { return rethrow(err); } finally { done(); }
    }, { signal });
    return { text: value, label };
  }

  /** @returns {Promise<{audio: Buffer, format: 'webm'|'wav', label: string}>} */
  async synthesize(text, { signal, chain } = {}) {
    const config = this.getConfig();
    const { value, label } = await this.runner.run('tts', chain ?? withSpares(config.chains.tts), (entry) =>
      (entry.provider === 'edge' ? edgeTts(text, entry, config, signal) : this.#httpTts(text, entry, config, signal)), { signal });
    return { ...value, label };
  }

  async #httpTts(text, entry, config, signal) {
    const { baseUrl, headers } = endpoint(config, this.secrets, entry);
    const url = `${baseUrl}/audio/speech`;
    const body = JSON.stringify({ model: entry.model, input: text, voice: entry.voice, response_format: entry.format ?? 'wav', ...entry.params });
    const key = `${url} ${body}`;
    if (this.clips.has(key)) return this.clips.get(key);
    const { res, done, rethrow } = await timedFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body }, { timeoutMs: entry.timeoutMs ?? config.retry.timeoutMs, signal });
    try {
      const clip = playable(Buffer.from(await res.arrayBuffer()), res.headers.get('content-type') ?? '', entry.format ?? 'wav');
      this.clips.set(key, clip);
      if (this.clips.size > 8) this.clips.delete(this.clips.keys().next().value);
      return clip;
    } catch (err) { return rethrow(err); } finally { done(); }
  }
}

/** Raw PCM gets a WAV header, so the apps play it like any other clip. */
function playable(audio, type, format) {
  if (!audio.length || /json|text|html/.test(type)) throw new ProviderError(`ไม่ได้เสียงกลับมา (${type || 'ว่างเปล่า'})`, { cooldown: true });
  if (!type.startsWith('audio/pcm')) return { audio, format };
  const [rate, channels] = ['rate', 'channels'].map((name) => Number(new RegExp(`${name}=(\\d+)`).exec(type)?.[1]));
  if (!rate) throw new ProviderError(`ไม่รู้ sample rate ของเสียง (${type})`, { cooldown: true }); // a guess would play at the wrong pitch
  const frame = 2 * (channels || 1); // 16-bit
  const pcm = audio.subarray(0, audio.length - (audio.length % frame));
  const head = Buffer.alloc(44);
  head.write('RIFF'); head.writeUInt32LE(36 + pcm.length, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); head.writeUInt16LE(channels || 1, 22); head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * frame, 28);
  head.writeUInt16LE(frame, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(pcm.length, 40);
  return { audio: Buffer.concat([head, pcm]), format: 'wav' };
}

// Unofficial Microsoft Edge "Read Aloud" endpoint: free and keyless, but it can break without notice.
async function edgeTts(text, entry, config, signal) {
  const { MsEdgeTTS, OUTPUT_FORMAT } = await import('msedge-tts');
  const tts = new MsEdgeTTS({ connectionTimeoutMs: 5000, synthesisTimeoutMs: 8000 });
  const stop = () => tts.close();
  signal?.addEventListener('abort', stop, { once: true });
  try {
    await tts.setMetadata(entry.voice, OUTPUT_FORMAT.WEBM_24KHZ_16BIT_MONO_OPUS);
    const { audioStream } = tts.toStream(xml(text), { rate: config.voice.rate });
    const parts = [];
    for await (const part of audioStream) parts.push(part);
    if (!parts.length) throw new Error('ไม่มีเสียงกลับมา');
    return { audio: Buffer.concat(parts), format: 'webm' };
  } catch (err) {
    // No same-voice retry: a dead voice takes ~3 s to fail, and the next voice answers in under one.
    throw new ProviderError(`edge: ${err?.message ?? err}`, { cooldown: true });
  } finally {
    signal?.removeEventListener('abort', stop);
    tts.close();
  }
}

/** Speaks a text stream in order while synthesising up to two pieces at once. */
export class Speaker {
  constructor({ speech, signal, onAudio, onError }) {
    Object.assign(this, { speech, signal, onAudio, onError, buffer: '', spokeAny: false });
    this.lanes = [Promise.resolve(), Promise.resolve()];
    this.count = 0;
    this.output = Promise.resolve();
  }

  // Where requests are counted, a normal answer is one request once it is complete, and a long one starts after about 300 letters.
  #cuts() { return this.speech.countsRequests ? { min: 300, max: 600, sentence: 300 } : { min: this.spokeAny ? 40 : 18 }; }

  push(delta) { this.#emit(takeSpeakable(this.buffer + delta, this.#cuts())); }

  // Resolves when every piece has been handed to onAudio.
  finish() {
    this.#emit(takeSpeakable(this.buffer, { ...this.#cuts(), final: true }));
    return this.output;
  }

  #emit([pieces, rest]) {
    this.buffer = rest;
    for (const text of pieces) {
      this.spokeAny = true;
      const lane = this.count++ % this.lanes.length;
      const job = this.lanes[lane].then(() => this.speech.synthesize(text, { signal: this.signal })).catch((error) => ({ error }));
      this.lanes[lane] = job;
      this.output = this.output.then(() => job).then((r) => {
        if (this.signal?.aborted) return;
        if (r.error) this.onError?.(r.error); else this.onAudio(r, text);
      });
    }
  }
}
