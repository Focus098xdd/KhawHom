// Energy-based voice detector. The noise floor is the quietest frame of the last ~4 s: speech dips to it
// between syllables, a fan raises it. Feed one level (dBFS) per frame.
// shortcut: energy only, so loud non-speech noise can trigger it. Upgrade to Silero VAD if hands-free misfires.
export class Vad {
  constructor({ marginDb = 12, minDb = -50, speechMs = 120, silenceMs = 900 } = {}) {
    Object.assign(this, { marginDb, minDb, speechMs, silenceMs });
    this.minima = [-60];
    this.bucketMs = 0;
    this.reset();
  }

  reset() {
    this.speaking = false;
    this.voiced = 0;
    this.silent = 0;
  }

  threshold(boostDb = 0) {
    return Math.max(Math.min(...this.minima) + this.marginDb, this.minDb) + boostDb;
  }

  /** @returns {'start'|'end'|null} boostDb raises the bar while our own TTS is playing. */
  push(db, dtMs, boostDb = 0) {
    db = Math.max(db, -90);
    const loud = db > this.threshold(boostDb);
    this.minima[0] = Math.min(this.minima[0], db);
    this.bucketMs += dtMs;
    if (this.bucketMs >= 500) { this.minima = [db, ...this.minima.slice(0, 7)]; this.bucketMs = 0; }

    if (loud) { this.voiced += dtMs; this.silent = 0; }
    else { this.silent += dtMs; if (!this.speaking) this.voiced = Math.max(0, this.voiced - dtMs); }

    if (!this.speaking && this.voiced >= this.speechMs) { this.speaking = true; return 'start'; }
    if (this.speaking && this.silent >= this.silenceMs) { this.reset(); return 'end'; }
    return null;
  }
}

export function rmsDb(samples) {
  let sum = 0;
  for (const s of samples) sum += s * s;
  return 20 * Math.log10(Math.sqrt(sum / samples.length) || 1e-5);
}

export function encodeWav(chunks, sampleRate) {
  const length = chunks.reduce((n, c) => n + c.length, 0);
  const view = new DataView(new ArrayBuffer(44 + length * 2));
  const text = (at, s) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF'); view.setUint32(4, 36 + length * 2, true); text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, length * 2, true);
  let at = 44;
  for (const chunk of chunks) for (const s of chunk) {
    view.setInt16(at, Math.max(-1, Math.min(1, s)) * 0x7fff, true);
    at += 2;
  }
  return new Uint8Array(view.buffer);
}
