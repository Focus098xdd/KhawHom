import { $, action, call, h, icon } from './dom.js';
import { panels } from './panels.js';
import { Voice } from './voice.js';
import { drawTiles } from './widgets.js';

let state = await call('state');
if (!state.configs) state = await (await import('./connect.js')).connect(state);
let online = true;
let turnEl = null;
let liveTurn = 0; // events from an interrupted turn carry an older number and are dropped
let liveSpoken = false;
let phase = 'idle'; // idle | transcribing | thinking, what the server is doing for us
let resumed = false; // this page opened in the middle of an answer
let panel = null;

const base64 = (bytes) => { let text = ''; for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192)); return btoa(text); };
const request = (name, arg) => { call(name, arg).catch((err) => { showError(err.message); refresh(); }); };

const voice = new Voice({
  getSettings: () => state.device.voice,
  onUtterance: (wav) => { phase = 'transcribing'; refresh(); request('utterance', base64(wav)); },
  onBargeIn: () => { phase = 'idle'; request('stop'); },
  onNoSpeech: (deadMic) => flash(deadMic ? `ไมค์ "${deadMic}" ไม่มีสัญญาณเลย เลือกไมค์อื่นในหน้าเสียง` : 'ไม่ได้ยินเสียง ลองพูดใกล้ไมค์หรือเช็กไมค์ในหน้าเสียง'),
  onChange: () => refresh(),
  onError: (err) => flash(err.name === 'NotAllowedError' ? `${state.platform === 'windows' ? 'Windows' : 'Android'} ไม่อนุญาตให้ใช้ไมค์ เปิดที่การตั้งค่าของเครื่อง > ความเป็นส่วนตัว > ไมโครโฟน` : `เสียงมีปัญหา: ${err.message}`),
});

// --- status line and strip chart -------------------------------------------------------------------------------------

const LABELS = { idle: 'พร้อมคุย', listening: 'กำลังฟัง', recording: 'ได้ยินแล้ว พูดต่อได้เลย', transcribing: 'กำลังถอดเสียง', thinking: 'กำลังคิด', speaking: 'กำลังพูด', offline: 'กำลังต่อเซิร์ฟเวอร์' };
let flashText = '';
let flashTimer;

function flash(text) {
  flashText = text;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { flashText = ''; refresh(); }, 6000);
  refresh();
}

function currentState() {
  if (voice.recording) return 'recording';
  if (voice.playing) return 'speaking';
  if (!online) return 'offline';
  if (phase !== 'idle') return phase;
  return voice.mode === 'off' ? 'idle' : 'listening';
}

let wasBusy = null;
function refresh() {
  const now = currentState();
  document.body.dataset.state = now;
  $('#status').textContent = flashText || LABELS[now];
  const active = now === 'thinking' || now === 'speaking' || now === 'transcribing';
  $('#stop').hidden = !active;
  $('#send').hidden = active;
  $('#handsfree').setAttribute('aria-pressed', String(state.device.voice.handsFree));
  const busy = now !== 'idle' && now !== 'offline';
  if (busy !== wasBusy) { wasBusy = busy; void call('busy', busy); if (busy) startAnimation(); }
}

// The voice as moving bars: orange while you speak, white while ข้าวหอม does, small dots while it works.
const canvas = $('#strip');
const ctx = canvas.getContext('2d');
const MARK_MS = 70;
const MARK_PX = 5;
const marks = []; // newest first: { who: 'you' | 'khawhom' | 'work', level }
const still = matchMedia('(prefers-reduced-motion: reduce)');
let markedAt = 0;
let animating = false;
let shown = true; // the PC's window keeps running while hidden, for hands-free

let drawn = '';
const picture = () => marks.map(({ who, level }) => who + Math.max(3, Math.round(level * canvas.clientHeight))).join();
const startAnimation = () => { if (!animating) { animating = true; requestAnimationFrame(animate); } };

function draw(shift = 0) {
  const { width, height } = canvas;
  const px = devicePixelRatio;
  const live = voice.mode !== 'off';
  ctx.clearRect(0, 0, width, height);
  marks.forEach(({ who, level }, i) => {
    const size = who === 'work' ? 3 * px : Math.max(3 * px, level * height);
    ctx.fillStyle = who === 'you' && live ? '#ff9f0a' : who === 'work' ? '#ebebf5a6' : '#ffffff';
    ctx.beginPath();
    ctx.roundRect(width - (i + 1 + shift) * MARK_PX * px, (height - size) / 2, 3 * px, size, 1.5 * px);
    ctx.fill();
  });
}

