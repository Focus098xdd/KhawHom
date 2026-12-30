import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { Assistant } from './assistant.js';
import { Briefing, isDue } from './briefing.js';
import { ChainRunner } from './chain.js';
import { ConfigStore } from './config.js';
import { Devices } from './devices.js';
import { DiscordBot, discordToken } from './discord.js';
import { atomicWrite, localDate, readText } from './files.js';
import { Hub } from './hub.js';
import { Llm } from './llm.js';
import { createLogger } from './logger.js';
import { McpManager } from './mcp.js';
import { Pages } from './pages.js';
import { ROOT } from './paths.js';
import { Releases } from './releases.js';
import { Secrets } from './secrets.js';
import { SkillManager } from './skills.js';
import * as sources from './sources.js';
import { Speech, chooseVoice, listVoices } from './speech.js';
import { DataStore } from './store.js';
import { SYSTEM } from './system.js';
import { ToolRegistry, internalTools } from './tools.js';
import { Widgets } from './widgets.js';

const CONFIRM_TIMEOUT_MS = 60_000;
// What an older all-in-one Windows app may hand over: its own data files and skills, nothing else.
const IMPORTABLE = /^(finance\/(ledger\.jsonl|wallets\.json)|preferences\/likes\.md|memory\/(profile\.md|learned\.json)|conversations\/[\w-]+\.md|skills\/[a-z0-9][a-z0-9-]*\/[\w-][\w.-]*)$/;
const base64 = ({ audio, ...rest }) => ({ ...rest, audio: Buffer.from(audio).toString('base64') });

