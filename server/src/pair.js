// Prints a code for pairing a new device: docker compose exec server npm run -s pair
import { Devices } from './devices.js';
import { DATA } from './paths.js';

const code = new Devices(DATA).newCode();
console.log(`โค้ดจับคู่: ${code.slice(0, 4)} ${code.slice(4)}  (ใช้ได้ครั้งเดียว ภายใน 10 นาที)`);
