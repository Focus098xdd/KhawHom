// Launches the real app and a real server with temporary data and a fake model, pairs them, then prints a report.
// Needs `npm install` in ../server too.
// Usage: npm run smoke                 a synthetic microphone "speaks", so the whole voice loop is tested
//        npm run smoke -- --exe=<path>  the same checks on a built KhawHom.exe
//        npm run smoke -- --real-mic   lists every real microphone and its level instead
// On Windows run it from a desktop session, not over SSH.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import electron from 'electron';
import { encodeWav } from '../../ui/vad.js';
import { startBroker } from '../../server/test/fixtures/mqtt-broker.js';

const root = path.resolve(import.meta.dirname, '..');
const serverRoot = path.resolve(root, '../server');
const out = path.join(root, 'smoke-output');
const data = path.join(out, 'data');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(data, 'config'), { recursive: true });

// Speaks just enough of the OpenAI protocol: /bad always returns 500, /good answers, calls a tool, transcribes.
const server = http.createServer(async (req, res) => {
  let body = '';
  for await (const chunk of req) body += chunk.toString('latin1');
  if (req.url.startsWith('/bad')) { res.writeHead(500); res.end('{}'); return; }
  if (req.url.endsWith('/transcriptions')) { res.end(JSON.stringify({ text: 'สวัสดีข้าวหอม' })); return; }
  if (req.url === '/good/weather') { res.end(JSON.stringify({ current: { temperature: 31.5 }, daily: [{ day: 'จันทร์', high: 34 }, { day: 'อังคาร', high: 33 }] })); return; }
  const { messages } = JSON.parse(Buffer.from(body, 'latin1').toString('utf8'));
  const last = messages.at(-1);
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const send = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({ choices: [{ delta, finish_reason }] })}\n\n`);
  if (messages[0].content.startsWith('ออกแบบหรือปรับปรุงสกิล')) {
    send({ content: JSON.stringify({ name: 'dinner', description: 'คิดเมนูเย็น', instructions: last.content.includes('คำแนะนำ') ? 'เสนอสองเมนู' : 'เสนอหลายเมนูจากของที่มี', example: 'เย็นนี้กินอะไรดี' }) });
    send({}, 'stop');
  } else if (messages[0].content.startsWith('คุณเขียนหน้าเว็บ')) {
    send({ content: '<!doctype html><title>x</title><p>แผนภาพ</p></html>' });
    send({}, 'stop');
  } else if (last.role === 'user' && last.content.includes('แผนภาพ')) {
    send({ tool_calls: [{ index: 0, id: 'c1', function: { name: 'build_page', arguments: JSON.stringify({ title: 'วงจรน้ำ', request: last.content }) } }] }, 'tool_calls');
  } else if (last.role === 'user' && last.content.includes('ข้าวมันไก่')) {
    send({ tool_calls: [{ index: 0, id: 'c1', function: { name: 'add_transaction', arguments: JSON.stringify({ type: 'expense', amount: 60, category: 'อาหาร', note: 'ข้าวมันไก่' }) } }] }, 'tool_calls');
  } else if (last.role === 'user' && last.content.startsWith('ลบ ')) {
    send({ tool_calls: [{ index: 0, id: 'c1', function: { name: 'delete_transaction', arguments: JSON.stringify({ id: last.content.slice(3) }) } }] }, 'tool_calls');
  } else {
    for (const piece of (last.role === 'tool' ? 'จดค่าข้าวมันไก่ 60 บาทให้แล้วค่ะ' : 'สวัสดีค่ะ วันนี้มีอะไรให้ช่วยไหมคะ').match(/.{1,6}/gu)) send({ content: piece });
    send({}, 'stop');
  }
  res.end('data: [DONE]\n\n');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const app = JSON.parse(fs.readFileSync(path.join(serverRoot, 'config/app.example.json'), 'utf8'));
app.providers = { broken: { baseUrl: `${base}/bad`, keyName: null }, fake: { baseUrl: `${base}/good`, keyName: null } };
const chain = [{ provider: 'broken', model: 'always-500' }, { provider: 'fake', model: 'test-model' }];
Object.assign(app.chains, { chat: chain, tools: chain, briefing: chain, stt: chain, tts: app.chains.tts.filter((e) => e.provider === 'edge') });
fs.writeFileSync(path.join(data, 'config/app.json'), JSON.stringify(app, null, 2));
const broker = await startBroker({ 'home/power': '640', 'home/temp': '{"t":27.4}' });
setInterval(() => broker.publish('home/power', String(Math.round(600 + Math.random() * 300))), 400).unref();
fs.writeFileSync(path.join(data, 'config/widgets.json'), JSON.stringify({ mqtt: { url: broker.url, username: '' }, widgets: [
  { title: 'ห้องนอน', topic: 'home/temp', path: 't', unit: '°C', view: 'bar', min: 15, max: 40 }, { title: 'ไฟฟ้า', topic: 'home/power', unit: 'W', view: 'chart' },
] }));
fs.writeFileSync(path.join(data, 'config/mcp.json'), JSON.stringify({ mcpServers: { fixture: { command: 'node', args: [path.join(serverRoot, 'test/fixtures/mcp-server.js'), 'stdio'] } } }));

// One second of quiet, 1.2 s of syllable-like noise bursts, then quiet long enough for the VAD to end the sentence.
const realMic = process.argv.includes('--real-mic');
const rate = 48_000;
const speech = Float32Array.from({ length: rate * 12 }, (_, i) => {
  const t = i / rate - 1;
  return (t > 0 && t < 1.2 ? 0.3 * Math.abs(Math.sin(t * 14)) : 0.0005) * (Math.random() * 2 - 1);
});
fs.writeFileSync(path.join(out, 'mic.wav'), encodeWav([speech], rate));
const fakeMic = [...(process.platform === 'darwin' ? ['--disable-features=AudioServiceSandbox'] : []), '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${path.join(out, 'mic.wav')}%noloop`];