function animate(time) {
  const now = currentState();
  if (!shown || now === 'idle' || now === 'offline') { animating = false; draw(); return; }
  const who = voice.playing ? 'khawhom' : voice.mode !== 'off' ? 'you' : 'work';
  const level = voice.currentLevel();
  const next = time - markedAt >= MARK_MS;
  if (next) {
    markedAt = time;
    marks.unshift({ who, level });
    marks.length = Math.min(marks.length, Math.ceil(canvas.clientWidth / MARK_PX) + 1);
  } else if (marks[0]) marks[0].level = Math.max(marks[0].level, level);
  if (now !== 'listening') draw(still.matches ? 0 : (time - markedAt) / MARK_MS);
  else if (next && picture() !== drawn) { drawn = picture(); draw(); } // hands-free may wait like this all day, and each redraw repaints the glass too
  requestAnimationFrame(animate);
}

new ResizeObserver(() => {
  canvas.width = Math.round(canvas.clientWidth * devicePixelRatio);
  canvas.height = Math.round(canvas.clientHeight * devicePixelRatio);
  draw();
}).observe(canvas);

// --- conversation -------------------------------------------------------------------------------------------------

function newTurn(text) {
  turnEl = h('article', { class: 'turn' }, text && h('p', { class: 'user' }, text), h('div', { class: 'steps' }), h('p', { class: 'reply' }));
  $('#log').append(turnEl);
  while ($('#log').childElementCount > 100) $('#log').firstElementChild.remove();
}
// What was said before this page opened, or while it was away.
function drawTurns() {
  const { turns, live } = state;
  if (phase !== 'thinking' && !live && $('#log').querySelectorAll('.turn').length >= turns.length && (!turns.length || part('user')?.textContent === turns.at(-1).user)) return;
  if (phase === 'thinking') phase = 'idle';
  $('#log').replaceChildren();
  turnEl = null;
  for (const { user, reply } of turns) { newTurn(user); part('reply').textContent = reply; }
  if (live) { ({ turn: liveTurn, spoken: liveSpoken } = live); newTurn(live.text); phase = 'thinking'; resumed = true; }
  scrollDown();
}
const part = (name) => turnEl?.querySelector(`.${name}`);
const scrollDown = () => { const m = $('main'); if (!panel) m.scrollTop = m.scrollHeight; };

function showError(text) {
  phase = 'idle';
  if (!turnEl) newTurn('');
  turnEl.append(h('p', { class: 'error', role: 'alert' }, text));
}

function confirmCard({ id, tool, args, preview, destructive }) {
  if (document.getElementById(`confirm-${id}`)) return;
  const answer = (ok) => request('confirm', { id, ok });
  $('#confirms').append(h('div', { class: 'card', id: `confirm-${id}`, role: 'alertdialog', 'aria-label': 'ขออนุญาตใช้เครื่องมือ' },
    h('p', {}, destructive ? 'ข้าวหอมจะแก้หรือลบข้อมูลนี้' : 'ข้าวหอมขอใช้เครื่องมือนี้', h('br'), h('strong', {}, tool)),
    h('pre', {}, preview ?? JSON.stringify(args, null, 2)),
    h('div', { class: 'row' }, h('button', { type: 'button', class: destructive ? 'primary danger' : 'primary', onclick: () => answer(true) }, destructive ? 'แก้หรือลบเลย' : 'อนุญาตครั้งนี้'), h('button', { type: 'button', onclick: () => answer(false) }, 'ไม่ทำ'))));
}

