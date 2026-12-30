import fs from 'node:fs';
import path from 'node:path';
import { Ajv } from 'ajv';
import { atomicWrite, readText } from './files.js';
import { SYSTEM } from './system.js';

const str = { type: 'string', minLength: 1 };
const obj = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });
const num = (minimum, maximum) => ({ type: 'number', minimum, maximum });
const bool = { type: 'boolean' };
const map = (additionalProperties) => ({ type: 'object', additionalProperties });
const snowflake = { type: 'string', pattern: '^(\\d{17,20})?$' };
const chain = {
  type: 'array', minItems: 1,
  items: obj({ provider: str, model: str, voice: str, format: str, timeoutMs: num(1000, 300000), params: { type: 'object' } }, ['provider']),
};

const MAX_WIDGETS = 24; // on one device
export const WIDGET_FIELDS = {
  title: { type: 'string', minLength: 1, maxLength: 40 },
  url: { type: 'string', pattern: '^https?://', maxLength: 2000 }, topic: { type: 'string', minLength: 1, maxLength: 200 },
  system: { enum: Object.keys(SYSTEM) },
  header: { type: 'string', pattern: '^[\\w-]+:\\s*[^\\r\\n]+$' },
  every: { type: 'integer', minimum: 1, maximum: 86400 },
  path: { type: 'string', maxLength: 200 }, unit: { type: 'string', maxLength: 12 },
  view: { enum: ['value', 'chart', 'bar', 'list'] }, min: { type: 'number' }, max: { type: 'number' },
  html: { type: 'string', maxLength: 20000 }, css: { type: 'string', maxLength: 20000 },
};