const port = 18787;
const brain = spawn(process.execPath, [path.join(serverRoot, 'src/main.js')], {
  stdio: ['ignore', fs.openSync(path.join(out, 'server.log'), 'w'), fs.openSync(path.join(out, 'server-errors.log'), 'w')],
  env: { ...process.env, KHAWHOM_DATA: data, PORT: port },
});
for (let i = 0; !(await fetch(`http://127.0.0.1:${port}/health`).catch(() => null))?.ok; i++) { if (i > 100) { brain.kill(); throw new Error('server did not start, see smoke-output/server-errors.log'); } await new Promise((r) => setTimeout(r, 100)); }

const exe = process.argv.find((a) => a.startsWith('--exe='))?.slice(6);
const child = spawn(exe ?? electron, [...(realMic ? [] : fakeMic), ...(exe ? [] : [root]), ...(process.platform === 'win32' ? [] : ['--use-mock-keychain'])], {
  stdio: ['ignore', fs.openSync(path.join(out, 'app.log'), 'w'), fs.openSync(path.join(out, 'app-errors.log'), 'w')],
  env: { ...process.env, KHAWHOM_SMOKE: out, KHAWHOM_SMOKE_SCRIPT: path.join(import.meta.dirname, 'smoke.js'), KHAWHOM_REAL_MIC: realMic ? '1' : '', KHAWHOM_CONFIG_DIR: path.join(out, 'config'), KHAWHOM_USER_DATA: path.join(out, 'user'), KHAWHOM_OLD_ROOT: out, KHAWHOM_SERVER: `127.0.0.1:${port}` },
});
const timer = setTimeout(() => { console.error('smoke test timed out'); child.kill(); }, 150_000);
child.on('exit', (code) => {
  clearTimeout(timer);
  server.close();
  brain.kill();
  const file = path.join(out, 'report.json');
  const report = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { checks: [{ name: 'app wrote a report', ok: false, detail: `exit ${code}, see smoke-output/app-errors.log` }] };
  for (const c of report.checks) console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.detail ? `  (${c.detail})` : ''}`);
  process.exit(report.checks.every((c) => c.ok) ? 0 : 1);
});
