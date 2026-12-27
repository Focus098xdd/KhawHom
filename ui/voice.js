import { Vad, encodeWav, rmsDb } from './vad.js';

const RATE = 16_000;
const FRAME_MS = 20;
const PREROLL_FRAMES = 15; // 300 ms, so the first syllable is not clipped
const MAX_FRAMES = 60_000 / FRAME_MS;
const NO_SPEECH_MS = 8_000;

/**
 * Microphone and playback. Modes: off, once (stops on silence), ptt (stops on release), handsfree (keeps listening).
 * callbacks: onUtterance(wav), onBargeIn(), onChange(), onNoSpeech(deadMicName | null), onError(err)
 */
export class Voice {
  constructor({ getSettings, ...callbacks }) {
    Object.assign(this, { getSettings, ...callbacks, mode: 'off', recording: null, level: 0, micDb: -90, pending: 0, source: null, generation: 0 });
    this.decode = Promise.resolve();
    this.queue = [];
  }

  get playing() { return this.pending > 0; }

  async start(mode) {
    const session = (this.session = {});
    this.#closeMic();
    this.mode = mode;
    this.onChange();
    const { inputDevice, vad } = this.getSettings();
    const constraints = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    try {
      const open = (extra) => navigator.mediaDevices.getUserMedia({ audio: { ...constraints, ...extra } });
      const stream = await (inputDevice
        ? open({ deviceId: { exact: inputDevice } }).catch((err) => { if (err.name !== 'OverconstrainedError' && err.name !== 'NotFoundError') throw err; return open({}); })
        : open({}));
      const context = new AudioContext({ sampleRate: RATE });
      const mic = { stream, context };
      // The user may have released the key or started another session while the system opened the device.
      const stale = () => this.session !== session;
      if (stale()) { closeMic(mic); return; }
      this.mic = mic;
      await context.audioWorklet.addModule('worklet.js');
      if (stale()) { closeMic(mic); return; }
      const node = new AudioWorkletNode(context, 'frames', { numberOfOutputs: 0 });
      node.port.onmessage = ({ data }) => { if (!stale()) this.#frame(data); };
      context.createMediaStreamSource(stream).connect(node);
      this.vad = new Vad(vad);
      this.preroll = [];
      this.waited = 0;
      this.heard = false;
      this.peakDb = -Infinity;
      this.recording = mode === 'ptt' ? [] : null;
    } catch (err) {
      if (this.session !== session) return;
      this.stop();
      this.onError(err);
    }
  }

  // Ends listening. For push-to-talk this is the "release" and sends what was said.
  stop({ send = false } = {}) {
    const frames = this.recording;
    const { heard } = this;
    // Exact digital silence means a muted or unrouted device (common with virtual mixers), not a quiet user.
    const deadMic = this.peakDb <= -99 ? this.mic?.stream.getAudioTracks()[0].label : null;
    this.session = null;
    this.mode = 'off';
    this.recording = null;
    this.level = 0;
    this.#closeMic();
    if (send) {
      if (frames && heard) this.onUtterance(encodeWav(frames, RATE));
      else this.onNoSpeech(deadMic);
    }
    this.onChange();
  }

  #closeMic() { if (this.mic) closeMic(this.mic); this.mic = null; }

  #frame(samples) {
    const { bargeIn, vad } = this.getSettings();
    this.micDb = rmsDb(samples);
    this.peakDb = Math.max(this.peakDb, this.micDb);
    if (this.playing && !bargeIn) return; // half duplex when barge-in is off
    if (!this.playing) this.level = Math.min(1, Math.max(0, (this.micDb + 60) / 50));
    const event = this.vad.push(this.micDb, FRAME_MS, this.playing ? vad.bargeInBoostDb : 0);
    if (event === 'start') this.heard = true;

    if (this.mode === 'ptt') {
      this.recording.push(samples);
      if (this.recording.length >= MAX_FRAMES) this.stop({ send: true });
      return;
    }
    if (event === 'start') {
      if (this.playing) { this.stopPlayback(); this.onBargeIn(); }
      this.recording = [...this.preroll];
      this.onChange();
    }
    if (this.recording) {
      this.recording.push(samples);
      if (event === 'end' || this.recording.length >= MAX_FRAMES) this.#finishUtterance();
      return;
    }
    this.preroll.push(samples);
    if (this.preroll.length > PREROLL_FRAMES) this.preroll.shift();
    this.waited += FRAME_MS;
    if (this.mode === 'once' && this.waited >= NO_SPEECH_MS) this.stop({ send: true });
  }

  #finishUtterance() {
    if (this.mode === 'once') { this.stop({ send: true }); return; }
    const frames = this.recording;
    this.recording = null;
    this.preroll = [];
    this.vad.reset();
    this.onUtterance(encodeWav(frames, RATE));
    this.onChange();
  }

  // --- playback -------------------------------------------------------------------------------------------------

  /** @param audio one sentence, as base64 */
  enqueue(audio) {
    const { generation } = this;
    this.pending++;
    this.onChange();
    this.decode = this.decode.then(async () => {
      if (generation !== this.generation) return;
      try {
        const context = await this.#output();
        const buffer = await context.decodeAudioData(Uint8Array.from(atob(audio), (c) => c.charCodeAt(0)).buffer);
        if (generation !== this.generation) return;
        this.queue.push(buffer);
        if (!this.source) this.#next();
      } catch (err) {
        if (generation !== this.generation) return;
        this.pending--;
        this.onError(err);
        this.onChange();
      }
    });
  }

  async #output() {
    const { outputDevice } = this.getSettings();
    if (!this.out) {
      const context = new AudioContext();
      const analyser = context.createAnalyser();
      analyser.fftSize = 512;
      analyser.connect(context.destination);
      this.out = { context, analyser, samples: new Float32Array(512) };
    }
    if (this.out.context.setSinkId && this.out.context.sinkId !== outputDevice) { // Android picks the speaker itself
      // An unplugged device falls back to the system default, and is tried again on the next sentence.
      await this.out.context.setSinkId(outputDevice).catch(() => this.out.context.setSinkId(''));
    }
    if (this.out.context.state === 'suspended') await this.out.context.resume();
    return this.out.context;
  }

  #next() {
    const buffer = this.queue.shift();
    if (!buffer) { this.source = null; return; }
    const source = this.out.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.out.analyser);
    source.onended = () => {
      if (this.source !== source) return;
      this.source = null;
      this.pending--;
      this.#next();
      if (!this.playing) { this.level = 0; void this.out.context.suspend(); }
      this.onChange();
    };
    this.source = source;
    source.start();
  }

  stopPlayback() {
    this.generation++;
    this.queue = [];
    this.pending = 0;
    const { source } = this;
    this.source = null;
    source?.stop();
    this.onChange();
  }

  currentLevel() {
    if (this.source) {
      this.out.analyser.getFloatTimeDomainData(this.out.samples);
      return Math.min(1, Math.max(0, (rmsDb(this.out.samples) + 50) / 40));
    }
    return this.level;
  }
}

function closeMic({ stream, context }) {
  for (const track of stream.getTracks()) track.stop();
  void context.close();
}
