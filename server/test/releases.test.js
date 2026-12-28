import assert from 'node:assert/strict';
import test from 'node:test';
import { Releases } from '../src/releases.js';

test('apps are offered the release with the server’s version, and get a link without the token', async () => {
  const asked = [];
  const fetch = async (url, { headers }) => {
    asked.push([url, headers.Authorization]);
    if (!headers.Authorization) return new Response('', { status: 404 });
    return url.includes('/assets/') ? new Response(null, { status: 302, headers: { location: 'https://files/signed' } })
      : Response.json({ assets: [{ name: 'KhawHom-Setup-0.10.0.exe', url: 'https://gh/assets/1', digest: 'sha256:abc' }] });
  };
  let token;
  const r = new Releases({ version: '0.10.0', repo: 'https://gh', secrets: { get: () => token }, fetch });
  assert.equal(await r.check({ kind: 'setup', version: '0.10.0' }), null);
  assert.equal(await r.check({ kind: 'setup', version: '0.11.0' }), null);
  assert.equal(asked.length, 0);
  await assert.rejects(r.check({ kind: 'setup', version: '0.9.0' }), /GITHUB_TOKEN/);
  token = 'secret';
  assert.deepEqual(await r.check({ kind: 'setup', version: '0.9.0' }), { version: '0.10.0' });
  assert.equal(asked.at(-1)[0], 'https://gh/releases/tags/v0.10.0');
  assert.deepEqual(await r.file('setup'), { url: 'https://files/signed', name: 'KhawHom-Setup-0.10.0.exe', sha256: 'abc' });
  await assert.rejects(r.file('android'), /ไม่มีไฟล์/);
  await assert.rejects(r.file('constructor'), /ไม่รู้จัก/);
});
