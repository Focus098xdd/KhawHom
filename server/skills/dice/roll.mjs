// Example skill script: JSON arguments arrive on stdin, the result goes to stdout.
import { randomInt } from 'node:crypto';
import { text } from 'node:stream/consumers';

const { count, sides } = JSON.parse(await text(process.stdin));
const rolls = Array.from({ length: count }, () => randomInt(1, sides + 1));
console.log(JSON.stringify({ rolls, total: rolls.reduce((a, b) => a + b, 0) }));
