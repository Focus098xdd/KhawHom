import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { Link, address, pageUrl, pair } from '../../ui/link.js';
import { start } from '../src/app.js';
import { say, serve, sse, tempDir, toolCall } from './helpers.js';

async function until(check, tries = 150) {
  for (let i = 0; i < tries; i++) { const found = check(); if (found) return found; await new Promise((r) => setTimeout(r, 20)); }
  throw new Error('timed out');
}

// A real server with a pretend model: it saves lunch, deletes when told to, and otherwise greets.
async function setup(t, { widgets } = {}) {
  const model = await serve(t, async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.url.endsWith('/transcriptions')) { res.end('{"text":"สวัสดี"}'); return; }
    if (req.url.endsWith('/speech')) { res.end('RIFF'); return; }
    const { messages } = JSON.parse(body);
    const last = messages.at(-1);
    if (messages[0].content.startsWith('คุณเขียนหน้าเว็บ')) {
      sse(res, say(last.content.includes('พัง') ? '<!doctype html><p>ครึ่ง' : `\`\`\`html\n<!doctype html><title>x</title><p>${last.content.startsWith('แก้') ? 'ใหม่' : 'เดิม'}</p></html>\n\`\`\``), say('', 'stop'), '[DONE]');
      return;
    }
    if (last.role === 'user' && last.content.startsWith('ลบวิดเจ็ต ')) { sse(res, toolCall('delete_widget', JSON.stringify({ title: last.content.slice(10) })), '[DONE]'); return; }
    if (last.role === 'user' && last.content.startsWith('ทำแผนภาพ')) { sse(res, toolCall('build_page', JSON.stringify({ title: 'วงจรน้ำ', request: last.content })), '[DONE]'); return; }
    if (last.role === 'user' && last.content.startsWith('แก้แผนภาพ')) { sse(res, toolCall('edit_page', JSON.stringify({ title: 'วงจร', change: 'ใหม่' })), '[DONE]'); return; }
    if (last.role === 'user' && last.content.includes('ข้าวมันไก่')) sse(res, toolCall('add_transaction', '{"type":"expense","amount":60,"category":"อาหาร"}'), '[DONE]');
    else if (last.role === 'user' && last.content.startsWith('ลบ ')) sse(res, toolCall('delete_transaction', JSON.stringify({ id: last.content.slice(3) })), '[DONE]');
    else sse(res, say('สวัสดีค่ะ'), say('', 'stop'), '[DONE]');
  });
  const data = tempDir(t);
  const app = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../config/app.example.json'), 'utf8'));
  app.providers = { fake: { baseUrl: model, keyName: null } };
  const chain = [{ provider: 'fake', model: 'm' }];
  app.chains = { chat: chain, tools: chain, briefing: chain, stt: chain, tts: [{ provider: 'fake', model: 'm', voice: 'v' }] };
  fs.mkdirSync(path.join(data, 'config'));
  fs.writeFileSync(path.join(data, 'config/app.json'), JSON.stringify(app));
  if (widgets) fs.writeFileSync(path.join(data, 'config/widgets.json'), JSON.stringify(widgets));
  const server = await start({ data, port: 0, env: {}, echo: false });
  t.after(() => server.close());
  const url = `127.0.0.1:${server.port}`;
  const device = async (name, platform = 'android', extra = {}) => {
    const token = await pair({ url, code: server.devices.newCode(), name, platform });
    const events = [];
    const link = new Link({ url, token, onEvent: (e) => events.push(e), ...extra });
    link.open();
    t.after(() => link.close());
    await link.call('visible', true);
    return { link, events, token, seen: (type) => events.find((e) => e.type === type) };
  };
  return { server, url, device, data };
}

test('an address can be a name, an IP, or a Tailscale https link', () => {
  assert.equal(address('my-pc'), 'ws://my-pc:8787/ws');
  assert.equal(address(' 100.64.0.5:9000 '), 'ws://100.64.0.5:9000/ws');
  assert.equal(address('http://my-pc:80/'), 'ws://my-pc/ws');
  assert.equal(address('https://my-pc.tail1.ts.net/'), 'wss://my-pc.tail1.ts.net/ws');
  assert.equal(address('[fd7a::1]'), 'ws://[fd7a::1]:8787/ws');
  for (const bad of ['', 'a b', 'user@host']) assert.throws(() => address(bad), /ที่อยู่/);
});

