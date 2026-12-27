import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { McpManager, mcpToolName } from '../src/main/mcp.js';
import { ToolRegistry } from '../src/main/tools.js';
import { createServer } from './fixtures/mcp-server.js';
import { serve } from './helpers.js';

const fixture = path.join(import.meta.dirname, 'fixtures/mcp-server.js');

async function connect(t, mcpServers, permissions = {}) {
  const registry = new ToolRegistry({ getPermissions: () => permissions, confirm: async () => true });
  const mcp = new McpManager({ getConfig: () => ({ mcpServers }), registry, secrets: { expand: (s) => s.replace('${TOKEN}', 'tok-123') } });
  t.after(() => mcp.close());
  await mcp.reload();
  return { registry, mcp };
}

test('stdio: discovers tools, passes expanded secrets, reports tool errors, reconnects after a crash', async (t) => {
  const { registry, mcp } = await connect(t, { fix: { command: process.execPath, args: [fixture, 'stdio'], env: { FIXTURE_TOKEN: '${TOKEN}' } } });
  assert.deepEqual(mcp.status(), [{ name: 'fix', status: 'connected', error: null, toolCount: 4 }]);
  assert.equal((await registry.run('mcp__fix__add', { a: 2, b: 3 })).text, '5');
  assert.equal((await registry.run('mcp__fix__env', {})).text, 'tok-123');
  assert.match(registry.validate('mcp__fix__add', { a: 'x', b: 1 }), /number/);
  const boom = await registry.run('mcp__fix__boom', {});
  assert.deepEqual([boom.ok, boom.text], [false, 'ผิดพลาด: พัง']);
  await registry.run('mcp__fix__exit', {});
  while (mcp.status()[0].status === 'connected') await new Promise((r) => setTimeout(r, 20));
  assert.equal((await registry.run('mcp__fix__add', { a: 1, b: 1 })).text, '2');
});

test('MCP tools ask by default and can be denied per tool', async (t) => {
  const { registry } = await connect(t, { fix: { command: process.execPath, args: [fixture, 'stdio'] } }, { mcp__fix__env: 'deny' });
  const permission = Object.fromEntries(registry.list().map((x) => [x.name, x.permission]));
  assert.deepEqual([permission.mcp__fix__add, permission.mcp__fix__env], ['ask', 'deny']);
});

test('streamable HTTP, with configured headers', async (t) => {
  const seen = [];
  const url = await serve(t, async (req, res) => {
    seen.push(req.headers.authorization);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await createServer().connect(transport);
    await transport.handleRequest(req, res);
  });
  const { registry } = await connect(t, { web: { url: `${url}/mcp`, headers: { Authorization: 'Bearer ${TOKEN}' } } });
  assert.equal((await registry.run('mcp__web__add', { a: 4, b: 4 })).text, '8');
  assert.ok(seen.every((h) => h === 'Bearer tok-123'));
});

test('falls back to SSE when a server does not speak streamable HTTP', async (t) => {
  let transport;
  const url = await serve(t, async (req, res) => {
    if (req.method === 'GET') { transport = new SSEServerTransport('/message', res); await createServer().connect(transport); }
    else if (req.url.startsWith('/message')) await transport.handlePostMessage(req, res);
    else { res.writeHead(404); res.end(); }
  });
  const { registry } = await connect(t, { old: { url: `${url}/sse` } });
  assert.equal((await registry.run('mcp__old__add', { a: 1, b: 6 })).text, '7');
});

test('a broken server is reported and does not stop the others', async (t) => {
  const { mcp } = await connect(t, { bad: { command: 'no-such-program-khaohom' }, off: { command: 'x', enabled: false }, fix: { command: process.execPath, args: [fixture, 'stdio'] } });
  assert.deepEqual(mcp.status().map((s) => s.status), ['error', 'disabled', 'connected']);
});

test('tool names fit what model APIs accept', () => {
  assert.match(mcpToolName('my server', `x.${'y'.repeat(90)}`), /^[A-Za-z0-9_-]{1,64}$/);
});
