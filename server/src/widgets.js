import { WIDGET_FIELDS, validateConfig } from './config.js';
import { SYSTEM } from './system.js';

const { header: _, ...fields } = WIDGET_FIELDS; // a header usually holds a key, so only the user sets it
const DEFAULT_SECONDS = 60;
const HISTORY = 60;
const MAX_BYTES = 1_000_000;
const MAX_ROWS = 8;
const PROBE_MS = 8000;
const EMIT_MS = 500; // an MQTT topic can send hundreds of messages a second
const SAMPLE_CHARS = 1500;

const own = (o, k) => (o !== null && typeof o === 'object' && Object.hasOwn(o, k) ? o[k] : undefined);
/** "main.temp", "items.0.price" and "items[0].price" all work. An empty path is the whole message. */
export const pick = (data, path = '') => path.replace(/^\$/, '').replace(/\[(\w+)\]/g, '.$1').split('.').filter(Boolean).reduce(own, data);

const scalar = (v) => {
  if (typeof v !== 'string') return v;
  const text = v.trim();
  return /^-?(0|[1-9]\d*)(\.\d+)?$/.test(text) ? Number(text) : text.slice(0, 200);
};
const isScalar = (v) => ['string', 'number', 'boolean'].includes(typeof v);

// "memory.freeGB" and "freeGB" mean the same for a reading from the PC.
const local = (w, path = '') => (w.system && (path === w.system || path.startsWith(`${w.system}.`)) ? path.slice(w.system.length + 1) : path);
const shownPath = (w) => local(w, w.path) || (w.view !== 'list' && SYSTEM[w.system]?.main) || '';

/** What a widget shows: one number or text, or for a list up to eight { label, value } rows. Throws when the data does not fit. */
export function read(widget, data) {
  const found = pick(data, shownPath(widget));
  if (found === undefined || found === null) throw new Error(`ไม่มีข้อมูลที่ "${widget.path ?? ''}"`);
  if (widget.view === 'list') {
    if (isScalar(found)) return [{ label: '', value: scalar(found) }];
    return Object.entries(found).slice(0, MAX_ROWS).map(([key, item]) => {
      if (isScalar(item)) return { label: Array.isArray(found) ? '' : key, value: scalar(item) };
      const [label, value] = [...(Array.isArray(found) ? [] : [key]), ...Object.values(item ?? {}).filter(isScalar).map(scalar)];
      return value === undefined ? { label: '', value: label ?? '-' } : { label: String(label), value };
    });
  }
  if (!isScalar(found) && widget.html) return null; // its own HTML picks the fields
  if (!isScalar(found)) throw new Error('ตรงนี้เป็นข้อมูลหลายค่า เลือก path ให้ลึกกว่านี้ หรือใช้แบบรายการ');
  const value = scalar(found);
  if (widget.view !== 'value' && typeof value !== 'number') throw new Error(`"${String(value).slice(0, 40)}" ไม่ใช่ตัวเลข ใช้แบบตัวเลข/ข้อความแทน`);
  return value;
}

// The user's own HTML names what it needs: {{value}}, or any path into the data.
const BUILT_IN = ['value', 'unit', 'title', 'time'];
export function fieldsFor(widget, data) {
  const names = [...new Set([...(widget.html ?? '').matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)].map((m) => m[1]))].filter((n) => !BUILT_IN.includes(n));
  return Object.fromEntries(names.map((name) => {
    const found = pick(data, local(widget, name));
    if (!isScalar(found)) throw new Error(`ไม่มีข้อมูลที่ {{${name}}}`);
    return [name, scalar(found)];
  }));
}

