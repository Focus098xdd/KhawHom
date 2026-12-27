import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { ConfigStore, validateConfig } from '../src/config.js';
import { ToolRegistry } from '../src/tools.js';
import { Widgets, pick, read, topicMatches } from '../src/widgets.js';
import { startBroker } from './fixtures/mqtt-broker.js';
import { tempDir } from './helpers.js';

const KEY = 'sk-very-secret';
async function until(check, tries = 100) {
  for (let i = 0; i < tries; i++) { if (check()) return; await new Promise((r) => setTimeout(r, 40)); }
  throw new Error('timed out');
}
async function setup(t, { answer = true, mqtt = '' } = {}) {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url, key: req.headers['x-api-key'] });
    if (req.url.startsWith('/away')) { res.writeHead(302, { location: '/stolen' }); res.end(); return; }
    if (req.url.startsWith('/down')) { res.writeHead(500); res.end(); return; }
    res.end(req.url.startsWith('/big') ? '"' + 'x'.repeat(1_100_000) + '"' : JSON.stringify({ now: { temp: 31.5, sky: 'ฝน' }, items: [{ name: 'a', price: 1 }] }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const configs = new ConfigStore(tempDir(t), path.resolve(import.meta.dirname, '../config'));
  if (mqtt) configs.save('widgets', { mqtt: { url: mqtt, username: 'kh' }, widgets: [] });
  const asked = [];
  const registry = new ToolRegistry({ confirm: async (r) => { asked.push(r.preview ?? ''); return answer; } });
  const secrets = { get: () => KEY, expand: (s) => s.replace('${KEY}', KEY) };
  const widgets = new Widgets({ configs, secrets, registry });
  await widgets.reload();
  t.after(() => { widgets.close(); server.closeAllConnections(); server.close(); });
  return { widgets, configs, registry, asked, seen, base: `http://127.0.0.1:${server.address().port}` };
}

test('finds a value by path and turns it into what a widget shows', () => {
  const data = { a: [{ name: 'x', price: '23.50' }, { name: 'y', price: 2 }], on: true, zip: '00812' };
  assert.equal(pick(data, '$.a[0].name'), 'x');
  assert.equal(pick(data, 'constructor.name'), undefined);
  assert.equal(read({ view: 'chart', path: 'a.0.price' }, data), 23.5);
  assert.equal(read({ view: 'value', path: 'zip' }, data), '00812');
  assert.deepEqual(read({ view: 'list', path: 'a' }, data), [{ label: 'x', value: 23.5 }, { label: 'y', value: 2 }]);
  assert.throws(() => read({ view: 'value', path: 'a' }, data), /หลายค่า/);
  assert.throws(() => read({ view: 'bar', path: 'zip' }, data), /ไม่ใช่ตัวเลข/);
  assert.throws(() => read({ view: 'value', path: 'nope' }, data), /ไม่มีข้อมูล/);
  for (const [f, topic, ok] of [['a/+/c', 'a/b/c', true], ['a/#', 'a/b/c', true], ['a/#', 'a', true], ['a/+', 'a/b/c', false], ['a', 'b', false]]) assert.equal(topicMatches(f, topic), ok, `${f} ${topic}`);
});

test('the config refuses a password in the address, two sources, and duplicate names', () => {
  const check = (widgets, url = '') => validateConfig('widgets', { mqtt: { url, username: '' }, widgets }).length;
  const w = { title: 'a', view: 'value', topic: 't' };
  assert.equal(check([w], 'mqtts://broker:8883'), 0);
  assert.ok(check([], 'mqtt://me:pw@broker'));
  assert.ok(check([{ ...w, url: 'http://x' }]));
  assert.ok(check([w, { ...w, title: 'A' }]));
  assert.ok(check([{ ...w, view: 'bar' }]));
});

test('the assistant builds a widget after approval, sees the data when the path is wrong, and can read and change it', async (t) => {
  const { registry, widgets, configs, asked, base } = await setup(t);
  const save = (args) => registry.run('save_widget', args);
  assert.deepEqual(registry.list().map((x) => x.name), ['save_widget'], 'nothing to read or delete yet');
  const wrong = await save({ title: 'อากาศ', url: `${base}/w`, path: 'temp' });
  assert.ok(!wrong.ok && wrong.text.includes('31.5') && !configs.get('widgets').widgets.length, wrong.text);
  assert.ok((await save({ title: 'อากาศ', url: `${base}/w`, path: 'now.temp', unit: '°C' })).ok);
  assert.ok(asked.length === 2 && asked[1].includes(base), 'the user sees the address first');
  await until(() => widgets.snapshot()[0].value === 31.5);
  assert.match((await registry.run('read_widgets', {})).text, /31\.5/);
  assert.ok((await save({ title: 'อากาศ', view: 'chart' })).ok);
  assert.deepEqual(configs.get('widgets').widgets, [{ title: 'อากาศ', url: `${base}/w`, path: 'now.temp', unit: '°C', view: 'chart' }]);
  assert.ok((await registry.run('delete_widget', { title: 'อากาศ' })).ok);
  assert.equal(widgets.snapshot().length, 0);
});

test('saying no saves nothing and contacts nobody', async (t) => {
  const { registry, configs, seen, base } = await setup(t, { answer: false });
  assert.ok(!(await registry.run('save_widget', { title: 'x', url: `${base}/w`, path: 'now.temp' })).ok);
  assert.deepEqual([configs.get('widgets').widgets, seen], [[], []]);
});

test('a key goes only where the user put it', async (t) => {
  const { widgets, configs, registry, seen, base } = await setup(t);
  const mine = { title: 'm', url: `${base}/w`, header: 'X-Api-Key: ${KEY}', path: 'now.temp', view: 'value' };
  assert.equal((await widgets.test(mine)).value, 31.5);
  assert.equal(seen.at(-1).key, KEY);
  await assert.rejects(widgets.test({ ...mine, url: `${base}/away` }));
  assert.ok(!seen.some((r) => r.url === '/stolen'), 'a redirect is not followed with a key');
  await assert.rejects(widgets.test({ ...mine, url: 'http://${KEY}/' }), (err) => !err.message.includes(KEY));
  configs.save('widgets', { ...configs.get('widgets'), widgets: [mine] });
  await widgets.reload();
  assert.ok(!(await registry.run('save_widget', { title: 'n', url: `${base}/?k=\${KEY}` })).ok);
  const other = base.replace('127.0.0.1', 'localhost');
  await registry.run('save_widget', { title: 'm', url: `${other}/w` });
  assert.ok(!('header' in configs.get('widgets').widgets[0]), 'moved to another site without its key');
});

test('a failing or huge source shows an error and keeps the last value', async (t) => {
  const { widgets, configs, base } = await setup(t);
  await assert.rejects(widgets.test({ title: 'b', url: `${base}/big`, view: 'value' }), /1 MB/);
  configs.save('widgets', { ...configs.get('widgets'), widgets: [{ title: 'd', url: `${base}/down`, view: 'value' }] });
  await widgets.reload();
  await until(() => widgets.snapshot()[0].error === 'HTTP 500');
});

test('MQTT messages reach their widgets, come back after a dropped connection, and a wrong password is reported', async (t) => {
  const broker = await startBroker({ 'home/temp': '{"t":25}' }, { password: KEY });
  t.after(broker.close);
  const { widgets, registry, configs } = await setup(t, { mqtt: broker.url });
  assert.ok((await registry.run('save_widget', { title: 'ห้อง', topic: 'home/temp', path: 't', view: 'chart' })).ok);
  await until(() => widgets.snapshot()[0].value === 25);
  broker.publish('home/temp', '{"t":26.5}');
  broker.publish('other', '{"t":99}');
  await until(() => widgets.snapshot()[0].value === 26.5);
  assert.deepEqual(widgets.snapshot()[0].history, [25, 26.5]);
  broker.publish('home/temp', 'not json');
  await until(() => widgets.snapshot()[0].error);
  assert.equal(widgets.snapshot()[0].value, 26.5);
  broker.drop();
  await until(() => widgets.broker.status === 'error');
  await until(() => widgets.broker.status === 'connected' && widgets.snapshot()[0].value === 25, 250);
  widgets.secrets.get = () => 'wrong';
  await assert.rejects(widgets.test(configs.get('widgets').widgets[0]), /MQTT/);
});

test('readings from the PC work as a source, and stop while no window is open', async (t) => {
  const { widgets, registry, configs } = await setup(t);
  const asked = [];
  widgets.readSystem = async (name) => { asked.push(name); return { memory: { usedPercent: 40, usedGB: 6.4, freeGB: 9.6, totalGB: 16 }, disk: { C: { usedPercent: 70 }, D: { usedPercent: 5 } } }[name]; };
  assert.ok((await registry.run('save_widget', { title: 'แรม', system: 'memory', unit: '%' })).ok);
  await until(() => widgets.snapshot()[0].value === 40);
  assert.equal((await widgets.test({ title: 'd', system: 'disk', view: 'value' })).value, 70);
  assert.deepEqual((await widgets.test({ title: 'd', system: 'disk', view: 'list' })).value, [{ label: 'C', value: 70 }, { label: 'D', value: 5 }]);
  assert.equal((await widgets.test({ title: 'f', system: 'memory', path: 'memory.freeGB', view: 'value', html: '{{memory.totalGB}} {{usedGB}}' })).fields['memory.totalGB'], 16);
  assert.deepEqual([widgets.snapshot()[0].min, widgets.snapshot()[0].max], [0, 100], 'a ring fills whatever the unit is called');
  widgets.isWatched = () => false;
  asked.length = 0;
  configs.save('widgets', { ...configs.get('widgets'), widgets: [{ title: 'n', system: 'cpu', view: 'value' }] });
  await widgets.reload();
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual([asked, widgets.snapshot()[0].at], [[], null]);
});

test('own HTML gets the fields it names, and a missing one is reported before saving', async (t) => {
  const { registry, widgets, asked, base } = await setup(t);
  const args = { title: 'h', url: `${base}/w`, html: '<b>{{now.temp}}</b> {{ now.sky }} {{title}}', css: 'b { color: red }' };
  const bad = await registry.run('save_widget', { ...args, html: '{{now.wind}}' });
  assert.ok(!bad.ok && /now\.wind/.test(bad.text) && bad.text.includes('31.5'), bad.text);
  assert.ok((await registry.run('save_widget', args)).ok);
  assert.ok(asked[1].includes('{{now.temp}}'), 'the user sees the HTML too');
  await until(() => widgets.snapshot()[0].at);
  assert.deepEqual(widgets.snapshot()[0].fields, { 'now.temp': 31.5, 'now.sky': 'ฝน' });
});
