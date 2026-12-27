import { WebSocketServer } from 'ws';

const HELLO_MS = 10_000;
const TICK_MS = 20_000;
const ASK_MS = 10_000;
const MAX_BYTES = 16 * 1024 * 1024; // a minute of speech is about 2.6 MB

/**
 * One WebSocket per device, JSON both ways:
 *   device: { hello: { token } } or { hello: { code, name, platform } }, then { id, name, arg }; { answer, value | error }
 *   server: { welcome: { token? } } or { refused }, then { id, value | error }; { event }; { ask, name, arg }; { tick }
 */
export class Hub {
  constructor({ server, devices, handle, onOpen, onClose, log }) {
    Object.assign(this, { devices, handle, onOpen, onClose, log, clients: new Map(), asks: new Map(), nextAsk: 0 });
    this.wss = new WebSocketServer({ server, path: '/ws', maxPayload: MAX_BYTES });
    this.wss.on('connection', (socket) => this.#greet(socket));
    // Also tells each side that the other is still there: a phone that leaves Wi-Fi never says goodbye.
    this.timer = setInterval(() => {
      for (const { socket } of this.clients.values()) {
        if (!socket.alive) { socket.terminate(); continue; }
        socket.alive = false;
        socket.ping();
        socket.send('{"tick":1}');
      }
    }, TICK_MS);
  }

  #greet(socket) {
    socket.on('error', (err) => this.log?.warn('socket', { error: err.message }));
    const timer = setTimeout(() => socket.terminate(), HELLO_MS);
    socket.once('message', (data) => {
      clearTimeout(timer);
      let device;
      let token;
      try {
        const { hello } = data.length < 2000 ? JSON.parse(data) : {};
        if (hello?.code !== undefined) ({ token, device } = this.devices.redeem(hello.code, hello));
        else device = this.devices.find(hello?.token);
        if (!device) throw new Error('อุปกรณ์นี้ยังไม่ได้จับคู่ หรือถูกถอดออกแล้ว');
      } catch (err) {
        this.log?.warn('device.refused', { error: err.message });
        socket.send(JSON.stringify({ refused: err instanceof SyntaxError ? 'bad request' : err.message }));
        socket.close(4001);
        return;
      }
      this.#welcome(socket, device, token);
    });
  }

  #welcome(socket, { id, name, platform }, token) {
    this.clients.get(id)?.socket.close(4000); // the phone's overlay takes over from its app, and the other way round
    const client = { id, name, platform, socket, visible: platform === 'android' };
    this.clients.set(id, client);
    socket.alive = true;
    socket.on('pong', () => { socket.alive = true; });
    socket.on('message', (data) => void this.#message(client, data));
    socket.on('close', () => {
      for (const [key, ask] of this.asks) if (ask.client === client) { this.asks.delete(key); ask.reject(new Error(`${name} หลุดไป`)); }
      if (this.clients.get(id) === client) this.clients.delete(id);
      this.onClose?.(client);
    });
    socket.send(JSON.stringify({ welcome: { token } }));
    this.log?.info(token ? 'device.paired' : 'device.connected', { id, name });
    this.onOpen?.(client);
  }

  async #message(client, data) {
    let m;
    try { m = JSON.parse(data); } catch { return; }
    if (m.answer !== undefined) {
      const ask = this.asks.get(m.answer);
      if (ask?.client !== client) return;
      this.asks.delete(m.answer);
      if (m.error) ask.reject(new Error(String(m.error))); else ask.resolve(m.value);
      return;
    }
    const reply = { id: m.id };
    try { reply.value = await this.handle(client, m.name, m.arg); } catch (err) { reply.error = err.message || String(err); }
    if (client.socket.readyState === 1) client.socket.send(JSON.stringify(reply));
  }

  emit(id, event) {
    const socket = this.clients.get(id)?.socket;
    if (socket?.readyState === 1) socket.send(JSON.stringify({ event }));
  }

  broadcast(event) { for (const id of this.clients.keys()) this.emit(id, event); }

  /** Asks a device to do something only it can, such as reading its processor load. */
  ask(client, name, arg) {
    return new Promise((resolve, reject) => {
      const key = ++this.nextAsk;
      const timer = setTimeout(() => { this.asks.delete(key); reject(new Error(`${client.name} ไม่ตอบ`)); }, ASK_MS);
      const done = (settle) => (value) => { clearTimeout(timer); settle(value); };
      this.asks.set(key, { client, resolve: done(resolve), reject: done(reject) });
      client.socket.send(JSON.stringify({ ask: key, name, arg }));
    });
  }

  remove(id) { this.devices.remove(id); this.clients.get(id)?.socket.close(4001); }

  close() { clearInterval(this.timer); for (const socket of this.wss.clients) socket.terminate(); this.wss.close(); }
}
