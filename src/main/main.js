import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, Menu, Tray, dialog, globalShortcut, ipcMain, nativeImage, net, powerMonitor, protocol, safeStorage, screen, session, shell } from 'electron';
import { Assistant } from './assistant.js';
import { Briefing, isDue } from './briefing.js';
import { ChainRunner } from './chain.js';
import { ConfigStore } from './config.js';
import { DiscordBot } from './discord.js';
import { atomicWrite, localDate, readText } from './files.js';
import { HookDaemon } from './hook.js';
import { Llm } from './llm.js';
import { createLogger } from './logger.js';
import { McpManager } from './mcp.js';
import { Secrets } from './secrets.js';
import { SkillManager } from './skills.js';
import * as sources from './sources.js';
import { Speech } from './speech.js';
import { DataStore } from './store.js';
import { ToolRegistry, internalTools } from './tools.js';

const ROOT = path.resolve(import.meta.dirname, '../..');
const ORIGIN = 'kh://app';
const CONFIRM_TIMEOUT_MS = 60_000;
const COMPACT_WIDTH = 460;

app.setName('KhaoHom');
app.setAppUserModelId('KhaoHom');
app.setPath('userData', process.env.KHAOHOM_USER_DATA ?? path.join(app.getPath('appData'), 'KhaoHom'));
app.disableHardwareAcceleration(); // a small monochrome overlay does not need a GPU process resident all day
protocol.registerSchemesAsPrivileged([{ scheme: 'kh', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

if (!app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(start).catch((err) => { console.error(err); dialog.showErrorBox('ข้าวหอมเปิดไม่สำเร็จ', err.message); app.exit(1); });

async function start() {
  const userData = app.getPath('userData');
  const configs = new ConfigStore(process.env.KHAOHOM_CONFIG_DIR ?? path.join(ROOT, 'config'), path.join(ROOT, 'config'));
  const secrets = await new Secrets({ file: path.join(userData, 'secrets.json'), envFile: path.join(ROOT, '.env'), safeStorage }).load();
  const log = createLogger(path.join(userData, 'logs'), { redact: () => secrets.all(), echo: !app.isPackaged });
  process.on('unhandledRejection', (err) => log.error('unhandled', { error: String(err?.stack ?? err) }));
  const getApp = () => configs.get('app');
  const stateFile = path.join(userData, 'state.json');

  let store;
  let dataDirError = null;
  try { store = new DataStore(getApp().dataDir); } catch (err) {
    const fallback = path.join(app.getPath('home'), 'KhaoHomData');
    dataDirError = `เปิด ${getApp().dataDir} ไม่ได้ (${err.message}) ตอนนี้บันทึกลง ${fallback} แทน`;
    log.error('data.fallback', { error: err.message });
    store = new DataStore(fallback);
  }

  // --- window -------------------------------------------------------------------------------------------------

  let win = null;
  let mode = 'compact';
  let rendererReady = false;
  let voiceBusy = false;
  let quitting = false;
  let releaseTimer;
  const queue = [];

  const emit = (event) => {
    if (rendererReady) win.webContents.send('kh:event', event);
    else if (event.type === 'action') queue.push(event); // a summon that arrives while the window is loading
  };

  function createWindow() {
    rendererReady = false;
    win = new BrowserWindow({
      width: COMPACT_WIDTH, height: 180, show: false, frame: false, resizable: true, minWidth: 380, minHeight: 96,
      backgroundColor: '#0b0b0b', title: 'ข้าวหอม', icon: grainIcon(64),
      webPreferences: { preload: path.join(import.meta.dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.webContents.on('render-process-gone', (_, d) => { log.error('renderer.gone', d); rendererReady = false; voiceBusy = false; if (!quitting) win?.destroy(); });
    win.on('close', (e) => { if (!quitting) { e.preventDefault(); hideWindow(); } });
    win.on('closed', () => { win = null; rendererReady = false; voiceBusy = false; });
    win.loadURL(`${ORIGIN}/renderer/index.html`);
  }

  function place(height) {
    const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    if (mode === 'compact') {
      const h = Math.round(Math.min(Math.max(height ?? win.getBounds().height, 96), workArea.height * 0.7));
      win.setBounds({ width: COMPACT_WIDTH, height: h, x: Math.round(workArea.x + (workArea.width - COMPACT_WIDTH) / 2), y: workArea.y + workArea.height - h - 24 });
    } else {
      const width = Math.min(1040, workArea.width - 40);
      const h = Math.min(720, workArea.height - 40);
      win.setBounds({ width, height: h, x: Math.round(workArea.x + (workArea.width - width) / 2), y: Math.round(workArea.y + (workArea.height - h) / 2) });
    }
  }

  function showWindow(nextMode = mode, { focus = true } = {}) {
    clearTimeout(releaseTimer);
    if (!win) createWindow();
    const changed = nextMode !== mode;
    mode = nextMode;
    if (changed || !win.isVisible()) place();
    win.setAlwaysOnTop(mode === 'compact', 'floating');
    win.setSkipTaskbar(mode === 'compact');
    emit({ type: 'mode', mode });
    if (focus) { win.show(); win.focus(); } else win.showInactive();
  }

  // Hidden windows are destroyed after a while: the tray process alone uses far less memory.
  function hideWindow() {
    win?.hide();
    clearTimeout(releaseTimer);
    releaseTimer = setTimeout(() => { if (win && !win.isVisible() && !voiceBusy) win.destroy(); }, getApp().ui.releaseAfterMinutes * 60_000);
  }

  // --- services -----------------------------------------------------------------------------------------------

  const confirms = new Map();
  const confirm = (request, signal) => new Promise((resolve) => {
    const finish = (ok) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (confirms.delete(request.id)) emit({ type: 'confirm-closed', id: request.id });
      resolve(ok);
    };
    const onAbort = () => finish(false);
    const timer = setTimeout(() => finish(false), CONFIRM_TIMEOUT_MS);
    signal?.addEventListener('abort', onAbort, { once: true });
    confirms.set(request.id, { request, finish });
    if (!win?.isVisible()) showWindow('compact', { focus: false });
    emit({ type: 'confirm', ...request });
  });

  const runner = new ChainRunner({ retry: () => getApp().retry, log });
  const llm = new Llm({ getConfig: getApp, secrets, runner });
  const speech = new Speech({ getConfig: getApp, secrets, runner });
  const tools = new ToolRegistry({ getPermissions: () => getApp().permissions, confirm, log, onTrace: (trace) => emit({ type: 'trace', trace }) });
  const changed = (what) => () => emit({ type: 'changed', what });
  const discord = new DiscordBot({ getConfig: () => configs.get('briefing'), secrets, log, onBriefing: () => briefing.run('discord'), onChange: changed('discord') });
  const briefing = new Briefing({ getConfig: () => configs.get('briefing'), getStore: () => store, llm, speech, tools, sources, discord, log });
  const runBriefing = (trigger) => briefing.run(trigger).then((report) => { emit({ type: 'briefing', report }); return report; });
  tools.replaceSource('internal', internalTools({
    getStore: () => store, sources,
    startBriefing: () => {
      if (discord.state.status !== 'ready') throw new Error(`Discord ยังไม่พร้อม: ${discord.state.error ?? discord.state.status}`);
      void runBriefing('voice');
      return 'เริ่มบรีฟใน Discord แล้ว';
    },
  }));
  const skills = new SkillManager({ dir: process.env.KHAOHOM_SKILLS_DIR ?? path.join(ROOT, 'skills'), getDisabled: () => getApp().disabledSkills, registry: tools, llm, log, onChange: changed('skills') });
  skills.reload();
  skills.watch();
  const mcp = new McpManager({ getConfig: () => configs.get('mcp'), secrets, registry: tools, log, onChange: changed('mcp') });
  const assistant = new Assistant({ getConfig: getApp, getStore: () => store, llm, speech, tools, skills, emit, log });

  const hook = new HookDaemon({
    getBindings: () => configs.get('shortcuts').bindings, globalShortcut, log,
    onTest: (event) => emit({ type: 'key-test', event }),
    onAction: (binding, phase) => {
      log.info('shortcut', { action: binding.action, phase });
      switch (binding.action) {
        case 'summon': showWindow(win?.isVisible() ? mode : 'compact'); if (binding.listen) emit({ type: 'action', action: 'listen' }); break;
        case 'push-to-talk':
          if (phase !== 'end' && !win?.isVisible()) showWindow('compact', { focus: false }); // keep the user's app focused
          emit({ type: 'action', action: phase === 'end' ? 'ptt-end' : 'ptt-start' });
          break;
        case 'toggle-hands-free': toggleHandsFree(); break;
        case 'stop': stopTalking(); emit({ type: 'action', action: 'stop' }); break;
        case 'briefing': void runBriefing('shortcut'); break;
      }
    },
  });

  let transcription = null;
  const stopTalking = () => { transcription?.abort(); assistant.abort(); };

  function toggleHandsFree(on = !getApp().voice.handsFree) {
    configs.save('app', { ...getApp(), voice: { ...getApp().voice, handsFree: on } });
    if (on) showWindow(win?.isVisible() ? mode : 'compact', { focus: false });
    emit({ type: 'changed', what: 'config' });
    refreshTray();
  }

  // --- IPC ----------------------------------------------------------------------------------------------------

  const handlers = {
    state: () => ({
      mode, configs: configs.values, configErrors: { ...configs.errors, ...(dataDirError && { dataDir: dataDirError }) },
      secrets: secrets.status(), shortcuts: hook.status, mcp: mcp.status(), tools: tools.list(), traces: tools.traces,
      skills: skills.skills.map(({ name, enabled, description, error, tools: t }) => ({ name, enabled, description, error, tools: t.map((x) => x.name) })),
      discord: discord.state, briefingRunning: !!briefing.running, dataDir: store.root,
      confirms: [...confirms.values()].map((c) => c.request), version: app.getVersion(),
    }),
    ready: () => { rendererReady = true; for (const e of queue.splice(0)) emit(e); },
    send: (text) => { void assistant.send(String(text).slice(0, 20_000), { spoken: getApp().voice.speakTyped }); },
    utterance: async (wav) => {
      stopTalking();
      const mine = (transcription = new AbortController());
      try {
        const { text, label } = await speech.transcribe(Buffer.from(wav), { signal: mine.signal });
        if (mine.signal.aborted) return;
        if (!text) { emit({ type: 'heard', text: '' }); return; }
        emit({ type: 'heard', text, label });
        await assistant.send(text, { spoken: true });
      } catch (err) {
        if (!mine.signal.aborted) { log.warn('stt.failed', { error: err.message }); emit({ type: 'error', text: err.message }); }
      } finally { if (transcription === mine) transcription = null; }
    },
    stop: stopTalking,
    newConversation: () => { assistant.abort(); void assistant.endSession(); },
    confirm: ({ id, ok }) => confirms.get(id)?.finish(ok === true),
    busy: (busy) => { voiceBusy = !!busy; if (!busy && win && !win.isVisible()) hideWindow(); },
    fit: (height) => { if (win && mode === 'compact') place(Number(height) || 0); },
    setMode: (m) => showWindow(m === 'full' ? 'full' : 'compact'),
    hide: hideWindow,
    saveConfig: async ({ name, value }) => {
      if (name === 'app' && value?.dataDir !== getApp().dataDir) {
        const moved = new DataStore(value.dataDir); // throws before anything is saved if the folder is unusable
        configs.save(name, value);
        store = moved;
        dataDirError = null;
      } else configs.save(name, value);
      if (name === 'app') { skills.reload(); refreshTray(); }
      if (name === 'shortcuts') await hook.start();
      if (name === 'mcp') await mcp.reload();
      if (name === 'briefing') await discord.restart();
    },
    setSecret: async ({ name, value }) => {
      await secrets.set(name, value);
      if (name === 'DISCORD_BOT_TOKEN') await discord.restart();
    },
    setPermission: ({ tool, permission }) => configs.save('app', { ...getApp(), permissions: { ...getApp().permissions, [tool]: permission } }),
    toggleSkill: ({ name, enabled }) => {
      const others = getApp().disabledSkills.filter((s) => s !== name);
      configs.save('app', { ...getApp(), disabledSkills: enabled ? others : [...others, name] });
      skills.reload();
    },
    draftSkill: (text) => skills.draft(String(text)),
    createSkill: (draft) => skills.create(draft),
    openSkills: () => shell.openPath(skills.dir),
    reloadMcp: () => mcp.reload(),
    ledger: (query) => store.queryLedger(query),
    addTransaction: (entry) => store.addTransaction(entry),
    deleteTransaction: (id) => store.deleteTransaction(id),
    memory: () => ({ profile: store.bullets('profile'), likes: store.bullets('likes'), topics: store.bullets('topics') }),
    addFact: (text) => store.addFact(text),
    addPreference: ({ kind, text }) => store.addPreference(kind, text),
    editMemory: ({ file, match, text }) => store.editBullet(file === 'likes' ? 'likes' : 'profile', match, text ?? null),
    keyTest: (on) => { hook.testing = !!on; },
    captureKey: () => hook.captureKey(),
    restartHook: () => hook.start(),
    briefing: () => runBriefing('ui'),
    testVoice: () => speech.synthesize('สวัสดีค่ะ ข้าวหอมพร้อมคุยแล้วค่ะ'),
    pickFolder: async () => (await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] })).filePaths[0] ?? null,
    openDataDir: () => shell.openPath(store.root),
    toggleHandsFree: (on) => toggleHandsFree(!!on),
  };
  ipcMain.handle('kh:call', async (event, name, arg) => {
    if (!event.senderFrame?.url.startsWith(`${ORIGIN}/`) || !Object.hasOwn(handlers, name)) throw new Error('blocked');
    // Errors go back as data: Electron would otherwise prefix the message with its own English text.
    try { return { value: await handlers[name](arg) }; } catch (err) { return { error: err.message }; }
  });

  // --- startup ------------------------------------------------------------------------------------------------

  protocol.handle('kh', (request) => {
    const { host, pathname } = new URL(request.url);
    const file = path.normalize(path.join(ROOT, 'src', decodeURIComponent(pathname)));
    const allowed = ['renderer', 'shared'].some((d) => file.startsWith(path.join(ROOT, 'src', d) + path.sep));
    return host === 'app' && allowed ? net.fetch(pathToFileURL(file).href) : new Response('not found', { status: 404 });
  });
  const audioOnly = (contents, permission, details) => ['media', 'speaker-selection'].includes(permission)
    && !!contents?.getURL().startsWith(`${ORIGIN}/`) && !details?.mediaTypes?.includes('video') && details?.mediaType !== 'video';
  session.defaultSession.setPermissionRequestHandler((contents, permission, done, details) => done(audioOnly(contents, permission, details)));
  session.defaultSession.setPermissionCheckHandler((contents, permission, _, details) => audioOnly(contents, permission, details));

  const tray = new Tray(grainIcon(32));
  tray.setToolTip('ข้าวหอม');
  tray.on('click', () => (win?.isVisible() ? hideWindow() : showWindow('compact')));
  function refreshTray() {
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'เรียกข้าวหอม', click: () => showWindow('compact') },
      { label: 'เปิดหน้าต่างเต็ม', click: () => showWindow('full') },
      { label: 'คุยแบบไม่ต้องกด', type: 'checkbox', checked: getApp().voice.handsFree, click: (item) => toggleHandsFree(item.checked) },
      { type: 'separator' },
      { label: 'บรีฟใน Discord ตอนนี้', click: () => void runBriefing('tray') },
      { label: 'เปิดโฟลเดอร์ข้อมูล', click: () => void shell.openPath(store.root) },
      { type: 'separator' },
      { label: 'ออก', click: () => app.quit() },
    ]));
  }
  refreshTray();

  app.on('second-instance', () => showWindow('compact'));
  app.on('window-all-closed', () => {}); // stay resident in the tray
  app.on('before-quit', () => { quitting = true; hook.stop(); });
  app.on('will-quit', () => { void mcp.close(); void discord.stop(); });
  // Windows can drop low-level hooks across sleep or lock; reinstalling also puts ours back in front of other apps'.
  for (const event of ['resume', 'unlock-screen']) powerMonitor.on(event, () => void hook.start());

  setInterval(() => {
    const now = new Date();
    const cfg = configs.get('briefing');
    if (!cfg.enabled) return;
    const saved = JSON.parse(readText(stateFile) || '{}');
    if (!isDue(cfg, now, saved.lastBriefing)) return;
    atomicWrite(stateFile, JSON.stringify({ ...saved, lastBriefing: localDate(now) }));
    void runBriefing('schedule');
  }, 30_000);

  await hook.start();
  void mcp.reload();
  void discord.restart();
  if (!process.argv.includes('--hidden')) showWindow('compact');
  else if (getApp().voice.handsFree) createWindow(); // hands-free listens from the hidden window
  log.info('app.started', { version: app.getVersion(), dataDir: store.root, configErrors: configs.errors, hook: hook.status.hook });

  if (process.env.KHAOHOM_SMOKE) {
    const { run } = await import(pathToFileURL(path.join(ROOT, 'scripts/smoke.js')).href);
    await run({ app, getWindow: () => win, showWindow, hideWindow, handlers, hook, secrets, getStore: () => store, tools, speech, mcp });
  }
}

// Three rice grains, drawn in code so the repo needs no binary assets.
function grainIcon(size) {
  const px = Buffer.alloc(size * size * 4);
  const grains = [[0.27, 0.27], [0.5, 0.42], [0.73, 0.27]]; // x centre, half height
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = (x + 0.5) / size;
    const v = (y + 0.5) / size;
    const inside = Math.max(...grains.map(([cx, half]) => 1 - Math.hypot((u - cx) / 0.095, (v - 0.5) / half)));
    const alpha = Math.round(255 * Math.min(1, Math.max(0, inside * size * 0.095 + 0.5)));
    px.fill(alpha, (y * size + x) * 4, (y * size + x) * 4 + 4); // premultiplied white
  }
  return nativeImage.createFromBitmap(px, { width: size, height: size });
}
