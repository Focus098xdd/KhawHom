import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { Releases } from '../src/releases.js';

test('apps are offered the release with the server’s version, whatever they ran before', async () => {
  const asked = [];
  const assets = [{ name: 'KhawHom-Setup-KH3-0.10.0.exe', browser_download_url: 'https://files/setup', digest: 'sha256:abc' }];
  const r = new Releases({ version: 'KH3-0.10.0', repo: 'https://gh', fetch: async (url) => { asked.push(url); return Response.json({ assets }); } });
  for (const version of ['KH3-0.10.0', 'KH3-0.11.0', 'KH4-0.1.0', 'KH10-0.1.0']) assert.equal(await r.check({ kind: 'setup', version }), null, version);
  assert.equal(asked.length, 0);
  for (const version of ['KH3-0.9.9', 'KH2-1.0.0', '0.4.2']) assert.deepEqual(await r.check({ kind: 'setup', version }), { version: 'KH3-0.10.0' }, version);
  assert.deepEqual(asked, ['https://gh/releases/tags/KH3-0.10.0'], 'asked once, then remembered');
  assert.deepEqual(await r.file('setup'), { url: 'https://files/setup', name: 'KhawHom-Setup-KH3-0.10.0.exe', sha256: 'abc' });
  await assert.rejects(r.file('android'), /ไม่มีไฟล์/);
  await assert.rejects(r.file('constructor'), /ไม่รู้จัก/);
  const missing = new Releases({ version: 'KH3-0.10.0', fetch: async () => new Response('', { status: 404 }) });
  await assert.rejects(missing.check({ kind: 'setup', version: '0.4.2' }), /ยังไม่มี release KH3-0\.10\.0/);
});

test('the server and both apps carry the same version, or an app would never find its update', () => {
  const read = (file) => fs.readFileSync(path.resolve(import.meta.dirname, '../..', file), 'utf8');
  const [server, windows] = ['server', 'windows'].map((dir) => { const { generation, version, build } = JSON.parse(read(`${dir}/package.json`)); return { name: `${generation}-${version}`, generation, build }; });
  assert.equal(windows.name, server.name);
  assert.equal(/versionName = "(.+)"/.exec(read('android/app/build.gradle.kts'))[1], server.name);
  for (const { artifactName } of [windows.build.nsis, windows.build.portable]) assert.ok(artifactName.includes(`-${server.generation}-\${version}.`), artifactName);
});
