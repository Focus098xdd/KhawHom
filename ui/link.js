// The connection to the server. Used by the Windows app's main process and by the Android app's page.
const PORT = 8787;
const WAIT_MS = 8000;
const DEAD_MS = 50_000; // the server says something every 20 seconds

/** "my-pc", "100.64.0.5:9000" or "https://my-pc.tail1234.ts.net" as a socket address. */
export function address(text) {
  const [, scheme = 'http', rest] = /^(?:(https?|wss?):\/\/)?(.+)$/i.exec(text.trim()) ?? [];
  const secure = /^(https|wss)$/i.test(scheme);
  let url;
  try { url = new URL(`${secure ? 'https' : 'http'}://${rest}`); } catch { /* reported below */ }
  if (!rest || !url?.hostname || /[\s@]/.test(rest)) throw new Error('ที่อยู่เซิร์ฟเวอร์ไม่ถูกต้อง');
  // A plain address without a port means ours. "https://" is Tailscale Serve or a proxy, on the usual port.
  const port = url.port || (secure || /:80(\/|$)/.test(rest) ? '' : PORT);
  return `${secure ? 'wss' : 'ws'}://${url.hostname}${port ? `:${port}` : ''}/ws`;
}

/** Where a page the assistant built opens in a browser. */
export const pageUrl = (server, id) => address(server).replace(/^ws/, 'http').replace(/ws$/, `p/${id}`);

/** Trades a pairing code for this device's own token. */
export function pair({ url, code, name, platform }) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(address(url));
    const finish = (settle, value) => { clearTimeout(timer); settle(value); socket.close(); };
    const fail = (text) => finish(reject, new Error(text));
    const timer = setTimeout(() => fail('เซิร์ฟเวอร์ไม่ตอบ เช็กที่อยู่ และว่าเครื่องนี้ต่อ Tailscale หรือ Wi-Fi เดียวกันอยู่'), WAIT_MS);
    socket.onopen = () => socket.send(JSON.stringify({ hello: { code, name, platform } }));
    socket.onerror = () => fail('ต่อเซิร์ฟเวอร์ไม่ได้ เช็กที่อยู่ และว่าเครื่องนี้ต่อ Tailscale หรือ Wi-Fi เดียวกันอยู่');
    socket.onmessage = ({ data }) => { const { welcome, refused } = JSON.parse(data); if (welcome) finish(resolve, welcome.token); else fail(refused); };
  });
}

/**
 * Stays connected and reconnects by itself. status: off | connecting | on | refused.
 * callbacks: onEvent(event), onStatus(status, error), answer(name, arg) for what the server asks of this device
 */
export class Link {
  constructor({ url, token, ...callbacks }) {
    Object.assign(this, { url: address(url), token, answer: () => { throw new Error('ทำไม่ได้บนเครื่องนี้'); }, ...callbacks, status: 'off', error: null, pending: new Map(), waiting: new Set(), next: 0, tries: 0 });
  }

  #set(status, error = null) {
    this.status = status;
    this.error = error;
    if (status !== 'connecting') { for (const check of this.waiting) check(); }
    this.onStatus?.(status, error);
  }

  open() {
    if (this.socket) return;
    clearTimeout(this.retry);
    this.#set('connecting', this.error);
    const socket = (this.socket = new WebSocket(this.url));
    const listen = () => { clearTimeout(this.dead); this.dead = setTimeout(() => this.#lost(socket), DEAD_MS); };
    listen();
    socket.onopen = () => socket.send(JSON.stringify({ hello: { token: this.token } }));
    socket.onmessage = ({ data }) => { if (this.socket === socket) { listen(); void this.#message(socket, JSON.parse(data)); } };
    socket.onclose = ({ code }) => this.#lost(socket, code);
  }

  #lost(socket, code) {
    if (this.socket !== socket) return;
    this.#drop();
    if (this.status === 'refused') return;
    if (code === 4000) { this.#set('off'); return; } // this device connected again from another screen
    if (code === 4001) { this.#set('refused', 'อุปกรณ์นี้ถูกถอดออกแล้ว จับคู่ใหม่ก่อน'); return; }
    this.#set('connecting', 'ต่อเซิร์ฟเวอร์ไม่ได้ กำลังลองใหม่');
    this.retry = setTimeout(() => this.open(), Math.min(15_000, 500 * 2 ** this.tries++));
  }

  #drop() {
    const { socket } = this;
    this.socket = null;
    clearTimeout(this.dead);
    clearTimeout(this.retry);
    socket?.close();
    for (const { reject } of this.pending.values()) reject(new Error('หลุดจากเซิร์ฟเวอร์กลางคัน'));
    this.pending.clear();
  }

  close() { this.#drop(); this.#set('off'); }

  async #message(socket, m) {
    if (m.event) this.onEvent?.(m.event);
    else if (m.welcome) { this.tries = 0; this.#set('on'); }
    else if (m.refused) this.#set('refused', m.refused);
    else if (m.ask !== undefined) {
      const reply = { answer: m.ask };
      try { reply.value = await this.answer(m.name, m.arg); } catch (err) { reply.error = err.message; }
      if (socket.readyState === 1) socket.send(JSON.stringify(reply));
    } else if (this.pending.has(m.id)) {
      const { resolve, reject } = this.pending.get(m.id);
      this.pending.delete(m.id);
      if (m.error) reject(new Error(m.error)); else resolve(m.value);
    }
  }

  #ready() {
    return new Promise((resolve, reject) => {
      const check = () => {
        if (this.status === 'connecting' && !late) return;
        clearTimeout(timer);
        this.waiting.delete(check);
        if (this.status === 'on') resolve(); else reject(new Error(this.error ?? 'ยังไม่ได้ต่อเซิร์ฟเวอร์'));
      };
      let late = false;
      const timer = setTimeout(() => { late = true; check(); }, WAIT_MS);
      this.waiting.add(check);
      check();
    });
  }

  /** Runs a command on the server. Never sent twice: repeating "add 60 baht" would be worse than an error. */
  async call(name, arg) {
    if (this.status !== 'on') await this.#ready();
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, name, arg }));
    });
  }
}
