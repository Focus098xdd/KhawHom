import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DiscordVoice } from '../src/discord.js';

const frame = (op, body) => { const json = Buffer.from(JSON.stringify(body)); const head = Buffer.alloc(8); head.writeInt32LE(op, 0); head.writeInt32LE(json.length, 4); return Buffer.concat([head, json]); };
const until = async (check) => { for (let i = 0; i < 200; i++) { if (check()) return; await new Promise((r) => setTimeout(r, 10)); } throw new Error('timed out'); };

// Speaks Discord's side of the local connection.
async function setup(t, { token = null, channel = null, allow = true } = {}) {
  const pipe = process.platform === 'win32' ? `\\\\?\\pipe\\kh-test-${process.pid}-${Math.random()}` : path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kh-')), 's');
  const seen = [];
  const codes = [];
  let peer;
  const server = net.createServer((socket) => {
    peer = socket;
    let buffer = Buffer.alloc(0);
    socket.on('error', () => {});
    socket.on('data', (data) => {
      buffer = Buffer.concat([buffer, data]);
      while (buffer.length >= 8 && buffer.length >= 8 + buffer.readInt32LE(4)) {
        const end = 8 + buffer.readInt32LE(4);
        const m = JSON.parse(buffer.toString('utf8', 8, end));
        const op = buffer.readInt32LE(0);
        buffer = buffer.subarray(end);
        seen.push(op === 0 ? 'HELLO' : m.cmd);
        if (op === 0) { socket.write(frame(1, { cmd: 'DISPATCH', evt: 'READY', data: { v: 1 } })); continue; }
        const refuse = m.cmd === 'AUTHORIZE' && !allow;
        const reply = frame(1, { cmd: m.cmd, nonce: m.nonce, evt: refuse ? 'ERROR' : null, data: refuse ? { code: 5000, message: 'ผู้ใช้ไม่อนุญาต' } : { AUTHORIZE: { code: 'the-code' }, GET_SELECTED_VOICE_CHANNEL: channel && { id: channel } }[m.cmd] ?? null });
        socket.write(reply.subarray(0, 11)); // messages arrive in pieces
        setTimeout(() => socket.write(reply.subarray(11)), 1);
      }
    });
  });
  await new Promise((r) => server.listen(pipe, r));
  const joins = [];
  const voice = new DiscordVoice({ pipes: [`${pipe}-none`, pipe], retryMs: 20, onJoin: () => joins.push(1), login: async (code) => { if (code) { codes.push(code); token = 'new'; } return { clientId: '1', token }; } });
  t.after(() => { voice.stop(); peer?.destroy(); server.close(); });
  return { voice, joins, seen, codes, server, drop: () => peer.destroy(), move: (id) => peer.write(frame(1, { cmd: 'DISPATCH', evt: 'VOICE_CHANNEL_SELECT', data: { channel_id: id, guild_id: null } })) };
}

test('linking asks for permission once, then every visit counts once and moving between channels does not', async (t) => {
  const { voice, joins, seen, codes, move } = await setup(t);
  await voice.link();
  assert.deepEqual([voice.state.status, codes, seen], ['on', ['the-code'], ['HELLO', 'AUTHORIZE', 'AUTHENTICATE', 'SUBSCRIBE', 'GET_SELECTED_VOICE_CHANNEL']]);
  assert.equal(joins.length, 0);
  move('a'); move('b');
  await until(() => voice.channel === 'b');
  assert.equal(joins.length, 1);
  move(null); move('b');
  await until(() => joins.length === 2);
});

test('a saved sign-in is used without asking, and Discord restarting is noticed', async (t) => {
  const { voice, joins, seen, drop } = await setup(t, { token: 'saved', channel: 'a' });
  voice.wake();
  await until(() => joins.length === 1);
  assert.ok(!seen.includes('AUTHORIZE'));
  drop();
  await until(() => seen.filter((x) => x === 'HELLO').length === 2 && voice.state.status === 'on');
});

test('without a sign-in nothing is asked, and a refusal is reported', async (t) => {
  const { voice, seen } = await setup(t, { allow: false });
  voice.wake();
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual([voice.state.status, seen], ['off', []]);
  await assert.rejects(voice.link(), /ไม่อนุญาต/);
});
