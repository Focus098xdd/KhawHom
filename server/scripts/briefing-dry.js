// Gathers today's real news and market data and prints the briefing. No Discord, no audio. Uses keys from the environment only.
import path from 'node:path';
import { Briefing } from '../src/briefing.js';
import { ChainRunner } from '../src/chain.js';
import { ConfigStore } from '../src/config.js';
import { Llm } from '../src/llm.js';
import { DATA, ROOT } from '../src/paths.js';
import { Secrets } from '../src/secrets.js';
import * as sources from '../src/sources.js';
import { DataStore } from '../src/store.js';
import { ToolRegistry } from '../src/tools.js';

const configs = new ConfigStore(path.join(DATA, 'config'), path.join(ROOT, 'config'));
const app = () => configs.get('app');
const llm = new Llm({ getConfig: app, secrets: new Secrets({ env: process.env }), runner: new ChainRunner({ retry: () => app().retry }) });
const tools = new ToolRegistry({ getPermissions: () => app().permissions });
const briefing = new Briefing({ getConfig: () => configs.get('briefing'), getStore: () => new DataStore(DATA), llm, tools, sources });

const data = await briefing.gather();
const { script, label } = await briefing.compose(data);
console.log(`${data.market.length} ราคา, ${data.news.length} ข่าว, เรียบเรียงโดย ${label}\n\n${script}`);
if (data.problems.length) console.log(`\nปัญหา:\n${data.problems.join('\n')}`);
process.exit(data.market.length || data.news.length ? 0 : 1);