const events = {
  connection: async ({ status }) => {
    online = status === 'on';
    if (status === 'refused') { void call('disconnect'); return; } // starts over at the pairing form
    if (!online) return;
    await reload();
    $('#confirms').replaceChildren();
    state.confirms.forEach(confirmCard);
    drawTurns();
    refresh();
    resumeHandsFree();
  },
  visible: ({ on }) => { shown = on; if (on && wasBusy) startAnimation(); },
  mode: ({ mode }) => { state.mode = mode; document.body.dataset.mode = mode; if (mode === 'compact') openPanel(null); fit(); },
  heard: ({ text }) => { if (!text) { phase = 'idle'; flash('ไม่ได้ยินชัด ลองพูดอีกครั้ง'); } },
  turn: ({ turn, text, spoken }) => { liveTurn = turn; liveSpoken = spoken; resumed = false; phase = 'thinking'; newTurn(text); openPanel(null); },
  delta: ({ text }) => { part('reply').textContent += text; },
  reset: () => { part('reply').textContent = ''; voice.stopPlayback(); },
  segment: () => { const r = part('reply'); if (r.textContent) r.textContent += '\n'; },
  audio: ({ audio }) => { phase = 'idle'; voice.enqueue(audio); },
  answer: ({ text, label, isFallback, fallbacks }) => {
    if (resumed) part('reply').textContent = text;
    if (!liveSpoken) phase = 'idle'; // a spoken answer is still being synthesised
    if (!state.configs.app.ui.showProvider) return;
    const why = fallbacks.map((f) => `${f.label} ครั้งที่ ${f.try}: ${f.error}`);
    if (!why.length) why.push(isFallback ? 'ตัวหลักพักอยู่หลังพลาดก่อนหน้านี้' : 'ตัวหลักตอบได้เลย');
    turnEl.append(h('details', {}, h('summary', {}, isFallback ? `${label} (ตัวสำรอง)` : label), why.map((text) => h('p', {}, text))));
  },
  done: () => { phase = 'idle'; },
  page: ({ id, title }) => { if (!turnEl) newTurn(''); turnEl.append(action(`เปิด ${title}`, () => call('openPage', id), { class: 'primary' })); },
  interrupted: () => { phase = 'idle'; turnEl.classList.add('stopped'); },
  notice: ({ text }) => flash(text),
  error: ({ text }) => showError(text),
  trace: ({ trace }) => {
    if (turnEl && phase === 'thinking') {
      const id = `trace-${trace.id}`;
      const text = { running: `${trace.tool} กำลังทำ`, ok: `${trace.tool} เสร็จใน ${trace.ms} ms`, denied: `${trace.tool} ไม่ได้รับอนุญาต`, error: `${trace.tool} ผิดพลาด` }[trace.status];
      const el = document.getElementById(id) ?? part('steps').appendChild(h('span', { id }));
      el.textContent = text;
      el.title = trace.result ?? '';
    }
    if (panel === 'tools' && trace.status !== 'running') void openPanel('tools');
  },
  confirm: confirmCard,
  'confirm-closed': ({ id }) => document.getElementById(`confirm-${id}`)?.remove(),
  changed: async ({ what }) => {
    await reload();
    // Redrawing a form someone is typing in would throw their edits away.
    if (panel && { skills: ['skills'], mcp: ['tools'], discord: ['briefing'], memory: ['memory'], widgets: ['widgets'], devices: ['devices'] }[what]?.includes(panel) && !$('#panel').contains(document.activeElement)) void openPanel(panel);
  },
  widgets: ({ items }) => { state.widgets = items; drawWidgets(); },
  'key-test': ({ event }) => document.dispatchEvent(new CustomEvent('key-test', { detail: event })),
  action: ({ action }) => ({
    listen: () => listen('once'),
    'ptt-start': () => listen('ptt'),
    'ptt-end': () => { if (voice.mode === 'ptt') { voice.stop({ send: true }); resumeHandsFree(); } },
    stop: () => { voice.stopPlayback(); if (voice.mode === 'once') voice.stop(); },
    briefing: () => request('briefing'),
    sleep: () => { voice.stop(); voice.stopPlayback(); },
  })[action]?.(),
};

window.kh.onEvent((event) => {
  if (event.turn && event.type !== 'turn' && event.turn !== liveTurn) return;
  events[event.type]?.(event);
  refresh();
  if (['turn', 'delta', 'answer', 'error', 'trace'].includes(event.type)) scrollDown();
});

async function reload() {
  const before = state.device.voice;
  const next = await call('state');
  if (!next.configs) return; // lost the server on the way; the next connection reloads
  state = next;
  const { handsFree, inputDevice } = state.device.voice;
  if (handsFree !== before.handsFree || (handsFree && inputDevice !== before.inputDevice)) {
    if (handsFree) void voice.start('handsfree'); else if (voice.mode === 'handsfree') voice.stop();
  }
  showState();
}

function showState() {
  const problems = Object.entries(state.configErrors);
  $('#alerts').replaceChildren(...problems.map(([name, text]) => h('p', { class: 'problem' }, `config/${name}.json มีปัญหา ใช้ค่าตัวอย่างไปก่อน: ${text}`)),
    ...(state.update ? [h('div', { class: 'row' }, h('span', { class: 'grow' }, `มีข้าวหอมรุ่น ${state.update.version}`), action('อัปเดต', () => call('installUpdate'), { class: 'primary' }))] : []));
  drawWidgets();
  refresh();
}

