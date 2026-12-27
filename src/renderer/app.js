import { $, call, h } from './dom.js';
import { panels } from './panels.js';
import { Voice } from './voice.js';

let state = await call('state');
let turnEl = null;
let liveTurn = 0; // events from an interrupted turn carry an older number and are dropped
let liveSpoken = false;
let phase = 'idle'; // idle | transcribing | thinking, what the main process is doing for us
let panel = null;

const voice = new Voice({
  getSettings: () => state.configs.app.voice,
  onUtterance: (wav) => { phase = 'transcribing'; refresh(); void call('utterance', wav); },
  onBargeIn: () => { phase = 'idle'; void call('stop'); },
  onNoSpeech: (deadMic) => flash(deadMic ? `ไมค์ "${deadMic}" ไม่มีสัญญาณเลย เลือกไมค์อื่นในตั้งค่า` : 'ไม่ได้ยินเสียง ลองพูดใกล้ไมค์หรือเช็กไมค์ในตั้งค่า'),
  onChange: () => refresh(),
  onError: (err) => flash(err.name === 'NotAllowedError' ? 'Windows ไม่อนุญาตให้ใช้ไมค์ เปิดที่ การตั้งค่า > ความเป็นส่วนตัว > ไมโครโฟน' : `เสียงมีปัญหา: ${err.message}`),
});

// --- status line and grains -------------------------------------------------------------------------------------

const LABELS = { idle: 'พร้อมคุย', listening: 'กำลังฟัง', recording: 'ได้ยินแล้ว พูดต่อได้เลย', transcribing: 'กำลังถอดเสียง', thinking: 'กำลังคิด', speaking: 'กำลังพูด' };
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
  $('#handsfree').setAttribute('aria-pressed', String(state.configs.app.voice.handsFree));
  const busy = now !== 'idle';
  if (busy !== wasBusy) { wasBusy = busy; void call('busy', busy); if (busy) requestAnimationFrame(animate); else draw(); }
}

const canvas = $('#grains');
const ctx = canvas.getContext('2d');
const levels = new Array(21).fill(0);
const still = matchMedia('(prefers-reduced-motion: reduce)');

function draw(time = 0) {
  const { width, height } = canvas;
  const now = currentState();
  const idle = now === 'idle';
  if (idle) levels.fill(0);
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = idle ? '#6a6a6a' : '#f1f1f1';
  const middle = (levels.length - 1) / 2;
  levels.forEach((level, i) => {
    const edge = 1 - Math.abs(i - middle) / (middle + 1.5);
    const breathe = (now === 'thinking' || now === 'transcribing') && !still.matches ? (Math.sin(time / 180 - i * 0.55) + 1) / 2 : 0;
    const half = 4 + edge * 5 + Math.max(level, breathe * 0.45) * edge * (height / 2 - 10);
    ctx.beginPath();
    ctx.ellipse(6 + i * ((width - 12) / (levels.length - 1)), height / 2, 3.1, half, 0, 0, Math.PI * 2);
    ctx.fill();
  });
}

function animate(time) {
  // Newest level enters in the middle and travels outwards.
  const level = voice.currentLevel();
  const middle = (levels.length - 1) / 2;
  for (let i = 0; i < middle; i++) { levels[i] = levels[i + 1]; levels[levels.length - 1 - i] = levels[levels.length - 2 - i]; }
  levels[middle] = levels[middle] * 0.55 + level * 0.45;
  draw(time);
  if (currentState() !== 'idle') requestAnimationFrame(animate);
}

// --- conversation -------------------------------------------------------------------------------------------------

function newTurn(text) {
  turnEl = h('article', { class: 'turn' }, text && h('p', { class: 'user' }, text), h('div', { class: 'steps' }), h('p', { class: 'reply' }));
  $('#log').append(turnEl);
  while ($('#log').childElementCount > 100) $('#log').firstElementChild.remove();
}
const part = (name) => turnEl.querySelector(`.${name}`);
const scrollDown = () => { const m = $('main'); if (!panel) m.scrollTop = m.scrollHeight; };

function showError(text) {
  phase = 'idle';
  if (!turnEl) newTurn('');
  turnEl.append(h('p', { class: 'error', role: 'alert' }, text));
}

function confirmCard({ id, tool, args, preview, destructive }) {
  if (document.getElementById(`confirm-${id}`)) return;
  const answer = (ok) => { void call('confirm', { id, ok }); };
  $('#confirms').append(h('div', { class: 'card', id: `confirm-${id}`, role: 'alertdialog', 'aria-label': 'ขออนุญาตใช้เครื่องมือ' },
    h('p', {}, destructive ? 'ข้าวหอมจะแก้หรือลบข้อมูลนี้' : 'ข้าวหอมขอใช้เครื่องมือนี้', h('br'), h('strong', {}, tool)),
    h('pre', {}, preview ?? JSON.stringify(args, null, 2)),
    h('div', { class: 'row' }, h('button', { type: 'button', class: 'primary', onclick: () => answer(true) }, destructive ? 'แก้หรือลบเลย' : 'อนุญาตครั้งนี้'), h('button', { type: 'button', onclick: () => answer(false) }, 'ไม่ทำ'))));
}

