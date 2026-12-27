import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createLogger } from '../src/logger.js';
import { Secrets } from '../src/secrets.js';
import { tempDir } from './helpers.js';

test('a key saved in an app wins over .env, survives a restart, and is never shown', (t) => {
  const file = path.join(tempDir(t), 'secrets.json');
  const env = { GROQ_API_KEY: 'from-env', EXTRA_TOKEN: 'extra', PATH: '/bin' };
  const s = new Secrets({ file, env });
  assert.equal(s.get('GROQ_API_KEY'), 'from-env');
  s.set('GROQ_API_KEY', ' gsk_secret_value ');
  assert.equal(new Secrets({ file, env }).get('GROQ_API_KEY'), 'gsk_secret_value');
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600, 'only the server can read it');
  assert.doesNotMatch(JSON.stringify(s.status()), /gsk_secret_value|from-env/);
  assert.ok(!s.names().includes('PATH'), 'the rest of the environment stays out');
  assert.equal(s.expand('Bearer ${EXTRA_TOKEN}'), 'Bearer extra');
  assert.throws(() => s.expand('${MISSING}'), /MISSING/);
  s.set('GROQ_API_KEY', '');
  assert.equal(s.get('GROQ_API_KEY'), 'from-env');
});

test('log lines are JSON with secrets redacted', (t) => {
  const dir = tempDir(t);
  createLogger(dir, { redact: () => ['gsk_secret_value'] }).warn('x', { error: 'bad key gsk_secret_value' });
  const line = JSON.parse(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8'));
  assert.deepEqual([line.level, line.event, line.error], ['warn', 'x', 'bad key [redacted]']);
});