export const SCHEMAS = {
  app: obj({
    assistant: obj({ name: str, userName: { type: 'string' }, style: { type: 'string' } }),
    providers: map(obj({ baseUrl: { type: 'string', pattern: '^https?://' }, keyName: { type: ['string', 'null'] } })),
    chains: obj({ chat: chain, tools: chain, briefing: chain, stt: chain, tts: chain }),
    retry: obj({ attempts: { type: 'integer', minimum: 1, maximum: 5 }, backoffMs: num(0, 10000), maxWaitMs: num(0, 30000), cooldownMs: num(0, 3600000), timeoutMs: num(1000, 120000) }),
    voice: obj({ language: str, speakTyped: bool, rate: num(0.5, 2) }),
    ui: obj({ showProvider: bool }),
    permissions: map({ enum: ['allow', 'ask', 'deny'] }),
    disabledSkills: { type: 'array', items: str },
  }),
  mcp: obj({
    mcpServers: map({
      oneOf: [
        obj({ command: str, args: { type: 'array', items: { type: 'string' } }, env: map({ type: 'string' }), cwd: str, enabled: bool }, ['command']),
        obj({ url: { type: 'string', pattern: '^https?://' }, transport: { enum: ['http', 'sse'] }, headers: map({ type: 'string' }), enabled: bool }, ['url']),
      ],
    }),
  }),
  briefing: obj({
    enabled: bool,
    client_id: snowflake, on_join: { enum: ['off', 'daily', 'always'] },
    guild_id: snowflake, text_channel_id: snowflake,
    allowed_user_ids: { type: 'array', items: { ...snowflake, minLength: 17 } },
    schedule: obj({ enabled: bool, time: { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' }, days: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 6 } } }),
    market_symbols: { type: 'array', maxItems: 20, items: str },
    news: obj({ topics: { type: 'array', maxItems: 8, items: str }, limit: { type: 'integer', minimum: 1, maximum: 20 } }),
    tools: { type: 'array', maxItems: 10, items: obj({ name: str, args: { type: 'object' } }) },
    include_ledger: bool, include_notes: bool,
    max_seconds: num(30, 900),
  }),
  widgets: obj({
    // The password goes in the key store, so an address with one inside it is refused.
    mqtt: obj({ url: { type: 'string', pattern: '^((mqtts?|wss?)://[^@\\s]+)?$' }, username: { type: 'string' } }),
    widgets: { type: 'array', items: obj({ ...WIDGET_FIELDS, device: str }, ['title', 'view']) }, // device: the paired device it belongs to
  }),
};

const ajv = new Ajv({ allErrors: true, allowUnionTypes: true });
const validators = Object.fromEntries(Object.entries(SCHEMAS).map(([n, s]) => [n, ajv.compile(s)]));

/** @returns {string[]} human-readable problems, empty when valid */
export function validateConfig(name, value) {
  const check = validators[name];
  if (!check(value)) return check.errors.map((e) => `${e.instancePath || '/'} ${e.message}${e.params.additionalProperty ? ` (${e.params.additionalProperty})` : ''}`);
  const problems = [];
  if (name === 'app') {
    for (const [task, entries] of Object.entries(value.chains)) entries.forEach((e, i) => {
      const at = `/chains/${task}/${i}`;
      if (e.provider === 'mock') { if (task === 'stt' || task === 'tts') problems.push(`${at} mock ใช้กับ ${task} ไม่ได้`); return; }
      if (e.provider === 'edge') { if (task !== 'tts') problems.push(`${at} edge ใช้ได้เฉพาะ tts`); else if (!e.voice) problems.push(`${at} ต้องมี voice`); return; }
      if (!value.providers[e.provider]) problems.push(`${at} ไม่มี provider "${e.provider}"`);
      if (!e.model) problems.push(`${at} ต้องมี model`);
    });
  }
  if (name === 'widgets') value.widgets.forEach((w, i) => {
    if ([w.url, w.topic, w.system].filter(Boolean).length !== 1) problems.push(`"${w.title}" ต้องมี URL, topic หรือข้อมูลคอม อย่างใดอย่างหนึ่ง`);
    if (w.url && w.every < 10) problems.push(`"${w.title}" ดึงจาก URL ได้ถี่สุดทุก 10 วินาที`);
    if (w.view === 'bar' && !(w.min < w.max)) problems.push(`"${w.title}" แบบแถบต้องมีค่าต่ำสุดน้อยกว่าค่าสูงสุด`);
    const before = value.widgets.slice(0, i).filter((x) => x.device === w.device);
    if (before.some((x) => x.title.toLowerCase() === w.title.toLowerCase())) problems.push(`มีวิดเจ็ตชื่อ "${w.title}" อยู่แล้ว`);
    if (before.length === MAX_WIDGETS) problems.push(`เครื่องหนึ่งมีวิดเจ็ตได้ไม่เกิน ${MAX_WIDGETS} อัน`);
  });
  return problems;
}

// Files from 0.3 and older: the bot no longer joins a voice channel.
function upgrade(name, value) {
  if (name !== 'briefing' || !value) return value;
  const { voice_channel_id: _, ...rest } = value;
  return { client_id: '', on_join: 'daily', ...rest };
}

export class ConfigStore {
  constructor(dir, exampleDir = dir) {
    Object.assign(this, { dir, exampleDir, values: {}, errors: {} });
    for (const name of Object.keys(SCHEMAS)) this.load(name);
  }

  file(name) { return path.join(this.dir, `${name}.json`); }
  get(name) { return this.values[name]; }

  // A broken user file is reported and left alone; the shipped example is used in memory meanwhile.
  load(name) {
    const example = readText(path.join(this.exampleDir, `${name}.example.json`));
    if (!fs.existsSync(this.file(name))) atomicWrite(this.file(name), example);
    delete this.errors[name];
    try {
      const value = upgrade(name, JSON.parse(readText(this.file(name))));
      const problems = validateConfig(name, value);
      if (problems.length) throw new Error(problems.join('; '));
      this.values[name] = value;
    } catch (err) {
      this.errors[name] = err.message;
      this.values[name] = JSON.parse(example);
    }
    return this.values[name];
  }

  save(name, value) {
    if (!SCHEMAS[name]) throw new Error(`ไม่มี config ชื่อ ${name}`);
    value = upgrade(name, value);
    const problems = validateConfig(name, value);
    if (problems.length) throw new Error(problems.join('\n'));
    atomicWrite(this.file(name), `${JSON.stringify(value, null, 2)}\n`, { backup: true });
    delete this.errors[name];
    this.values[name] = value;
  }
}
