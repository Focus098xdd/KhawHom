import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createLogger } from '../src/main/logger.js';
import { Secrets } from '../src/main/secrets.js';
import { tempDir } from './helpers.js';

const safeStorage = {
  isAsyncEncryptionAvailable: async () => true,
  encryptStringAsync: async (s) => Buffer.from(s).reverse(),
  decryptStringAsync: async (b) => ({ result: Buffer.from(b).reverse().toString() }),
};

test('the encrypted store wins over .env, survives a restart, and nothing readable is written', async (t) => {
  const dir = tempDir(t);
  const envFile = path.join(dir, '.env');
  const file = path.join(dir, 'secrets.json');
  fs.writeFileSync(envFile, 'GROQ_API_KEY=from-env\nEXTRA_TOKEN=extra\n');
  const s = new Secrets({ file, envFile, safeStorage });
  assert.equal(s.get('GROQ_API_KEY'), 'from-env');
  await s.set('GROQ_API_KEY', ' gsk_secret_value ');
  assert.equal(s.get('GROQ_API_KEY'), 'gsk_secret_value');
  assert.equal((await new Secrets({ file, envFile, safeStorage }).load()).get('GROQ_API_KEY'), 'gsk_secret_value');
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /gsk_secret_value/);
  assert.doesNotMatch(JSON.stringify(s.status()), /gsk_secret_value|from-env/);
  assert.equal(s.expand('Bearer ${EXTRA_TOKEN}'), 'Bearer extra');
  assert.throws(() => s.expand('${MISSING}'), /MISSING/);
  await s.set('GROQ_API_KEY', '');
  assert.equal(s.get('GROQ_API_KEY'), 'from-env');
});

test('a key another Windows user encrypted falls back to .env', async (t) => {
  const dir = tempDir(t);
  const envFile = path.join(dir, '.env');
  const file = path.join(dir, 'secrets.json');
  fs.writeFileSync(envFile, 'GROQ_API_KEY=from-env\n');
  fs.writeFileSync(file, '{"GROQ_API_KEY":"AAAA"}');
  const s = await new Secrets({ file, envFile, safeStorage: { decryptStringAsync: async () => { throw new Error('DPAPI'); } } }).load();
  assert.deepEqual([s.get('GROQ_API_KEY'), s.status()[0].source], ['from-env', 'env']);
});

test('without DPAPI a key is refused, never stored in the clear', async (t) => {
  const file = path.join(tempDir(t), 'secrets.json');
  const s = new Secrets({ file, safeStorage: { isAsyncEncryptionAvailable: async () => false } });
  await assert.rejects(s.set('GROQ_API_KEY', 'x'), /DPAPI/);
  assert.ok(!fs.existsSync(file));
});

test('log lines are JSON with secrets redacted', (t) => {
  const dir = tempDir(t);
  createLogger(dir, { redact: () => ['gsk_secret_value'] }).warn('x', { error: 'bad key gsk_secret_value' });
  const line = JSON.parse(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]), 'utf8'));
  assert.deepEqual([line.level, line.event, line.error], ['warn', 'x', 'bad key [redacted]']);
});
