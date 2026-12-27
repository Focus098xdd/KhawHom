import fs from 'node:fs';
import path from 'node:path';
import { Ajv } from 'ajv';
import { atomicWrite, readText } from './files.js';

// Only what belongs to this PC. Everything else is on the server (server/src/config.js).
const str = { type: 'string', minLength: 1 };
const obj = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });
const num = (minimum, maximum) => ({ type: 'number', minimum, maximum });
const bool = { type: 'boolean' };
const key = { type: 'string', minLength: 1, maxLength: 40 };

const SCHEMAS = {
  device: obj({
    url: { type: 'string' },
    voice: obj({
      handsFree: bool, bargeIn: bool, inputDevice: { type: 'string' }, outputDevice: { type: 'string' },
      vad: obj({ marginDb: num(3, 40), minDb: num(-80, -10), silenceMs: num(300, 5000), bargeInBoostDb: num(0, 40) }),
    }),
    releaseAfterMinutes: num(0, 1440),
  }),
  shortcuts: obj({
    bindings: {
      type: 'array',
      items: obj({
        action: { enum: ['summon', 'push-to-talk', 'toggle-hands-free', 'stop', 'briefing'] },
        enabled: bool,
        listen: bool,
        trigger: {
          oneOf: [
            obj({ type: { const: 'double-tap' }, key, windowMs: num(150, 1000), bounceMs: num(0, 100) }, ['type', 'key']),
            obj({ type: { const: 'hold' }, key, holdMs: num(0, 2000) }, ['type', 'key']),
            obj({ type: { const: 'hotkey' }, accelerator: str }),
          ],
        },
      }, ['action', 'trigger']),
    },
  }),
};
const ajv = new Ajv({ allErrors: true });
const validators = Object.fromEntries(Object.entries(SCHEMAS).map(([n, s]) => [n, ajv.compile(s)]));

/** @returns {string[]} human-readable problems, empty when valid */
export const validateConfig = (name, value) => (validators[name](value) ? [] : validators[name].errors.map((e) => `${e.instancePath || '/'} ${e.message}`));

export class ConfigStore {
  constructor(dir, exampleDir) {
    Object.assign(this, { dir, exampleDir, values: {}, errors: {} });
    for (const name of Object.keys(SCHEMAS)) this.load(name);
  }

  file(name) { return path.join(this.dir, `${name}.json`); }
  has(name) { return Object.hasOwn(SCHEMAS, name); }
  get(name) { return this.values[name]; }

  // A broken user file is reported and left alone; the shipped example is used in memory meanwhile.
  load(name) {
    const example = readText(path.join(this.exampleDir, `${name}.example.json`));
    if (!fs.existsSync(this.file(name))) atomicWrite(this.file(name), example);
    try {
      const value = JSON.parse(readText(this.file(name)));
      const problems = validateConfig(name, value);
      if (problems.length) throw new Error(problems.join('; '));
      this.values[name] = value;
    } catch (err) {
      this.errors[name] = err.message;
      this.values[name] = JSON.parse(example);
    }
  }

  save(name, value) {
    const problems = validateConfig(name, value);
    if (problems.length) throw new Error(problems.join('\n'));
    atomicWrite(this.file(name), `${JSON.stringify(value, null, 2)}\n`, { backup: true });
    delete this.errors[name];
    this.values[name] = value;
  }
}
