import { ShortcutMatcher } from './shortcuts.js';

// libuiohook codes that uiohook-napi does not name.
const EXTRA_KEYS = { MediaPlayPause: 0xe022, MediaStop: 0xe024, MediaPrevious: 0xe010, MediaNext: 0xe019, VolumeMute: 0xe020, VolumeDown: 0xe02e, VolumeUp: 0xe030, Pause: 0x0e45 };

/**
 * Two independent engines: a WH_KEYBOARD_LL hook (double-tap, hold, media keys) that only listens and never
 * swallows keys, and RegisterHotKey combos that keep working if the hook is blocked.
 * Key names are compared in memory only; they are never logged.
 */
export class HookDaemon {
  constructor({ getBindings, globalShortcut, onAction, onTest, log }) {
    Object.assign(this, { getBindings, globalShortcut, onAction, onTest, log, testing: false, capture: null });
    this.status = { hook: 'off', error: null, hotkeys: [] };
  }

  async start() {
    this.stop();
    const bindings = this.getBindings();
    const fire = (binding, phase, gap) => {
      if (this.testing) this.onTest({ kind: 'action', action: binding.action, trigger: binding.trigger.type, phase, gap });
      else this.onAction(binding, phase);
    };
    this.matcher = new ShortcutMatcher({ bindings, onAction: fire });
    this.status.hotkeys = bindings.filter((b) => b.enabled !== false && b.trigger.type === 'hotkey').map((b) => {
      const { accelerator } = b.trigger;
      let ok = false;
      try { ok = this.globalShortcut.register(accelerator, () => fire(b, 'tap')); } catch { /* unparseable accelerator */ }
      if (!ok) this.log?.warn('hotkey.unavailable', { accelerator });
      return { accelerator, ok };
    });
    if (process.platform !== 'win32') { this.status.hook = 'unsupported'; return; }
    try {
      const { uIOhook, UiohookKey } = await import('uiohook-napi');
      this.names ??= new Map([...Object.entries(UiohookKey), ...Object.entries(EXTRA_KEYS)].map(([name, code]) => [code, name]));
      this.uio = uIOhook;
      uIOhook.on('keydown', this.#onDown).on('keyup', this.#onUp);
      uIOhook.start();
      Object.assign(this.status, { hook: 'on', error: null });
    } catch (err) {
      Object.assign(this.status, { hook: 'error', error: err.message });
      this.log?.error('hook.failed', { error: err.message });
    }
  }

  stop() {
    this.matcher?.dispose();
    for (const { accelerator, ok } of this.status.hotkeys) if (ok) this.globalShortcut.unregister(accelerator);
    if (this.uio) {
      this.uio.off('keydown', this.#onDown).off('keyup', this.#onUp);
      try { this.uio.stop(); } catch { /* already gone */ }
      this.uio = null;
    }
    this.status = { hook: 'off', error: null, hotkeys: [] };
  }

  /** Resolves with the next key pressed, for the rebind button. */
  captureKey(timeoutMs = 8000) {
    this.capture?.(null);
    return new Promise((resolve) => {
      const finish = (key) => { clearTimeout(timer); this.capture = null; resolve(key); };
      const timer = setTimeout(() => finish(null), timeoutMs);
      this.capture = finish;
    });
  }

  #onDown = (e) => this.#key('down', e);
  #onUp = (e) => this.#key('up', e);

  #key(type, e) {
    const key = this.names.get(e.keycode) ?? `Key${e.keycode}`;
    if (this.capture) { if (type === 'down') this.capture(key); return; }
    if (this.testing) this.onTest({ kind: 'key', type, key });
    this.matcher.key(type, key, e.time);
  }
}
