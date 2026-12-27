// Groups the 128-sample render quanta into 20 ms frames at 16 kHz.
registerProcessor('frames', class extends AudioWorkletProcessor {
  frame = new Float32Array(320);
  at = 0;
  process([[channel]]) {
    for (const sample of channel ?? []) {
      this.frame[this.at++] = sample;
      if (this.at === this.frame.length) { this.port.postMessage(this.frame.slice()); this.at = 0; }
    }
    return true;
  }
});
