// Pure key-event matcher for low-level hook bindings. Feed it key events, it calls onAction.

export class ShortcutMatcher {
  constructor({ bindings, onAction, setTimer = setTimeout, clearTimer = clearTimeout }) {
    Object.assign(this, { onAction, setTimer, clearTimer });
    this.states = bindings
      .filter((b) => b.enabled !== false && b.trigger.type !== 'hotkey')
      .map((binding) => ({ binding, down: false, lastTap: -Infinity, timer: null, held: false }));
  }

  key(type, key, time) {
    for (const s of this.states) {
      const { trigger } = s.binding;
      if (key !== trigger.key) {
        // Another key in between means this was typing or a combo (e.g. right-Ctrl+C), not our gesture.
        if (type === 'down') { s.lastTap = -Infinity; if (!s.held) this.#cancelHold(s); }
        continue;
      }
      if (type === 'up') { s.down = false; this.#release(s); continue; }
      if (s.down) continue; // OS auto-repeat while the key is held
      s.down = true;
      if (trigger.type === 'double-tap') this.#tap(s, time);
      else this.#press(s);
    }
  }

  #tap(s, time) {
    const { windowMs = 450, bounceMs = 40 } = s.binding.trigger;
    const gap = time - s.lastTap;
    if (gap < bounceMs) return; // contact bounce, keep waiting for a real second tap
    if (gap <= windowMs) {
      s.lastTap = -Infinity; // a third tap starts a new pair instead of firing again
      this.onAction(s.binding, 'tap', gap);
    } else {
      s.lastTap = time;
    }
  }

  #press(s) {
    this.#cancelHold(s);
    s.timer = this.setTimer(() => { s.timer = null; s.held = true; this.onAction(s.binding, 'start'); }, s.binding.trigger.holdMs ?? 250);
  }

  #release(s) {
    this.#cancelHold(s);
    if (s.held) { s.held = false; this.onAction(s.binding, 'end'); }
  }

  #cancelHold(s) {
    if (s.timer) { this.clearTimer(s.timer); s.timer = null; }
  }

  // Ends any hold in progress so a rebind or hook restart cannot leave the mic open.
  dispose() {
    for (const s of this.states) this.#release(s);
  }
}
