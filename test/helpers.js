import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

export function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'khaohom-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

export async function serve(t, handler) {
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
}

export const sse = (res, ...chunks) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const c of chunks) res.write(`data: ${typeof c === 'string' ? c : JSON.stringify(c)}\n\n`);
  res.end();
};
export const say = (content, finish_reason = null) => ({ choices: [{ delta: { content }, finish_reason }] });
export const toolCall = (name, args) => ({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name, arguments: args } }] }, finish_reason: 'tool_calls' }] });
export const fastRetry = { attempts: 2, backoffMs: 1, maxWaitMs: 50, cooldownMs: 60_000, timeoutMs: 1000 };