const events = {
  mode: ({ mode }) => { state.mode = mode; document.body.dataset.mode = mode; if (mode === 'compact') openPanel(null); fit(); },
  heard: ({ text }) => { if (!text) { phase = 'idle'; flash('ไม่ได้ยินชัด ลองพูดอีกครั้ง'); } },
  turn: ({ turn, text, spoken }) => { liveTurn = turn; liveSpoken = spoken; phase = 'thinking'; newTurn(text); openPanel(null); },
  delta: ({ text }) => { part('reply').textContent += text; },
  reset: () => { part('reply').textContent = ''; voice.stopPlayback(); },
  segment: () => { const r = part('reply'); if (r.textContent) r.textContent += '\n'; },
  audio: ({ audio }) => { phase = 'idle'; voice.enqueue(audio); },
  answer: ({ label, isFallback, fallbacks }) => {
    if (!liveSpoken) phase = 'idle'; // a spoken answer is still being synthesised
    if (!state.configs.app.ui.showProvider) return;
    const why = fallbacks.map((f) => `${f.label} ครั้งที่ ${f.try}: ${f.error}`);
    if (!why.length) why.push(isFallback ? 'ตัวหลักพักอยู่หลังพลาดก่อนหน้านี้' : 'ตัวหลักตอบได้เลย');
    turnEl.append(h('details', {}, h('summary', {}, isFallback ? `${label} (ตัวสำรอง)` : label), why.map((text) => h('p', {}, text))));
  },
  done: () => { phase = 'idle'; },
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
  briefing: ({ report }) => flash(report.errors.length ? `บรีฟจบแบบมีปัญหา: ${report.errors[0]}` : 'บรีฟเสร็จแล้ว'),
  changed: async ({ what }) => {
    await reload();
    // Redrawing a form someone is typing in would throw their edits away.
    if (panel && { skills: ['skills'], mcp: ['tools'], discord: ['briefing'] }[what]?.includes(panel) && !$('#panel').contains(document.activeElement)) void openPanel(panel);
  },
  'key-test': ({ event }) => document.dispatchEvent(new CustomEvent('key-test', { detail: event })),
  action: ({ action }) => ({
    listen: () => listen('once'),
    'ptt-start': () => listen('ptt'),
    'ptt-end': () => { if (voice.mode === 'ptt') { voice.stop({ send: true }); resumeHandsFree(); } },
    stop: () => { voice.stopPlayback(); if (voice.mode === 'once') voice.stop(); },
  })[action]?.(),
};

window.kh.onEvent((event) => {
  if (event.turn && event.type !== 'turn' && event.turn !== liveTurn) return;
  events[event.type]?.(event);
  refresh();
  if (['turn', 'delta', 'answer', 'error', 'trace'].includes(event.type)) scrollDown();
});

async function reload() {
  const before = state.configs.app.voice;
  state = await call('state');
  const { handsFree, inputDevice } = state.configs.app.voice;
  if (handsFree !== before.handsFree || (handsFree && inputDevice !== before.inputDevice)) {
    if (handsFree) void voice.start('handsfree'); else if (voice.mode === 'handsfree') voice.stop();
  }
  const problems = Object.entries(state.configErrors);
  $('#alerts').replaceChildren(...problems.map(([name, text]) => h('p', { class: 'problem' }, name === 'dataDir' ? text : `config/${name}.json มีปัญหา ใช้ค่าตัวอย่างไปก่อน: ${text}`)));
  refresh();
}

// --- controls -----------------------------------------------------------------------------------------------------

function interrupt() {
  if (voice.playing) voice.stopPlayback();
  if (phase !== 'idle') { phase = 'idle'; }
  void call('stop');
}

function listen(mode) {
  interrupt();
  if (mode === 'once' && voice.mode === 'handsfree') { refresh(); return; } // already listening
  void voice.start(mode);
}

const resumeHandsFree = () => { if (state.configs.app.voice.handsFree && voice.mode === 'off') void voice.start('handsfree'); };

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
  void call('send', text);
});
$('#stop').addEventListener('click', interrupt);
$('#handsfree').addEventListener('click', () => void call('toggleHandsFree', !state.configs.app.voice.handsFree));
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
  h('button', { type: 'button', onclick: () => openPanel(null) }, 'สนทนา'),
  ...Object.entries(panels).map(([id, p]) => h('button', { type: 'button', 'data-id': id, onclick: () => openPanel(id) }, p.title)),
);

async function openPanel(id) {
  if (panel === 'shortcuts' && id !== 'shortcuts') void call('keyTest', false);
  panel = id;
  for (const b of nav.children) { if ((b.dataset.id ?? null) === id) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); }
  if (id) document.body.dataset.panel = id; else delete document.body.dataset.panel;
  $('#chat').hidden = !!id;
  const el = $('#panel');
  el.hidden = !id;
  if (!id) { el.replaceChildren(); return; }
  await reload();
  const content = await panels[id].render({ state, voice, again: () => openPanel(id) });
  if (panel === id) el.replaceChildren(h('h2', {}, panels[id].title), ...content.filter(Boolean));
}

// The compact window grows with the answer.
function fit() {
  if (state.mode !== 'compact') return;
  const heights = ['header', '#alerts', '#log', '#confirms', '#composer'].map((s) => $(s).getBoundingClientRect().height);
  void call('fit', Math.ceil(heights.reduce((a, b) => a + b, 2)) + 1); // whole pixels, or display scaling leaves a scrollbar
}
const observer = new ResizeObserver(() => fit());
for (const s of ['#alerts', '#log', '#confirms']) observer.observe($(s));

document.body.dataset.mode = state.mode;
state.confirms.forEach(confirmCard);
openPanel(null);
await reload();
if (state.configs.app.voice.handsFree) void voice.start('handsfree');
await call('ready');
$('#text').focus();
