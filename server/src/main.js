import { start } from './app.js';
import { DATA } from './paths.js';

process.on('unhandledRejection', (err) => console.error('unhandled', err));
const { devices, close } = await start({ data: DATA, port: Number(process.env.PORT || 8787) });
if (!devices.list().length) console.log(`\nยังไม่มีอุปกรณ์จับคู่ โค้ดจับคู่: ${devices.newCode()}  (ใช้ได้ครั้งเดียว ภายใน 10 นาที ขอใหม่: docker compose exec server npm run -s pair)\n`);
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { setTimeout(() => process.exit(0), 5000).unref(); void close().finally(() => process.exit(0)); });
