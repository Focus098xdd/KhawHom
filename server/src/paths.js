import path from 'node:path';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const DATA = path.resolve(process.env.KHAWHOM_DATA ?? path.join(ROOT, 'data'));