test('pairing: a code works once, five wrong guesses kill it, and no code or token means no access', async (t) => {
  const { server, url, data, device } = await setup(t);
  await assert.rejects(pair({ url, code: '12345678', name: 'x' }), /หมดอายุ/);
  const code = server.devices.newCode();
  const wrong = code === '00000000' ? '1' : '00000000';
  const token = await pair({ url, code: `${code.slice(0, 4)} ${code.slice(4)}`, name: 'มือถือ' });
  await assert.rejects(pair({ url, code, name: 'again' }), /หมดอายุ/);
  assert.ok(!fs.readFileSync(path.join(data, 'devices.json'), 'utf8').includes(token), 'only a hash is stored');
  const second = server.devices.newCode();
  for (let i = 0; i < 5; i++) await assert.rejects(pair({ url, code: wrong, name: 'x' }), /โค้ด/);
  await assert.rejects(pair({ url, code: second, name: 'x' }), /หมดอายุ/);
  const stranger = new Link({ url, token: 'made-up' });
  stranger.open();
  await assert.rejects(stranger.call('ledger'), /ยังไม่ได้จับคู่/);
  assert.equal(stranger.status, 'refused');

  const [a, b] = [await device('a'), await device('b')];
  const { devices } = await a.link.call('state');
  await a.link.call('removeDevice', devices.find((d) => d.name === 'b').id);
  await until(() => b.link.status === 'refused');
  await assert.rejects(b.link.call('ledger'), /ถูกถอดออก/);
});

test('two devices share the ledger but not the conversation, and only the one asking confirms a delete', async (t) => {
  const { device } = await setup(t);
  const [phone, pc] = [await device('phone'), await device('pc', 'windows')];
  await phone.link.call('send', 'จ่ายค่าข้าวมันไก่ 60');
  await until(() => phone.seen('done'));
  const { entries, expense } = await pc.link.call('ledger', {});
  assert.equal(expense, 60);
  assert.ok(!pc.seen('turn') && !pc.seen('delta'));
  assert.equal((await phone.link.call('state')).turns[0].user, 'จ่ายค่าข้าวมันไก่ 60');
  assert.deepEqual((await pc.link.call('state')).turns, []);

  await phone.link.call('send', `ลบ ${entries[0].id}`);
  const { id, destructive } = await until(() => phone.seen('confirm'));
  assert.ok(destructive && !pc.seen('confirm'));
  await pc.link.call('confirm', { id, ok: true });
  assert.equal((await pc.link.call('ledger', {})).count, 1, 'another device cannot answer for it');
  await phone.link.call('confirm', { id, ok: true });
  await until(() => phone.events.filter((e) => e.type === 'done').length === 2);
  assert.equal((await pc.link.call('ledger', {})).count, 0);
});

test('speech goes in and comes back as audio the page can play', async (t) => {
  const { device } = await setup(t);
  const phone = await device('phone');
  await phone.link.call('utterance', Buffer.from('RIFF').toString('base64'));
  const { audio } = await until(() => phone.seen('audio'));
  assert.equal(typeof audio, 'string');
  assert.ok(Buffer.from(audio, 'base64').length > 0);
  assert.equal(phone.seen('turn').text, 'สวัสดี');
});

test('a phone shows readings from the PC, and says so when the PC is off', async (t) => {
  const { device } = await setup(t);
  const phone = await device('phone');
  const w = { title: 'cpu', system: 'cpu', view: 'value' };
  await assert.rejects(phone.link.call('testWidget', w), /คอม/);
  const pc = await device('pc', 'windows', { answer: (name, arg) => ({ percent: name === 'system' && arg === 'cpu' ? 42 : 0 }) });
  assert.equal((await phone.link.call('testWidget', w)).value, 42);
  assert.ok((await phone.link.call('testWidget', { ...w, system: 'clock' })).value);
  pc.link.close();
});

