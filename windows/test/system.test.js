import assert from 'node:assert/strict';
import test from 'node:test';
import { SYSTEM, parseGpu, parseTraffic } from '../src/system.js';

test('command output is read without its translated labels', () => {
  assert.deepEqual(parseTraffic('Interface Statistics\r\n\r\n      Received   Sent\r\n\r\nไบต์     2599088649      3429210140\r\nUnicast packets  1  2\r\n'), { down: 2599088649, up: 3429210140 });
  assert.deepEqual(parseGpu('NVIDIA GeForce RTX 4060, 48, 49, 3185, 8188\r\n'), { percent: 48, temperature: 49, usedGB: 3.1, totalGB: 8, name: 'NVIDIA GeForce RTX 4060' });
  assert.equal(parseGpu('X, [N/A], 40, 1, 2').percent, null);
});

test('this computer answers with real numbers', async () => {
  const cpu = await SYSTEM.cpu();
  assert.ok(cpu.percent >= 0 && cpu.percent <= 100);
  const memory = SYSTEM.memory();
  assert.ok(memory.usedPercent > 0 && memory.usedGB < memory.totalGB);
  assert.ok((await SYSTEM.disk()).C.totalGB > 0);
  assert.ok(SYSTEM.uptime().hours > 0);
});
