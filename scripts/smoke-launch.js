// Launches the real app against a temporary config, data folder and fake model server, then prints a report.
// Usage: npm run smoke                 a synthetic microphone "speaks", so the whole voice loop is tested
//        npm run smoke -- --real-mic   lists every real microphone and its level instead
// On Windows run it from a desktop session, not over SSH.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import electron from 'electron';
import { encodeWav } from '../src/shared/vad.js';

const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'smoke-output');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, 'config'), { recursive: true });

// Speaks just enough of the OpenAI protocol: /bad always returns 500, /good answers, calls a tool, transcribes.
const server = http.createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk.toString('latin1');
  if (req.url.startsWith('/bad')) { res.writeHead(500); res.end('{}'); return; }
  if (req.url.endsWith('/transcriptions')) { res.end(JSON.stringify({ text: 'สวัสดีข้าวหอม' })); return; }
  const { messages } = JSON.parse(Buffer.from(body, 'latin1').toString('utf8'));
  const last = messages.at(-1);
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const send = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({ choices: [{ delta, finish_reason }] })}\n\n`);
  if (last.role === 'user' && last.content.includes('ข้าวมันไก่')) {
    send({ tool_calls: [{ index: 0, id: 'c1', function: { name: 'add_transaction', arguments: JSON.stringify({ type: 'expense', amount: 60, category: 'อาหาร', note: 'ข้าวมันไก่' }) } }] }, 'tool_calls');
  } else {
    for (const piece of (last.role === 'tool' ? 'จดค่าข้าวมันไก่ 60 บาทให้แล้วค่ะ' : 'สวัสดีค่ะ วันนี้มีอะไรให้ช่วยไหมคะ').match(/.{1,6}/gu)) send({ content: piece });
    send({}, 'stop');
  }
  res.end('data: [DONE]\n\n');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const app = JSON.parse(fs.readFileSync(path.join(root, 'config/app.example.json'), 'utf8'));
app.dataDir = path.join(out, 'data');
app.providers = { broken: { baseUrl: `${base}/bad`, keyName: null }, fake: { baseUrl: `${base}/good`, keyName: null } };
const chain = [{ provider: 'broken', model: 'always-500' }, { provider: 'fake', model: 'test-model' }];
Object.assign(app.chains, { chat: chain, tools: chain, briefing: chain, stt: chain, tts: app.chains.tts.filter((e) => e.provider === 'edge') });
fs.writeFileSync(path.join(out, 'config/app.json'), JSON.stringify(app, null, 2));
fs.writeFileSync(path.join(out, 'config/mcp.json'), JSON.stringify({ mcpServers: { fixture: { command: 'node', args: [path.join(root, 'test/fixtures/mcp-server.js'), 'stdio'] } } }));

// One second of quiet, 1.2 s of syllable-like noise bursts, then quiet long enough for the VAD to end the sentence.
const realMic = process.argv.includes('--real-mic');
const rate = 48_000;
const speech = Float32Array.from({ length: rate * 12 }, (_, i) => {
  const t = i / rate - 1;
  return (t > 0 && t < 1.2 ? 0.3 * Math.abs(Math.sin(t * 14)) : 0.0005) * (Math.random() * 2 - 1);
});
fs.writeFileSync(path.join(out, 'mic.wav'), encodeWav([speech], rate));
const fakeMic = [...(process.platform === 'darwin' ? ['--disable-features=AudioServiceSandbox'] : []), '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${path.join(out, 'mic.wav')}%noloop`];

const child = spawn(electron, [...(realMic ? [] : fakeMic), root, ...(process.platform === 'win32' ? [] : ['--use-mock-keychain'])], {
  stdio: ['ignore', fs.openSync(path.join(out, 'app.log'), 'w'), fs.openSync(path.join(out, 'app-errors.log'), 'w')],
  env: { ...process.env, KHAOHOM_SMOKE: out, KHAOHOM_REAL_MIC: realMic ? '1' : '', KHAOHOM_CONFIG_DIR: path.join(out, 'config'), KHAOHOM_USER_DATA: path.join(out, 'user') },
});
const timer = setTimeout(() => { console.error('smoke test timed out'); child.kill(); }, 75_000);
child.on('exit', (code) => {
  clearTimeout(timer);
  server.close();
  const file = path.join(out, 'report.json');
  const report = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { checks: [{ name: 'app wrote a report', ok: false, detail: `exit ${code}, see smoke-output/app-errors.log` }] };
  for (const c of report.checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.detail ? `  (${c.detail})` : ''}`);
  process.exit(report.checks.every((c) => c.ok) ? 0 : 1);
});
