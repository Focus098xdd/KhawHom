// Tiny MCP server for tests. `stdio` by default; importable for the HTTP and SSE tests.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

export function createServer() {
  const server = new McpServer({ name: 'fixture', version: '1.0.0' });
  server.registerTool('add', { description: 'บวกเลข', inputSchema: { a: z.number(), b: z.number() } }, async ({ a, b }) => ({ content: [{ type: 'text', text: String(a + b) }] }));
  server.registerTool('env', { description: 'อ่าน env' }, async () => ({ content: [{ type: 'text', text: process.env.FIXTURE_TOKEN ?? 'none' }] }));
  server.registerTool('boom', { description: 'ล้มเหลว' }, async () => ({ isError: true, content: [{ type: 'text', text: 'พัง' }] }));
  server.registerTool('exit', { description: 'ปิดตัวเอง' }, async () => { setTimeout(() => process.exit(1), 20); return { content: [{ type: 'text', text: 'bye' }] }; });
  return server;
}

if (process.argv[2] === 'stdio') await createServer().connect(new StdioServerTransport());
