import net from 'node:net';

const PIPES = Array.from({ length: 10 }, (_, i) => `\\\\?\\pipe\\discord-ipc-${i}`);
const REPLY_MS = 10_000;
const CONSENT_MS = 120_000; // the user has to read Discord's question first
const [HELLO, FRAME, CLOSE, PING, PONG] = [0, 1, 2, 3, 4];

/** Discord's local connection: a length-prefixed JSON message each way. */
class Rpc {
  constructor(socket, { onEvent, onClose }) {
    Object.assign(this, { socket, onEvent, pending: new Map(), next: 0, buffer: Buffer.alloc(0) });
    socket.on('data', (data) => this.#read(data));
    socket.on('error', () => {}); // "close" follows
    socket.on('close', () => { for (const { reject } of this.pending.values()) reject(new Error(this.reason ?? 'แอป Discord ปิดการเชื่อมต่อ')); onClose(); });
  }

  #write(op, body) {
    const json = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const head = Buffer.alloc(8);
    head.writeInt32LE(op, 0);
    head.writeInt32LE(json.length, 4);
    this.socket.write(Buffer.concat([head, json]));
  }

  #read(data) {
    this.buffer = Buffer.concat([this.buffer, data]);
    while (this.buffer.length >= 8) {
      const end = 8 + this.buffer.readInt32LE(4);
      if (this.buffer.length < end) return;
      const op = this.buffer.readInt32LE(0);
      const text = this.buffer.toString('utf8', 8, end);
      this.buffer = this.buffer.subarray(end);
      if (op === PING) { this.#write(PONG, text); continue; }
      const m = JSON.parse(text);
      if (op === CLOSE) { this.reason = `Discord: ${m.message}`; this.socket.destroy(); return; }
      const reply = this.pending.get(m.evt === 'READY' ? 'ready' : m.nonce);
      if (!reply) { this.onEvent(m); continue; }
      if (m.evt === 'ERROR') reply.reject(new Error(`Discord: ${m.data.message}`)); else reply.resolve(m.data);
    }
  }

  #wait(key, ms = REPLY_MS) {
    return new Promise((resolve, reject) => {
      const done = (settle) => (value) => { clearTimeout(timer); this.pending.delete(key); settle(value); };
      const timer = setTimeout(() => this.pending.get(key).reject(new Error('Discord ไม่ตอบ')), ms);
      this.pending.set(key, { resolve: done(resolve), reject: done(reject) });
    });
  }

  hello(clientId) { const ready = this.#wait('ready'); this.#write(HELLO, { v: 1, client_id: clientId }); return ready; }

  send(cmd, args = {}, { evt, ms } = {}) {
    const nonce = String(++this.next);
    const reply = this.#wait(nonce, ms);
    this.#write(FRAME, { cmd, args, evt, nonce });
    return reply;
  }
}

/** Notices when the user of this PC's Discord app enters a voice channel, in any server or call. Never enters one itself. */
export class DiscordVoice {
  /** @param login (code?) => { clientId, token }, answered by the server that keeps the sign-in */
  constructor({ login, onJoin, onStatus, log, pipes = PIPES, retryMs = 15_000 }) {
    Object.assign(this, { login, onJoin, onStatus, log, pipes, retryMs, state: { status: 'off', error: null }, channel: null });
  }

  #set(status, error = null) {
    if (this.state.status === status && this.state.error === error) return;
    this.state = { status, error };
    this.log?.info('discord.voice', this.state);
    this.onStatus?.();
  }

  /** Starts watching with the saved sign-in, unless it already is. */
  wake() { if (this.state.status === 'off') this.#connect().catch(() => {}); }

  /** Has Discord ask the user for permission, then starts watching. */
  link() { return this.#connect(true); }

  stop() {
    this.attempt = null;
    clearTimeout(this.timer);
    this.socket?.destroy();
    this.socket = null;
    this.channel = null;
    this.#set('off');
  }

  async #open() {
    for (const pipe of this.pipes) {
      const socket = net.connect(pipe);
      if (await new Promise((resolve) => { socket.once('connect', () => resolve(true)); socket.once('error', () => resolve(false)); })) return socket;
    }
    return null;
  }

  async #connect(ask = false) {
    clearTimeout(this.timer);
    this.socket?.destroy();
    this.socket = null;
    this.channel = null;
    const attempt = (this.attempt = {});
    const current = () => this.attempt === attempt;
    const again = (status, error) => {
      if (!current()) return;
      this.attempt = null;
      this.#set(status, error);
      this.timer = setTimeout(() => this.#connect().catch(() => {}), this.retryMs);
    };
    const socket = await this.#open();
    if (!current()) { socket?.destroy(); return; }
    if (!socket) { again('waiting'); if (ask) throw new Error('เปิดแอป Discord บนคอมนี้ก่อน'); return; }
    this.socket = socket;
    try {
      const rpc = new Rpc(socket, {
        onEvent: (m) => { if (m.evt === 'VOICE_CHANNEL_SELECT' && current()) this.#moved(m.data.channel_id); },
        onClose: () => { if (this.state.status === 'on') again('waiting'); },
      });
      let { clientId, token } = await this.login();
      if (!current()) return;
      if (!ask && !token) { this.stop(); return; }
      if (!clientId) throw new Error('ใส่ Client ID ก่อน');
      await rpc.hello(clientId);
      if (ask) {
        const { code } = await rpc.send('AUTHORIZE', { client_id: clientId, scopes: ['rpc', 'rpc.voice.read'] }, { ms: CONSENT_MS });
        ({ token } = await this.login(code));
      }
      await rpc.send('AUTHENTICATE', { access_token: token });
      await rpc.send('SUBSCRIBE', {}, { evt: 'VOICE_CHANNEL_SELECT' });
      const now = await rpc.send('GET_SELECTED_VOICE_CHANNEL');
      if (!current()) return;
      this.#set('on');
      this.#moved(now?.id); // already in one: Discord may have been faster than us
    } catch (err) {
      again('error', err.message);
      socket.destroy();
      if (ask) throw err;
    }
  }

  // Moving between channels is not a new visit.
  #moved(channel = null) {
    const joined = channel && !this.channel;
    this.channel = channel;
    if (joined) Promise.resolve(this.onJoin()).catch((err) => this.log?.warn('discord.join', { error: err.message }));
  }
}
