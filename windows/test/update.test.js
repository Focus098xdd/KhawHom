import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { download, swapPortable } from '../src/update.js';

test('an update is kept only when its checksum matches', async (t) => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kh-')), 'update');
  const server = http.createServer((_, res) => res.end('new program'));
  await new Promise((r) => server.listen(0, r));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/`;
  const sha256 = createHash('sha256').update('new program').digest('hex');
  const file = await download({ url, name: '../../a.exe', sha256 }, dir);
  assert.equal(file, path.join(dir, 'a.exe'));
  assert.equal(fs.readFileSync(file, 'utf8'), 'new program');
  await assert.rejects(download({ url, name: 'a.exe', sha256: 'bad' }, dir), /ไม่ตรง/);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('the portable program is replaced in place, and put back if that fails', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-'));
  const [running, next] = [path.join(dir, 'k.exe'), path.join(dir, 'n.exe')];
  fs.writeFileSync(running, 'old');
  assert.throws(() => swapPortable(next, running), /ENOENT/);
  assert.equal(fs.readFileSync(running, 'utf8'), 'old');
  fs.writeFileSync(next, 'new');
  swapPortable(next, running);
  assert.deepEqual([fs.readFileSync(running, 'utf8'), fs.readFileSync(`${running}.old`, 'utf8')], ['new', 'old']);
});