test('widgets belong to one device: another neither sees, overwrites nor deletes them, and only the broker is shared', async (t) => {
  const { device, data } = await setup(t);
  const file = () => JSON.parse(fs.readFileSync(path.join(data, 'config/widgets.json'), 'utf8'));
  const clock = (title) => ({ title, system: 'clock', view: 'value' });
  const [pc, phone] = [await device('pc', 'windows'), await device('phone')];
  const put = (d, widgets, url = '') => d.link.call('saveConfig', { name: 'widgets', value: { mqtt: { url, username: '' }, widgets } });
  const seenBy = async (d) => { const s = await d.link.call('state'); return [s.configs.widgets.widgets, s.widgets.map((w) => w.title)]; };
  const about = async (d) => (await d.link.call('state')).tools.find((x) => x.name === 'read_widgets').description;

  await put(pc, [clock('นาฬิกาคอม'), clock('เวลา')]);
  assert.deepEqual(await seenBy(phone), [[], []]);
  await put(phone, [clock('เวลา')], 'mqtt://broker.invalid');
  assert.deepEqual(await seenBy(phone), [[clock('เวลา')], ['เวลา']], 'the same name is fine on another device');
  assert.deepEqual(await seenBy(pc), [[clock('นาฬิกาคอม'), clock('เวลา')], ['นาฬิกาคอม', 'เวลา']]);
  assert.equal((await pc.link.call('state')).configs.widgets.mqtt.url, 'mqtt://broker.invalid');
  await assert.rejects(put(phone, [clock('ซ้ำ'), clock('ซ้ำ')]), /อยู่แล้ว/);

  const live = (d) => d.events.findLast((e) => e.type === 'widgets')?.items.filter((w) => w.value).map((w) => w.title).join();
  await until(() => live(pc) === 'นาฬิกาคอม,เวลา' && live(phone) === 'เวลา');
  assert.match(await about(pc), /นาฬิกาคอม/);
  assert.doesNotMatch(await about(phone), /นาฬิกาคอม/, 'the assistant is not told about them either');

  await phone.link.call('send', 'ลบวิดเจ็ต นาฬิกาคอม');
  await until(() => phone.seen('done') || phone.seen('error'));
  assert.ok(!phone.seen('confirm') && file().widgets.length === 3);
  await phone.link.call('send', 'ลบวิดเจ็ต เวลา');
  await phone.link.call('confirm', { id: (await until(() => phone.seen('confirm'))).id, ok: true });
  await until(() => file().widgets.length === 2);
  assert.deepEqual((await seenBy(pc))[1], ['นาฬิกาคอม', 'เวลา']);

  await put(phone, [clock('มือถือ')]);
  await phone.link.call('removeDevice', (await pc.link.call('state')).devices.find((d) => d.me).id);
  assert.deepEqual(file().widgets.map((w) => w.title), ['มือถือ'], 'a removed device takes its widgets along');
});

test('widgets from before they had a device go to the first one that connects, and a PC reads itself', async (t) => {
  const old = { mqtt: { url: '', username: '' }, widgets: [{ title: 'ซีพียู', system: 'cpu', view: 'value' }] };
  const { device } = await setup(t, { widgets: old });
  const reads = (percent) => ({ answer: () => ({ percent }) });
  const [first, second] = [await device('a', 'windows', reads(11)), await device('b', 'windows', reads(22))];
  assert.deepEqual((await first.link.call('state')).configs.widgets, old);
  assert.deepEqual((await second.link.call('state')).configs.widgets.widgets, []);
  assert.equal((await first.link.call('testWidget', old.widgets[0])).value, 11);
  assert.equal((await second.link.call('testWidget', old.widgets[0])).value, 22);
});

test('a dropped connection comes back by itself, and a second screen of the same device takes over', async (t) => {
  const { device, url } = await setup(t);
  const { link, token } = await device('phone');
  link.socket.close();
  await until(() => link.status === 'connecting');
  assert.ok((await link.call('ledger', {})).wallets);
  const overlay = new Link({ url, token });
  t.after(() => overlay.close());
  overlay.open();
  await overlay.call('memory');
  await until(() => link.status === 'off');
  await new Promise((r) => setTimeout(r, 700));
  assert.deepEqual([link.status, overlay.status], ['off', 'on'], 'they do not fight over the connection');
});

test('an older app hands over its data once, and only files that belong', async (t) => {
  const { device, data } = await setup(t);
  const { link } = await device('pc', 'windows');
  const entry = { id: 'aaaaaaaa', type: 'expense', amount: 25, category: 'อาหาร', note: '', date: '2026-12-01', at: '2026-12-01T01:00:00.000Z' };
  const move = (files) => link.call('importData', { files, configs: {}, keys: { GROQ_API_KEY: 'gsk_moved_value' } });
  for (const name of ['../x.md', 'config/app.json', 'skills/a/../../secrets.json', 'devices.json']) await assert.rejects(move({ [name]: 'x' }), /ย้าย/);
  assert.equal((await move({ 'finance/ledger.jsonl': `${JSON.stringify(entry)}\n`, 'skills/mine/SKILL.md': '---\ndescription: ของฉันเอง\n---\nx' })).entries, 1);
  assert.equal((await link.call('ledger', { month: '2026-12' })).expense, 25);
  const state = await link.call('state');
  assert.ok(state.skills.some((s) => s.name === 'mine'));
  assert.equal(state.secrets.find((s) => s.name === 'GROQ_API_KEY').source, 'server');
  assert.ok(!JSON.stringify(state).includes('gsk_moved_value'));
  await assert.rejects(move({}), /มีข้อมูลอยู่แล้ว/);
  assert.ok(fs.existsSync(path.join(data, 'finance/รายรับรายจ่าย.xlsx')));
});