const parse = (text) => { try { return JSON.parse(text); } catch { return text; } };
export const topicMatches = (filter, topic) => {
  const want = filter.split('/');
  const got = topic.split('/');
  const rest = want.at(-1) === '#';
  return (rest ? got.length >= want.length - 1 : got.length === want.length) && want.every((w, i) => (rest && i === want.length - 1) || w === '+' || w === got[i]);
};
const origin = (url) => { try { return new URL(url).origin; } catch { return null; } };
const sourceOf = ({ device, url, topic, system, header, path, view, html }) => JSON.stringify([device, url, topic, system, header, path, view, html]);
const seconds = (w) => w.every ?? SYSTEM[w.system]?.every ?? DEFAULT_SECONDS;
const describe = (w) => [w.title, w.topic ? `MQTT ${w.topic}` : `${w.system ? `คอม: ${w.system}` : w.url} ทุก ${seconds(w)} วินาที`, `แสดง ${shownPath(w) || 'ทั้งหมด'} แบบ ${w.view}${w.unit ? ` (${w.unit})` : ''}`, w.html, w.css].filter(Boolean).join('\n');

/** Live data for the widgets. Each belongs to one device, `asking()` says which one is calling, and only the MQTT broker is shared. Values live in memory only. */
export class Widgets {
  constructor({ configs, secrets, registry, log, onData, onChange, asking = () => undefined, readSystem = (name) => SYSTEM[name].read(), isWatched = () => true }) {
    Object.assign(this, { asking, readSystem, isWatched, configs, secrets, registry, log, onData, onChange, items: [], broker: { status: 'off', error: null } });
  }

  config() { return this.configs.get('widgets'); }

  /** The config as one device sees it. */
  configFor(device = this.asking()) {
    return { ...this.config(), widgets: this.config().widgets.filter((w) => w.device === device).map(({ device: _, ...w }) => w) };
  }

  /** The whole config after a device saves what configFor() gave it: the other devices keep theirs. */
  merged(value, device = this.asking()) {
    if (!Array.isArray(value?.widgets)) return value; // refused when it is saved
    return { ...value, widgets: [...this.config().widgets.filter((w) => w.device !== device), ...value.widgets.map((w) => ({ ...w, device }))] };
  }

  /** Widgets that belong to nobody, from 0.4.1 or written by hand, go to the first device that connects. */
  adopt(device) {
    if (this.config().widgets.every((w) => w.device)) return;
    try { this.#store((list) => list.map((w) => ({ device, ...w }))); } catch (err) { this.log?.warn('widget.adopt', { error: err.message }); }
  }

  /** The device is no longer paired. */
  forget(device) {
    if (this.config().widgets.some((w) => w.device === device)) this.#store((list) => list.filter((w) => w.device !== device));
  }

  snapshot(device = this.asking()) {
    return this.items.filter((i) => i.widget.device === device).map(({ widget, widget: { title, view, unit, topic, system, html, css }, value, fields, history, at, error }) => ({
      title, view, unit, ...(widget.min < widget.max ? { min: widget.min, max: widget.max } : /percent$/i.test(shownPath(widget)) ? { min: 0, max: 100 } : {}), system, html, css, value, fields, history, at, error: (topic && this.broker.error) || error,
    }));
  }

  #changed() {
    this.emitTimer ??= setTimeout(() => { this.emitTimer = null; this.onData?.(); }, EMIT_MS);
  }

  close() {
    this.stop?.abort();
    for (const { timer } of this.items) clearTimeout(timer);
    this.client?.end(true);
    this.client = null;
    clearTimeout(this.emitTimer);
    this.emitTimer = null;
  }

  /** Starts over from the config. A widget whose data source did not change keeps its value and history. */
  async reload() {
    this.close();
    const { signal } = (this.stop = new AbortController());
    const old = new Map(this.items.map((i) => [sourceOf(i.widget), i]));
    this.items = this.config().widgets.map((widget) => ({ value: null, fields: {}, history: [], at: null, error: null, ...old.get(sourceOf(widget)), widget }));
    this.#register();
    this.onChange?.();
    this.#changed();
    for (const item of this.items) if (!item.widget.topic) void this.#poll(item, signal);
    await this.#listen(signal);
  }

