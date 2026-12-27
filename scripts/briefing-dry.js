// Gathers today's real news and market data and prints the briefing. No Discord, no audio. Uses keys from .env only.
import path from 'node:path';
import { Briefing } from '../src/main/briefing.js';
import { ChainRunner } from '../src/main/chain.js';
import { ConfigStore } from '../src/main/config.js';
import { Llm } from '../src/main/llm.js';
import { Secrets } from '../src/main/secrets.js';
import * as sources from '../src/main/sources.js';
import { DataStore } from '../src/main/store.js';
import { ToolRegistry } from '../src/main/tools.js';

const root = path.resolve(import.meta.dirname, '..');
const configs = new ConfigStore(path.join(root, 'config'));
const app = () => configs.get('app');
const llm = new Llm({ getConfig: app, secrets: new Secrets({ envFile: path.join(root, '.env') }), runner: new ChainRunner({ retry: () => app().retry }) });
const tools = new ToolRegistry({ getPermissions: () => app().permissions });
const briefing = new Briefing({ getConfig: () => configs.get('briefing'), getStore: () => new DataStore(app().dataDir), llm, tools, sources });

const data = await briefing.gather();
const { script, label } = await briefing.compose(data);
console.log(`${data.market.length} ราคา, ${data.news.length} ข่าว, เรียบเรียงโดย ${label}\n\n${script}`);
if (data.problems.length) console.log(`\nปัญหา:\n${data.problems.join('\n')}`);
process.exit(data.market.length || data.news.length ? 0 : 1);