export async function start({ data, port = 8787, env = process.env, echo = true }) {
  for (const { name } of fs.readdirSync(path.join(ROOT, 'skills'), { withFileTypes: true })) {
    if (!fs.existsSync(path.join(data, 'skills', name))) fs.cpSync(path.join(ROOT, 'skills', name), path.join(data, 'skills', name), { recursive: true });
  }
  const configs = new ConfigStore(path.join(data, 'config'), path.join(ROOT, 'config'));
  const secrets = new Secrets({ file: path.join(data, 'secrets.json'), env });
  const log = createLogger(path.join(data, 'logs'), { redact: () => secrets.all(), echo });
  const getApp = () => configs.get('app');
  const stateFile = path.join(data, 'state.json');
  const readState = () => JSON.parse(readText(stateFile) || '{}');
  const devices = new Devices(data);
  let store = new DataStore(data);

  // --- devices ------------------------------------------------------------------------------------------------

  // Each device has its own conversation, and answers, questions and sounds go only to the device that started them.
  const sessions = new Map();
  const current = new AsyncLocalStorage();
  const server = http.createServer((req, res) => { if (pages.serve(req, res)) return; res.writeHead(req.url === '/health' ? 200 : 404); res.end(req.url === '/health' ? 'ok' : ''); });

  function sessionFor(id) {
    if (!sessions.has(id)) {
      const emit = (event) => hub.emit(id, event.audio ? base64(event) : event);
      sessions.set(id, { id, emit, confirms: new Map(), transcription: null, assistant: new Assistant({ getConfig: getApp, getStore: () => store, llm, speech, tools, skills, emit, log }) });
    }
    return sessions.get(id);
  }
  const hub = new Hub({
    server, devices, log,
    handle: (client, name, arg) => {
      if (!Object.hasOwn(handlers, name)) throw new Error(`ไม่รู้จักคำสั่ง ${name} แอปกับเซิร์ฟเวอร์อาจคนละเวอร์ชัน`);
      const session = sessionFor(client.id);
      return current.run(session, () => handlers[name](arg, session, client));
    },
    onOpen: ({ id }) => { widgets.adopt(id); changed('devices')(); },
    onClose: () => changed('devices')(),
  });
  const changed = (what) => () => hub.broadcast({ type: 'changed', what });

  const confirm = (request, signal) => new Promise((resolve) => {
    const session = current.getStore();
    if (!session) { resolve(false); return; } // nobody to ask
    const finish = (ok) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (session.confirms.delete(request.id)) session.emit({ type: 'confirm-closed', id: request.id });
      resolve(ok);
    };
    const onAbort = () => finish(false);
    const timer = setTimeout(() => finish(false), CONFIRM_TIMEOUT_MS);
    signal?.addEventListener('abort', onAbort, { once: true });
    session.confirms.set(request.id, { request, finish });
    session.emit({ type: 'confirm', ...request });
  });

  // --- services -----------------------------------------------------------------------------------------------

  const runner = new ChainRunner({ retry: () => getApp().retry, log, onWait: ({ entry, ms }) => current.getStore()?.emit({ type: 'notice', text: `${entry.provider} ใช้ครบโควตาชั่วคราว รออีก ${Math.ceil(ms / 1000)} วินาที` }) });
  const llm = new Llm({ getConfig: getApp, secrets, runner });
  const pages = new Pages({ dir: path.join(data, 'pages'), llm, onSaved: ({ id, title }) => current.getStore()?.emit({ type: 'page', id, title }) });
  const { generation, version } = JSON.parse(readText(path.join(ROOT, 'package.json')));
  const releases = new Releases({ version: `${generation}-${version}` });
  const speech = new Speech({ getConfig: getApp, secrets, runner });
  const tools = new ToolRegistry({ getPermissions: () => getApp().permissions, confirm, log, onTrace: (trace) => current.getStore()?.emit({ type: 'trace', trace }) });
  const discord = new DiscordBot({ getConfig: () => configs.get('briefing'), secrets, log, onBriefing: () => briefOnDevice(), onChange: changed('discord') });
  const briefing = new Briefing({ getConfig: () => configs.get('briefing'), getStore: () => store, llm, tools, sources, discord, log });
  const runBriefing = (session) => (session.briefing ??= session.assistant.say('บรีฟประจำวัน', async (signal) => {
    const written = await briefing.write(signal);
    if (written.problems.length) session.emit({ type: 'notice', text: `บรีฟมีบางส่วนที่ขาด: ${written.problems[0]}` });
    return { ...written, fallbacks: [] };
  }).finally(() => { session.briefing = null; }));
  // The device then asks for the briefing itself, once its window is open and can play it.
  const briefOnDevice = () => {
    const online = [...hub.clients.values()];
    const device = online.findLast((c) => c.platform === 'windows') ?? online.at(-1);
    if (!device) throw new Error('ยังไม่มีเครื่องไหนเปิดข้าวหอมอยู่');
    hub.emit(device.id, { type: 'action', action: 'briefing' });
    return `กำลังบรีฟบน ${device.name}`;
  };
  tools.replaceSource('internal', internalTools({
    getStore: () => store, sources, pages,
    startBriefing: () => {
      void runBriefing(current.getStore());
      return 'บรีฟจะเริ่มอ่านต่อจากคำตอบนี้ ตอบแค่สั้น ๆ ว่ากำลังเตรียม';
    },
  }));
  const skills = new SkillManager({ dir: path.join(data, 'skills'), getDisabled: () => getApp().disabledSkills, registry: tools, llm, log, onChange: changed('skills') });
  skills.reload();
  skills.watch();
  const mcp = new McpManager({ getConfig: () => configs.get('mcp'), secrets, registry: tools, log, onChange: changed('mcp') });
  // A PC reads itself. shortcut: a phone reads the PC that connected last; let a widget name its PC if someone has several.
  const readSystem = (name, device) => {
    if (SYSTEM[name].read) return SYSTEM[name].read();
    const pcs = [...hub.clients.values()].filter((c) => c.platform === 'windows');
    const pc = pcs.find((c) => c.id === device) ?? pcs.at(-1);
    if (!pc) throw new Error('คอมยังไม่ได้เปิดข้าวหอม');
    return hub.ask(pc, 'system', name);
  };
  const widgets = new Widgets({
    configs, secrets, registry: tools, log, readSystem, onChange: changed('widgets'),
    asking: () => current.getStore()?.id,
    onData: () => { for (const id of hub.clients.keys()) hub.emit(id, { type: 'widgets', items: widgets.snapshot(id) }); },
    isWatched: (id) => hub.clients.get(id)?.visible,
  });

  const save = (name, value) => { configs.save(name, name === 'widgets' ? widgets.merged(value) : value); changed('config')(); };

  // --- what a device can ask for --------------------------------------------------------------------------------

  const stopTalking = (session) => { session.transcription?.abort(); session.assistant.abort(); };
  function findVoice(id) {
    const found = listVoices(getApp().chains.tts).find((v) => v.id === id);
    if (!found) throw new Error('ไม่มีเสียงนี้แล้ว');
    return found.entry;
  }

  const handlers = {
    state: (_, session, client) => ({
      configs: { ...configs.values, widgets: widgets.configFor() }, configErrors: configs.errors,
      secrets: secrets.status(), mcp: mcp.status(), tools: tools.list(), traces: tools.traces,
      skills: skills.skills.map(({ name, enabled, description, body, error, tools: t }) => ({ name, enabled, description, body, error, tools: t.map((x) => x.name) })),
      widgets: widgets.snapshot(), broker: widgets.broker, discord: discord.state,
      voices: listVoices(getApp().chains.tts).map(({ id, name, detail, selected }) => ({ id, name, detail, selected })),
      confirms: [...session.confirms.values()].map((c) => c.request), turns: session.assistant.turns(), live: session.assistant.live,
      devices: devices.list().map((d) => ({ ...d, online: hub.clients.has(d.id), me: d.id === client.id })),
    }),
    visible: (on, _, client) => { client.visible = on === true; },
    send: (text, { assistant }) => { void assistant.send(String(text).slice(0, 20_000), { spoken: getApp().voice.speakTyped }); },
    utterance: async (wav, session) => {
      stopTalking(session);
      const mine = (session.transcription = new AbortController());
      try {
        const { text, label } = await speech.transcribe(Buffer.from(String(wav), 'base64'), { signal: mine.signal });
        if (mine.signal.aborted) return;
        session.emit({ type: 'heard', text, label });
        if (text) void session.assistant.send(text, { spoken: true });
      } catch (err) {
        if (!mine.signal.aborted) { log.warn('stt.failed', { error: err.message }); session.emit({ type: 'error', text: err.message }); }
      } finally { if (session.transcription === mine) session.transcription = null; }
    },
    stop: (_, session) => stopTalking(session),
    newConversation: (_, { assistant }) => { assistant.abort(); void assistant.endSession(); },
    confirm: ({ id, ok }, session) => session.confirms.get(id)?.finish(ok === true),
    saveConfig: async ({ name, value }) => {
      save(name, value);
      if (name === 'app') skills.reload();
      if (name === 'mcp') await mcp.reload();
      if (name === 'briefing') await discord.restart();
      if (name === 'widgets') void widgets.reload();
    },
    setSecret: async ({ name, value }) => {
      secrets.set(name, value);
      if (name === 'DISCORD_BOT_TOKEN') await discord.restart();
      void widgets.reload(); // a widget may be waiting for this key
    },
    setPermission: ({ tool, permission }) => save('app', { ...getApp(), permissions: { ...getApp().permissions, [tool]: permission } }),
    setSpeech: (patch) => save('app', { ...getApp(), voice: { ...getApp().voice, ...patch } }),
    toggleSkill: ({ name, enabled }) => {
      const others = getApp().disabledSkills.filter((s) => s !== name);
      save('app', { ...getApp(), disabledSkills: enabled ? others : [...others, name] });
      skills.reload();
    },
    draftSkill: ({ request, current: old }) => skills.draft(request, old),
    saveSkill: ({ draft, update }) => skills.save(draft, { update }),
    testWidget: (widget) => widgets.test(widget),
    reloadMcp: () => mcp.reload(),
    ledger: (query) => ({ ...store.queryLedger(query), wallets: store.wallets(), excelError: store.excelError }),
    excel: () => { store.writeExcel(); return { name: path.basename(store.excelFile), data: fs.readFileSync(store.excelFile, 'base64') }; },
    addTransaction: (entry) => store.addTransaction(entry),
    updateWallet: (change) => store.updateWallet(change),
    deleteTransaction: (id) => store.deleteTransaction(id),
    notes: () => store.notes(),
    addNote: (note) => store.addNote(note),
    updateNote: (change) => store.updateNote(change),
    deleteNote: (id) => store.deleteNote(id),
    pages: () => pages.list(),
    deletePage: (id) => pages.remove(id),
    memory: () => ({ profile: store.bullets('profile'), likes: store.bullets('likes'), topics: store.bullets('topics') }),
    addFact: (text) => store.addFact(text),
    addPreference: ({ kind, text }) => store.addPreference(kind, text),
    learn: (_, { assistant }) => assistant.learn(),
    editMemory: ({ file, match, text }) => store.editBullet(file === 'likes' ? 'likes' : 'profile', match, text ?? null),
    briefing: async (_, session) => { await runBriefing(session); },
    discordLogin: async (code) => {
      const { client_id: clientId } = configs.get('briefing');
      return { clientId, token: await discordToken({ clientId, secrets, code }) };
    },
    /** The PC's user entered a voice channel. Answers whether that calls for a briefing. */
    voiceJoined: () => {
      const { on_join: when } = configs.get('briefing');
      const saved = readState();
      if (when === 'off' || (when === 'daily' && saved.lastJoin === localDate())) return false;
      atomicWrite(stateFile, JSON.stringify({ ...saved, lastJoin: localDate() }));
      return true;
    },
    // With an id only that voice is tried, so a broken one says so instead of a fallback answering for it.
    testVoice: async (id) => base64(await speech.synthesize('สวัสดีค่ะ ข้าวหอมพร้อมคุยแล้วค่ะ', id ? { chain: [findVoice(id)] } : {})),
    chooseVoice: (id) => save('app', { ...getApp(), chains: { ...getApp().chains, tts: chooseVoice(getApp().chains.tts, findVoice(id)) } }),
    update: (app) => releases.check(app),
    updateFile: (kind) => releases.file(kind),
    pairingCode: () => devices.newCode(),
    removeDevice: (id) => { hub.remove(id); sessions.get(id)?.assistant.abort(); sessions.delete(id); widgets.forget(id); changed('devices')(); },
    importData: async ({ files, configs: old, keys }) => {
      if (store.queryLedger().count || store.bullets('profile').length || store.bullets('likes').length) throw new Error('เซิร์ฟเวอร์มีข้อมูลอยู่แล้ว ย้ายได้เฉพาะเซิร์ฟเวอร์ใหม่ จะได้ไม่ทับของเดิม');
      for (const name of Object.keys(files)) if (!IMPORTABLE.test(name)) throw new Error(`ย้าย ${name} ไม่ได้`);
      // Settings are checked first, so a bad one stops the move before any data is written.
      for (const [name, value] of Object.entries(old)) save(name, value);
      for (const [name, value] of Object.entries(keys)) secrets.set(name, value);
      for (const [name, text] of Object.entries(files)) atomicWrite(path.join(data, name), text);
      store = new DataStore(data);
      skills.reload();
      await Promise.all([mcp.reload(), discord.restart()]);
      void widgets.reload();
      return { files: Object.keys(files).length, entries: store.queryLedger().count };
    },
  };

  // --- startup ------------------------------------------------------------------------------------------------

  const timer = setInterval(() => {
    const now = new Date();
    const cfg = configs.get('briefing');
    const saved = readState();
    if (!hub.clients.size || !isDue(cfg, now, saved.lastBriefing)) return;
    atomicWrite(stateFile, JSON.stringify({ ...saved, lastBriefing: localDate(now) }));
    briefOnDevice();
  }, 30_000);

  void mcp.reload();
  void widgets.reload();
  void discord.restart();
  const learner = new Assistant({ getConfig: getApp, getStore: () => store, llm, speech, tools, skills, emit: hub.broadcast.bind(hub), log });
  setTimeout(() => learner.learn().catch((err) => log.warn('learn.failed', { error: err.message })), 60_000).unref(); // picks up conversations that ended with the server closing
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, resolve); });
  log.info('server.started', { port: server.address().port, data, configErrors: configs.errors });

  return {
    port: server.address().port, devices,
    close: async () => {
      clearInterval(timer);
      for (const s of sessions.values()) stopTalking(s);
      widgets.close();
      skills.close();
      hub.close();
      server.close();
      await Promise.all([mcp.close(), discord.stop()]);
    },
  };
}
