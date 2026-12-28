// What the Windows app's main process does for the page, done here for Android. `Android` is the native side (Bridge.kt).
import { Link, pageUrl, pair } from './link.js';

const native = window.Android;
const overlay = location.search === '?overlay';
const read = () => ({
  voice: { handsFree: false, bargeIn: true, inputDevice: '', outputDevice: '', vad: { marginDb: 12, minDb: -50, silenceMs: 900, bargeInBoostDb: 10 } },
  ...JSON.parse(localStorage.getItem('device') ?? '{}'),
});
let device = read(); // { url, token, voice }, private to this app
const listeners = [];
const emit = (event) => listeners.forEach((listener) => listener(event));
const save = (patch) => {
  device = { ...read(), ...patch };
  localStorage.setItem('device', JSON.stringify(device));
};
const setVoice = (patch) => { save({ voice: { ...device.voice, ...patch } }); emit({ type: 'changed', what: 'config' }); };

let update = null; // { version } once a newer one is out
const checkUpdate = async () => {
  update = await remote('update', { kind: 'android', version: native.version() });
  if (update) emit({ type: 'changed', what: 'update' });
  return update;
};

let link = null;
function open() {
  link?.close();
  link = device.token ? new Link({ url: device.url, token: device.token, onEvent: emit, onStatus: (status, error) => { emit({ type: 'connection', status, error }); if (status === 'on') checkUpdate().catch(() => {}); } }) : null;
  link?.open();
}
const remote = async (name, arg) => { if (!link) throw new Error('ยังไม่ได้จับคู่กับเซิร์ฟเวอร์'); return link.call(name, arg); };

const local = {
  state: async () => {
    const server = await remote('state').catch(() => null);
    return {
      ...server, platform: 'android', mode: overlay ? 'compact' : 'full', device: { voice: device.voice }, assistant: native.isAssistant(), version: native.version(), update,
      connection: { status: link?.status ?? 'off', error: link?.error, url: device.url ?? '', paired: !!device.token },
    };
  },
  connect: async ({ url, code }) => { save({ url, token: await pair({ url, code, name: native.deviceName(), platform: 'android' }) }); open(); },
  disconnect: () => { save({ token: undefined }); location.reload(); },
  ready: () => { if (overlay) emit({ type: 'action', action: 'listen' }); },
  busy: (on) => native.busy(on),
  fit: (height) => native.fit(height),
  hide: () => native.hide(),
  setMode: () => native.openApp(),
  setVoice,
  toggleHandsFree: (handsFree) => setVoice({ handsFree }),
  openExcel: async () => { const { name, data } = await remote('excel'); native.openFile(name, data); },
  openPage: (id) => { if (overlay) native.hide(); native.openPage(pageUrl(device.url, id)); },
  checkUpdate,
  installUpdate: async () => { const { url, sha256 } = await remote('updateFile', 'android'); native.installUpdate(url, sha256); },
  assistantSettings: () => native.assistantSettings(),
};

window.kh = {
  call: async (name, arg) => (Object.hasOwn(local, name) ? local[name](arg) : remote(name, arg)),
  onEvent: (listener) => { listeners.push(listener); },
};
// The app and the overlay are two pages of one device. Whichever is on screen holds the connection.
window.khShown = () => {
  device = read();
  open();
  if (overlay) emit({ type: 'action', action: 'listen' });
};
window.khHidden = () => { emit({ type: 'action', action: 'sleep' }); link?.close(); };
open();