  #take(item, data) {
    try {
      const fields = fieldsFor(item.widget, data);
      item.value = read(item.widget, data);
      item.fields = fields;
      item.at = Date.now();
      item.error = null;
      if (typeof item.value === 'number') item.history = [...item.history, item.value].slice(-HISTORY);
    } catch (err) { item.error = err.message; }
    this.#changed();
  }

  async #poll(item, signal) {
    try {
      // Reading the PC while nobody looks would only slow it down.
      const data = item.widget.system && !this.isWatched(item.widget.device) ? undefined : await this.#fetch(item.widget, signal);
      if (!signal.aborted && data !== undefined) this.#take(item, data);
    } catch (err) {
      if (signal.aborted) return;
      if (item.error !== err.message) this.log?.warn('widget.fetch', { title: item.widget.title, error: err.message });
      item.error = err.message;
      this.#changed();
    }
    if (signal.aborted) return;
    item.timer = setTimeout(() => void this.#poll(item, signal), seconds(item.widget) * 1000);
  }

  async #fetch({ url, header, system, device }, signal) {
    if (system) return this.readSystem(system, device);
    const target = this.secrets.expand(url);
    const [, name, value] = header ? /^([\w-]+):\s*(.+)$/.exec(this.secrets.expand(header)) : [];
    try {
      const res = await fetch(target, {
        headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0 (KhawHom assistant)', ...(name && { [name]: value }) },
        redirect: header ? 'error' : 'follow', // a redirect must not carry the key to another site
        signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)].filter(Boolean)),
      });
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { safe: true });
      const chunks = [];
      let size = 0;
      for await (const chunk of res.body ?? []) {
        size += chunk.length;
        if (size > MAX_BYTES) throw Object.assign(new Error('ข้อมูลใหญ่เกิน 1 MB'), { safe: true });
        chunks.push(chunk);
      }
      return parse(Buffer.concat(chunks).toString('utf8'));
    } catch (err) {
      // Other messages can quote the address or header, which may hold a key.
      throw new Error(err.safe ? err.message : err.name === 'TimeoutError' ? 'หมดเวลารอ' : `ดึงข้อมูลไม่ได้ (${err.cause?.code ?? err.name})`);
    }
  }

  async #connect(options) {
    const { url, username } = this.config().mqtt;
    if (!url) throw new Error('ยังไม่ได้ตั้ง MQTT broker ในหน้าวิดเจ็ต');
    const { default: mqtt } = await import('mqtt'); // loaded only when used
    return mqtt.connect(url, { connectTimeout: 10_000, ...(username && { username, password: this.secrets.get('MQTT_PASSWORD') }), ...options });
  }

  async #listen(signal) {
    const items = this.items.filter((i) => i.widget.topic);
    const set = (status, error = null) => { this.broker = { status, error }; this.#changed(); };
    if (!items.length) { this.broker = { status: 'off', error: null }; return; }
    try {
      set('connecting');
      const client = await this.#connect({ reconnectPeriod: 5000 });
      if (signal.aborted) { client.end(true); return; }
      this.client = client;
      client.on('connect', () => {
        set('connected');
        for (const { widget } of items) client.subscribe(widget.topic, (err, granted) => {
          if (err || granted?.some((g) => g.qos >= 128)) { this.#fail(items, widget.topic, 'broker ไม่ให้รับ topic นี้'); }
        });
      });
      client.on('message', (topic, payload) => {
        if (payload.length > MAX_BYTES) return;
        const matching = items.filter((i) => topicMatches(i.widget.topic, topic));
        const data = parse(payload.toString('utf8'));
        for (const item of matching) this.#take(item, data);
      });
      client.on('error', (err) => { if (!signal.aborted) { this.log?.warn('mqtt', { error: err.message }); set('error', `MQTT: ${err.code ?? err.message}`); } });
      client.on('close', () => { if (!signal.aborted && this.broker.status !== 'error') set('error', 'MQTT ขาดการเชื่อมต่อ กำลังต่อใหม่'); });
    } catch (err) { if (!signal.aborted) set('error', err.message); }
  }

  #fail(items, topic, error) {
    for (const item of items) if (item.widget.topic === topic) item.error = error;
    this.#changed();
  }

  /** One look at a source before it is saved. Null when an MQTT topic stays quiet. */
  async #sample(widget, signal) {
    if (!widget.topic) return { data: await this.#fetch(widget, signal) };
    const client = await this.#connect({ reconnectPeriod: 0 });
    const stop = AbortSignal.any([signal, AbortSignal.timeout(PROBE_MS)].filter(Boolean));
    let connected = false;
    try {
      return await new Promise((resolve, reject) => {
        client.on('error', (err) => reject(new Error(`MQTT: ${err.code ?? err.message}`)));
        client.on('connect', () => { connected = true; client.subscribe(widget.topic, (err, granted) => { if (err || granted?.some((g) => g.qos >= 128)) reject(new Error('broker ไม่ให้รับ topic นี้')); }); });
        client.on('message', (_, payload) => resolve({ data: parse(payload.toString('utf8').slice(0, MAX_BYTES)) }));
        client.on('close', () => reject(new Error('ต่อ MQTT broker ไม่ได้')));
        stop.addEventListener('abort', () => (connected ? resolve(null) : reject(new Error('ต่อ MQTT broker ไม่ได้ หมดเวลารอ'))), { once: true });
      });
    } finally { client.end(true); }
  }

  /** Checks a widget against its real source. Returns the raw sample and what it would show. */
  async test(widget, signal) {
    const problems = validateConfig('widgets', { ...this.config(), widgets: [widget] });
    if (problems.length) throw new Error(problems.join('\n'));
    const got = await this.#sample({ ...widget, device: this.asking() }, signal);
    if (!got) return { waiting: true };
    const sample = (typeof got.data === 'string' ? got.data : JSON.stringify(got.data, null, 1)).slice(0, SAMPLE_CHARS);
    try { return { sample, value: read(widget, got.data), fields: fieldsFor(widget, got.data) }; } catch (err) { return { sample, error: err.message }; }
  }

  #find(title) { return this.config().widgets.find((w) => w.device === this.asking() && w.title.toLowerCase() === title.trim().toLowerCase()); }
  #existing(title) {
    const found = this.#find(title);
    if (!found) throw new Error(`เครื่องนี้ไม่มีวิดเจ็ตชื่อ "${title}"`);
    return found;
  }

  // Fields the model leaves out keep their old value, so "make it a chart" is a small request.
  #merge(args) {
    const old = this.#find(args.title);
    const { url, topic, system, header, ...rest } = old ?? {};
    const next = { ...rest, ...(args.url || args.topic || args.system ? {} : { url, topic, system, header }), ...args, title: old?.title ?? args.title.trim(), device: this.asking() };
    // The model may keep a key where the user put it, but never place one or send it to another site.
    if (args.url?.includes('${') && args.url !== url) throw new Error('ใส่คีย์ใน URL เองไม่ได้ ให้ผู้ใช้ใส่ในหน้าวิดเจ็ต');
    if (header && args.url && origin(args.url) && origin(args.url) === origin(url)) next.header = header;
    return Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined));
  }

  #store(change) {
    if (this.configs.errors.widgets) throw new Error('config/widgets.json มีปัญหา แก้ไฟล์ก่อน');
    this.configs.save('widgets', { ...this.config(), widgets: change(this.config().widgets) });
    void this.reload();
  }

  #register() {
    const titles = () => this.configFor().widgets.map((w) => w.title).join(', ') || 'เครื่องนี้ยังไม่มี';
    const text = (description) => ({ type: 'string', description });
    this.registry?.replaceSource('widgets', [
      {
        name: 'save_widget',
        description: 'สร้างหรือแก้วิดเจ็ตข้อมูลสดบนหน้าจอ จาก API (GET, JSON), MQTT topic หรือคอม Windows ของผู้ใช้ (system) แอปลองดึงข้อมูลก่อนบันทึก ถ้า path ผิดจะส่งตัวอย่างข้อมูลมาให้เลือกใหม่ API ฟรีไม่ต้องใช้คีย์ เช่น api.open-meteo.com api.coingecko.com ถ้าแก้ของเดิมใส่เฉพาะที่เปลี่ยน',
        parameters: {
          type: 'object', required: ['title'], additionalProperties: false,
          properties: {
            ...fields, title: text('ชื่อสั้นภาษาไทย'), url: text('ใส่ url, topic หรือ system อย่างเดียว'), system: { ...WIDGET_FIELDS.system }, path: text('เช่น current.temperature_2m ถ้าใช้ system ต้องเลือกให้ตรงที่ขอ: cpu percent | memory usedPercent usedGB freeGB totalGB | gpu percent(ใช้งาน) temperature usedGB | disk C.usedPercent C.freeGB | network downMbps upMbps | battery percent | uptime hours days | clock time seconds date'),
            every: { ...WIDGET_FIELDS.every, description: 'วินาที' }, view: { ...WIDGET_FIELDS.view, description: 'bar ต้องมี min max' },
            html: text('เฉพาะเมื่อผู้ใช้อยากได้หน้าตาพิเศษ ใส่ค่าด้วย {{value}} {{unit}} {{title}} หรือ {{path}} ไม่มี JavaScript วงแหวนใช้ svg circle pathLength=100 กับ stroke-dasharray'), css: text('ใช้กับวิดเจ็ตนี้เท่านั้น :host คือทั้งการ์ด มี var(--percent) 0-100 ใช้สีพื้นเรียบ ห้าม gradient อย่าใส่ background ให้ :host ถ้าผู้ใช้ไม่ได้ขอ'),
          },
        },
        preview: (args) => describe({ view: 'value', ...this.#merge(args) }),
        run: async (args, { signal }) => {
          const widget = { view: 'value', ...this.#merge(args) };
          const result = await this.test(widget, signal);
          if (result.error) throw new Error(`ยังไม่ได้บันทึก ${result.error}\nตัวอย่างข้อมูล: ${result.sample}`);
          signal?.throwIfAborted();
          const old = this.#find(widget.title);
          this.#store((list) => (old ? list.map((w) => (w === old ? widget : w)) : [...list, widget]));
          return { saved: widget.title, path: shownPath(widget), ...(widget.system && { data: result.sample }), showing: result.waiting ? 'ยังไม่มีข้อความเข้ามาที่ topic นี้' : result.value };
        },
      },
      ...(this.items.length ? [
        {
          name: 'read_widgets', permission: 'allow',
          description: () => `อ่านค่าล่าสุดจากวิดเจ็ต: ${titles()}`.slice(0, 400),
          parameters: { type: 'object', properties: {}, additionalProperties: false },
          run: () => this.snapshot().map(({ title, value, unit, at, error }) => ({ title, value, unit, at: at && new Date(at).toLocaleString('sv-SE'), error: error ?? undefined })),
        },
        {
          name: 'delete_widget', destructive: true, description: () => `ลบวิดเจ็ต: ${titles()}`.slice(0, 400),
          parameters: { type: 'object', required: ['title'], properties: { title: text('ชื่อวิดเจ็ต') }, additionalProperties: false },
          preview: ({ title }) => describe(this.#existing(title)),
          run: ({ title }) => { const old = this.#existing(title); this.#store((list) => list.filter((w) => w !== old)); return { deleted: old.title }; },
        },
      ] : []),
    ]);
  }
}