test('a page the assistant builds is hosted at once, locked down, editable at the same address and gone when deleted', async (t) => {
  const { device, url, data } = await setup(t);
  const [phone, pc] = [await device('phone'), await device('pc', 'windows')];
  await phone.link.call('send', 'ทำแผนภาพวงจรน้ำ');
  const { id, title } = await until(() => phone.seen('page'));
  assert.equal(title, 'วงจรน้ำ');
  assert.ok(!pc.seen('page'));
  const address = pageUrl(url, id);
  assert.equal(address, `http://${url}/p/${id}`);
  const res = await fetch(address);
  assert.equal(await res.text(), '<!doctype html><title>x</title><p>เดิม</p></html>');
  const policy = res.headers.get('content-security-policy');
  assert.match(policy, /^sandbox allow-scripts; default-src 'none'/);
  assert.doesNotMatch(policy, /allow-same-origin|connect-src/);

  await until(() => phone.seen('done'));
  await phone.link.call('send', 'แก้แผนภาพ');
  const ask = await until(() => phone.seen('confirm'));
  assert.equal(ask.preview, 'วงจรน้ำ\n→ ใหม่');
  await phone.link.call('confirm', { id: ask.id, ok: true });
  await until(() => phone.events.filter((e) => e.type === 'page').length === 2);
  assert.match(await (await fetch(address)).text(), /ใหม่/);
  assert.match(fs.readFileSync(path.join(data, `pages/${id}.html.bak`), 'utf8'), /เดิม/);

  await until(() => phone.events.filter((e) => e.type === 'done').length === 2);
  await phone.link.call('send', 'ทำแผนภาพพัง');
  await until(() => phone.events.filter((e) => e.type === 'done').length === 3);
  assert.equal((await pc.link.call('pages')).length, 1, 'half a page is not saved');

  for (const other of ['/p/', '/p/../secrets.json', '/p/%2e%2e%2fsecrets', '/p/pages.json', `/p/${'a'.repeat(16)}`, '/devices.json']) assert.equal((await fetch(`http://${url}${other}`)).status, 404, other);
  assert.equal((await fetch(address, { method: 'POST' })).status, 404);
  await pc.link.call('deletePage', id);
  assert.equal((await fetch(address)).status, 404);
  assert.deepEqual(fs.readdirSync(path.join(data, 'pages')), ['pages.json']);
});

test('a briefing is read out on the device that asked, and joining a voice channel asks for one once a day', async (t) => {
  const { device, data } = await setup(t);
  const pc = await device('pc', 'windows');
  const phone = await device('phone');
  assert.equal(await pc.link.call('voiceJoined'), true);
  assert.equal(await pc.link.call('voiceJoined'), false);
  const { configs } = await pc.link.call('state');
  const briefing = { ...configs.briefing, market_symbols: [], news: { topics: [], limit: 1 } };
  await pc.link.call('saveConfig', { name: 'briefing', value: { ...briefing, on_join: 'always' } });
  assert.equal(await pc.link.call('voiceJoined'), true);
  await pc.link.call('saveConfig', { name: 'briefing', value: { ...briefing, on_join: 'off', voice_channel_id: '123456789012345678' } });
  assert.equal(await pc.link.call('voiceJoined'), false);
  assert.ok(!('voice_channel_id' in JSON.parse(fs.readFileSync(path.join(data, 'config/briefing.json'), 'utf8'))));
  await Promise.all([pc.link.call('briefing'), pc.link.call('briefing')]);
  assert.equal(pc.events.filter((e) => e.type === 'turn').length, 1, 'two presses share one briefing');
  assert.ok(pc.seen('audio') && pc.seen('done'));
  assert.ok(!phone.seen('turn') && !phone.seen('audio'));
});
