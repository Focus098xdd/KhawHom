import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, Menu, Tray, dialog, globalShortcut, ipcMain, net, powerMonitor, protocol, safeStorage, screen, session, shell } from 'electron';
import { Link, pageUrl, pair } from '../../ui/link.js';
import { ConfigStore } from './config.js';
import { DiscordVoice } from './discord.js';
import { atomicWrite, readText } from './files.js';
import { HookDaemon } from './hook.js';
import { adoptDeviceSettings, collectOldData, findOldData } from './legacy.js';
import { createLogger } from './logger.js';
import { SYSTEM } from './system.js';
import { download, installedForMe, swapPortable } from './update.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const PROJECT = path.resolve(ROOT, '..');
const UI = path.join(PROJECT, 'ui'); // the same screens as the Android app
const ORIGIN = 'kh://app';
const ICON = path.join(import.meta.dirname, process.platform === 'win32' ? 'icon.ico' : 'icon.png');
const COMPACT_WIDTH = 460;
const { generation, version } = JSON.parse(readText(path.join(ROOT, 'package.json')));
const VERSION = `${generation}-${version}`;

app.setName('KhawHom');
app.setAppUserModelId('KhawHom');
app.setPath('userData', process.env.KHAWHOM_USER_DATA ?? path.join(app.getPath('appData'), 'KhawHom'));
app.disableHardwareAcceleration(); // a small overlay does not need a GPU process resident all day
protocol.registerSchemesAsPrivileged([{ scheme: 'kh', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

if (!app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(start).catch((err) => { console.error(err); dialog.showErrorBox('ข้าวหอมเปิดไม่สำเร็จ', err.message); app.exit(1); });

async function start() {
  const userData = app.getPath('userData');
  const configDir = process.env.KHAWHOM_CONFIG_DIR ?? (app.isPackaged ? path.join(userData, 'config') : path.join(ROOT, 'config')); // an update replaces the program folder
  const examples = path.join(ROOT, 'config');
  let oldRoot = process.env.KHAWHOM_OLD_ROOT ?? PROJECT;
  adoptDeviceSettings(oldRoot, configDir, JSON.parse(readText(path.join(examples, 'device.example.json'))));
  const configs = new ConfigStore(configDir, examples);
  const log = createLogger(path.join(userData, 'logs'), { echo: !app.isPackaged });
  process.on('unhandledRejection', (err) => log.error('unhandled', { error: String(err?.stack ?? err) }));
  const getDevice = () => configs.get('device');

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
      // Windows blurs the desktop behind the window. It draws a plain grey instead while another app has focus.
      ...(process.platform === 'win32' ? { backgroundColor: '#00000000', backgroundMaterial: 'acrylic' } : { backgroundColor: '#1a1a20' }), title: 'ข้าวหอม', icon: ICON,
      webPreferences: { preload: path.join(import.meta.dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.webContents.on('render-process-gone', (_, d) => { log.error('renderer.gone', d); rendererReady = false; voiceBusy = false; if (!quitting) win?.destroy(); });
    win.on('close', (e) => { if (!quitting) { e.preventDefault(); hideWindow(); } });
    win.on('closed', () => { win = null; rendererReady = false; voiceBusy = false; });
    win.loadURL(`${ORIGIN}/index.html`);
  }

  function place(height) {
    const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    if (mode === 'compact') {
      const h = Math.round(Math.min(Math.max(height ?? win.getBounds().height, 96), workArea.height * 0.7));
      win.setBounds({ width: COMPACT_WIDTH, height: h, x: Math.round(workArea.x + (workArea.width - COMPACT_WIDTH) / 2), y: workArea.y + workArea.height - h - 24 });
    } else {
      const width = Math.min(1240, workArea.width - 40);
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
    tellVisible();
  }

  // Hidden windows are destroyed after a while: the tray process alone uses far less memory.
  function hideWindow() {
    win?.hide();
    tellVisible();
    clearTimeout(releaseTimer);
    releaseTimer = setTimeout(() => { if (win && !win.isVisible() && !voiceBusy) win.destroy(); }, getDevice().releaseAfterMinutes * 60_000);
  }

  // --- server -------------------------------------------------------------------------------------------------

  // What pairs this PC with the server, encrypted with DPAPI for this Windows user.
  const tokenFile = path.join(userData, 'server-token');
  const loadToken = async () => {
    const saved = readText(tokenFile);
    if (!saved) return null;
    try { return (await safeStorage.decryptStringAsync(Buffer.from(saved, 'base64'))).result; } catch (err) { log.warn('token.unreadable', { error: err.message }); return null; } // another Windows user: pair again
  };
  let token = await loadToken();
  let link = null;
  const remote = async (name, arg) => { if (!link) throw new Error('ยังไม่ได้จับคู่กับเซิร์ฟเวอร์'); return link.call(name, arg); };
  const tellVisible = () => {
    const on = !!win?.isVisible();
    emit({ type: 'visible', on });
    if (link?.status === 'on') link.call('visible', on).catch(() => {});
  };

  function openLink() {
    link?.close();
    link = null;
    if (!token || !getDevice().url) return;
    link = new Link({
      url: getDevice().url, token,
      onEvent: (event) => {
        if (event.type === 'action' && event.action === 'briefing') { runBriefing(); return; }
        if (event.type === 'confirm' && !win?.isVisible()) showWindow('compact', { focus: false });
        emit(event);
      },
      onStatus: (status, error) => { log.info('server', { status, error }); tellVisible(); if (status === 'on') { discord.wake(); checkUpdate().catch((err) => log.warn('update', { error: err.message })); } emit({ type: 'connection', status, error }); },
      answer: (name, arg) => { if (name !== 'system' || !Object.hasOwn(SYSTEM, arg)) throw new Error(`ไม่รู้จัก ${name} ${arg}`); return SYSTEM[arg](); },
    });
    link.open();
  }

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
        case 'stop': remote('stop').catch(() => {}); emit({ type: 'action', action: 'stop' }); break;
        case 'briefing': runBriefing(); break;
      }
    },
  });

  // The page asks for the briefing, so a window that is still opening does not miss the start of the sound.
  const runBriefing = () => { showWindow(win?.isVisible() ? mode : 'compact', { focus: false }); emit({ type: 'action', action: 'briefing' }); };

  const discord = new DiscordVoice({
    login: (code) => remote('discordLogin', code), log,
    onJoin: async () => { if (await remote('voiceJoined')) runBriefing(); },
    onStatus: () => emit({ type: 'changed', what: 'discord' }),
  });

  function setVoice(patch) {
    configs.save('device', { ...getDevice(), voice: { ...getDevice().voice, ...patch } });
    emit({ type: 'changed', what: 'config' });
  }

  function toggleHandsFree(on = !getDevice().voice.handsFree) {
    setVoice({ handsFree: on });
    if (on) showWindow(win?.isVisible() ? mode : 'compact', { focus: false });
    refreshTray();
  }

  // --- updates ------------------------------------------------------------------------------------------------

  const portable = process.env.PORTABLE_EXECUTABLE_FILE;
  let update = null; // { version, file } once downloaded and checked
  let checking = null;

  const checkUpdate = () => (checking ??= (async () => {
    if (!app.isPackaged) return null; // from source it is git pull
    const kind = portable ? 'portable' : 'setup';
    const found = await remote('update', { kind, version: VERSION });
    if (found && found.version !== update?.version) {
      update = { ...found, file: await download(await remote('updateFile', kind), path.join(userData, 'update')) };
      log.info('update.ready', update);
      emit({ type: 'changed', what: 'update' });
    }
    return found;
  })().finally(() => { checking = null; }));

  // Otherwise the installer has to ask something, so it is never started unasked.
  const canUpdateQuietly = app.isPackaged && (!!portable || await installedForMe(path.dirname(app.getPath('exe'))));

  function installUpdate() {
    if (!update) throw new Error('ยังไม่มีอัปเดต');
    log.info('update.install', update);
    if (portable) { swapPortable(update.file, portable); app.relaunch({ execPath: portable, args: ['--updated'] }); }
    // The installer closes this app by itself, and starts the new one because of --force-run.
    else spawn(update.file, ['--updated', ...(canUpdateQuietly ? ['/S', '--force-run'] : [])], { detached: true, stdio: 'ignore' }).unref();
    app.quit();
  }

  // --- IPC: what only this PC can do. Everything else goes to the server. ---------------------------------------

  const local = {
    state: async () => {
      const server = link && await link.call('state').catch(() => null);
      return {
        ...server, platform: 'windows', mode, device: getDevice(), discordVoice: discord.state, update: update && { version: update.version }, shortcuts: hook.status, version: VERSION, oldData: findOldData(oldRoot), canFindOldData: app.isPackaged,
        connection: { status: link?.status ?? 'off', error: link?.error, url: getDevice().url, paired: !!token },
        ...(server && { configs: { ...server.configs, shortcuts: configs.get('shortcuts') }, configErrors: { ...server.configErrors, ...configs.errors } }),
      };
    },
    connect: async ({ url, code }) => {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error('เครื่องนี้เข้ารหัส (DPAPI) ไม่ได้ จึงเก็บการจับคู่ไม่ได้');
      const next = await pair({ url, code, name: os.hostname(), platform: 'windows' });
      atomicWrite(tokenFile, (await safeStorage.encryptStringAsync(next)).toString('base64'));
      configs.save('device', { ...getDevice(), url });
      token = next;
      openLink();
    },
    disconnect: () => { fs.rmSync(tokenFile, { force: true }); token = null; discord.stop(); openLink(); rendererReady = false; win?.webContents.reload(); },
    ready: () => { rendererReady = true; tellVisible(); for (const e of queue.splice(0)) emit(e); },
    busy: (busy) => { voiceBusy = !!busy; if (!busy && win && !win.isVisible()) hideWindow(); },
    fit: (height) => { if (win && mode === 'compact') place(Number(height) || 0); },
    setMode: (m) => showWindow(m === 'full' ? 'full' : 'compact'),
    hide: hideWindow,
    saveConfig: async (change) => {
      if (!configs.has(change.name)) return remote('saveConfig', change);
      configs.save(change.name, change.value);
      if (change.name === 'shortcuts') await hook.start();
    },
    setDevice: ({ releaseAfterMinutes }) => configs.save('device', { ...getDevice(), releaseAfterMinutes }),
    setVoice,
    toggleHandsFree: (on) => toggleHandsFree(!!on),
    keyTest: (on) => { hook.testing = !!on; },
    checkUpdate, installUpdate,
    linkDiscord: () => discord.link(),
    captureKey: () => hook.captureKey(),
    restartHook: () => hook.start(),
    openExcel: async () => {
      const { name, data } = await remote('excel');
      const file = path.join(fs.mkdtempSync(path.join(app.getPath('temp'), 'khawhom-')), path.basename(name)); // a new folder: Excel may still hold the last one
      fs.writeFileSync(file, Buffer.from(data, 'base64'));
      const problem = await shell.openPath(file);
      if (problem) throw new Error(`เปิดไฟล์ไม่ได้ เครื่องนี้อาจยังไม่มีโปรแกรมที่เปิด .xlsx (${problem})`);
    },
    openPage: (id) => {
      if (!/^[\w-]+$/.test(id)) throw new Error('ลิงก์ไม่ถูกต้อง');
      return shell.openExternal(pageUrl(getDevice().url, id));
    },
    findOldData: async () => {
      const { filePaths: [dir] } = await dialog.showOpenDialog(win, { title: 'โฟลเดอร์ของข้าวหอมรุ่นก่อน (ที่มี config อยู่ข้างใน)', properties: ['openDirectory'] });
      if (!dir) return;
      if (!findOldData(dir)) throw new Error('ไม่พบข้อมูลของรุ่นก่อนในโฟลเดอร์นี้ เลือกโฟลเดอร์ที่มี config\\app.json อยู่ข้างใน');
      oldRoot = dir;
    },
    moveOldData: async () => remote('importData', await collectOldData(oldRoot, {
      secretsFile: path.join(userData, 'secrets.json'),
      decrypt: async (text) => (await safeStorage.decryptStringAsync(Buffer.from(text, 'base64'))).result,
    })),
  };
  ipcMain.handle('kh:call', async (event, name, arg) => {
    if (!event.senderFrame?.url.startsWith(`${ORIGIN}/`)) throw new Error('blocked');
    // Errors go back as data: Electron would otherwise prefix the message with its own English text.
    try { return { value: await (Object.hasOwn(local, name) ? local[name](arg) : remote(name, arg)) }; } catch (err) { return { error: err.message }; }
  });

  // --- startup ------------------------------------------------------------------------------------------------

  protocol.handle('kh', (request) => {
    const { host, pathname } = new URL(request.url);
    const file = path.normalize(path.join(UI, decodeURIComponent(pathname)));
    return host === 'app' && file.startsWith(UI + path.sep) ? net.fetch(pathToFileURL(file).href) : new Response('not found', { status: 404 });
  });
  const audioOnly = (contents, permission, details) => ['media', 'speaker-selection'].includes(permission)
    && !!contents?.getURL().startsWith(`${ORIGIN}/`) && !details?.mediaTypes?.includes('video') && details?.mediaType !== 'video';
  session.defaultSession.setPermissionRequestHandler((contents, permission, done, details) => done(audioOnly(contents, permission, details)));
  session.defaultSession.setPermissionCheckHandler((contents, permission, _, details) => audioOnly(contents, permission, details));

  const tray = new Tray(ICON);
  tray.setToolTip('ข้าวหอม');
  tray.on('click', () => (win?.isVisible() ? hideWindow() : showWindow('compact')));
  // Only the installed app: the portable one runs from a temporary folder, and from source it is install-startup.ps1.
  const canAutostart = app.isPackaged && !process.env.PORTABLE_EXECUTABLE_FILE;
  const startup = { args: ['--hidden'] };
  function refreshTray() {
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'เรียกข้าวหอม', click: () => showWindow('compact') },
      { label: 'เปิดหน้าต่างเต็ม', click: () => showWindow('full') },
      { label: 'คุยแบบไม่ต้องกด', type: 'checkbox', checked: getDevice().voice.handsFree, click: (item) => toggleHandsFree(item.checked) },
      { type: 'separator' },
      { label: 'บรีฟตอนนี้', click: runBriefing },
      { type: 'separator' },
      ...(canAutostart ? [{ label: 'เปิดพร้อม Windows', type: 'checkbox', checked: app.getLoginItemSettings(startup).openAtLogin, click: (item) => app.setLoginItemSettings({ ...startup, openAtLogin: item.checked }) }] : []),
      { label: 'ออก', click: () => app.quit() },
    ]));
  }
  refreshTray();

  app.on('second-instance', () => showWindow('compact'));
  app.on('window-all-closed', () => {}); // stay resident in the tray
  app.on('before-quit', () => { quitting = true; hook.stop(); discord.stop(); });
  app.on('will-quit', () => link?.close());
  // Windows can drop low-level hooks across sleep or lock; reinstalling also puts ours back in front of other apps'.
  for (const event of ['resume', 'unlock-screen']) powerMonitor.on(event, () => void hook.start());

  setInterval(() => {
    const away = powerMonitor.getSystemIdleTime() > 300 && !win?.isVisible() && (!voiceBusy || getDevice().voice.handsFree);
    if (update && canUpdateQuietly && away) { try { installUpdate(); } catch (err) { log.warn('update', { error: err.message }); update = null; } }
  }, 60_000);
  setInterval(() => checkUpdate().catch((err) => log.warn('update', { error: err.message })), 6 * 3600_000);

  await hook.start();
  openLink();
  if (!process.argv.some((a) => ['--hidden', '--updated'].includes(a))) showWindow('compact');
  else if (getDevice().voice.handsFree) createWindow(); // hands-free listens from the hidden window
  log.info('app.started', { version: VERSION, server: getDevice().url, configErrors: configs.errors, hook: hook.status.hook });

  if (process.env.KHAWHOM_SMOKE) {
    const { run } = await import(pathToFileURL(process.env.KHAWHOM_SMOKE_SCRIPT).href);
    await run({ app, getWindow: () => win, showWindow, hideWindow, local, remote, hook, getLink: () => link });
  }
}