function drawWidgets() {
  $('#widgets').replaceChildren(...drawTiles(state.widgets), h('div', { class: 'manage' },
    !state.widgets.length && h('p', { class: 'note' }, 'บอกข้าวหอมว่าอยากเห็นข้อมูลอะไร เช่น "ทำวิดเจ็ตอุณหภูมิกรุงเทพ"'),
    h('button', { type: 'button', onclick: () => openPanel('widgets') }, state.widgets.length ? 'จัดการวิดเจ็ต' : 'เพิ่มวิดเจ็ต')));
}

// --- controls -----------------------------------------------------------------------------------------------------

function interrupt() {
  if (voice.playing) voice.stopPlayback();
  if (phase !== 'idle') { phase = 'idle'; }
  if (online) request('stop');
}

function listen(mode) {
  interrupt();
  if (mode === 'once' && voice.mode === 'handsfree') { refresh(); return; } // already listening
  void voice.start(mode);
}

const resumeHandsFree = () => { if (state.device.voice.handsFree && voice.mode === 'off') void voice.start('handsfree'); };

const mic = $('#mic');
let holdTimer = null;
let held = false;
mic.addEventListener('pointerdown', () => { held = false; holdTimer = setTimeout(() => { held = true; listen('ptt'); }, 250); });
for (const type of ['pointerup', 'pointerleave']) mic.addEventListener(type, () => {
  clearTimeout(holdTimer);
  if (held && voice.mode === 'ptt') { voice.stop({ send: true }); resumeHandsFree(); }
});
mic.addEventListener('click', () => {
  if (held) { held = false; return; }
  if (voice.mode === 'once') voice.stop({ send: true }); else listen('once');
});

$('#composer').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('#text').value.trim();
  if (!text) return;
  $('#text').value = '';
  if (voice.playing) voice.stopPlayback();
  request('send', text);
});
$('#stop').addEventListener('click', interrupt);
$('#handsfree').addEventListener('click', () => void call('toggleHandsFree', !state.device.voice.handsFree));
$('#expand').addEventListener('click', () => void call('setMode', state.mode === 'full' ? 'compact' : 'full'));
const hide = () => { if (voice.mode !== 'handsfree') voice.stop(); void call('hide'); };
$('#hide').addEventListener('click', hide);
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.defaultPrevented) return;
  if (currentState() === 'idle' || currentState() === 'listening') { if (state.mode === 'compact') hide(); } else interrupt();
});

// --- panels -------------------------------------------------------------------------------------------------------

const nav = $('nav');
nav.append(
  h('button', { type: 'button', onclick: () => openPanel(null) }, icon('chat'), 'สนทนา'),
  ...Object.entries(panels).filter(([id]) => id !== 'shortcuts' || state.shortcuts).map(([id, p]) => h('button', { type: 'button', 'data-id': id, onclick: () => openPanel(id) }, icon(p.icon), p.title)),
);

async function openPanel(id) {
  if (panel === 'shortcuts' && id !== 'shortcuts') void call('keyTest', false);
  panel = id;
  for (const b of nav.children) { if ((b.dataset.id ?? null) === id) { b.setAttribute('aria-current', 'page'); b.scrollIntoView({ block: 'nearest', inline: 'center' }); } else b.removeAttribute('aria-current'); }
  if (id) document.body.dataset.panel = id; else delete document.body.dataset.panel;
  $('#chat').hidden = !!id;
  const el = $('#panel');
  el.hidden = !id;
  if (!id) { el.replaceChildren(); return; }
  await reload();
  const content = await panels[id].render({ state, voice, again: () => openPanel(id) });
  if (panel === id) el.replaceChildren(h('h2', {}, panels[id].title), ...content.filter(Boolean));
}

window.khBack = () => { if (!panel) return false; void openPanel(null); return true; }; // Android's back button

// The chat runs under the controls, so it needs to know their height. The compact window also grows with the answer.
function fit() {
  const height = (s) => $(s).getBoundingClientRect().height;
  const bottom = height('#confirms') + height('#composer');
  document.body.style.setProperty('--bottom', `${bottom}px`);
  if (state.mode !== 'compact') return;
  void call('fit', Math.ceil(height('#widgets') + height('header') + height('#alerts') + height('#log') + bottom) + 1); // whole pixels, or display scaling leaves a scrollbar
}
const observer = new ResizeObserver(() => fit());
for (const s of ['#widgets', 'header', '#alerts', '#log', '#confirms', '#composer']) observer.observe($(s));

document.body.dataset.mode = state.mode;
document.body.dataset.platform = state.platform;
state.confirms.forEach(confirmCard);
openPanel(null);
showState();
drawTurns();
if (state.device.voice.handsFree) void voice.start('handsfree');
await call('ready');
if (state.platform === 'windows') $('#text').focus(); // on a phone it would open the keyboard
