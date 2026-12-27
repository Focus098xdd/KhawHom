import { h } from './dom.js';

const base = new CSSStyleSheet();
base.replaceSync(await (await fetch('widget.css')).text());

// Own HTML is for looking at: no scripts, nothing to click, nothing that opens over the app.
const SAFE = {
  removeElements: ['a', 'audio', 'base', 'button', 'details', 'dialog', 'form', 'input', 'link', 'meta', 'select', 'template', 'textarea', 'video'],
  removeAttributes: ['autofocus', 'contenteditable', 'popover', 'slot', 'tabindex'],
};

const show = (v) => (typeof v === 'number' ? v.toLocaleString('en-US', { maximumFractionDigits: Math.abs(v) < 1 ? 6 : 2 }) : v === true ? 'ใช่' : v === false ? 'ไม่ใช่' : String(v ?? ''));
const clock = (at) => new Date(at).toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' });
const percent = ({ value, min, max, unit }) => (typeof value !== 'number' ? 0 : min < max ? Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100)) : unit === '%' ? value : 0);

function chart(points) {
  const low = Math.min(...points);
  const span = Math.max(...points) - low || 1;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
  for (const [k, v] of Object.entries({ class: 'chart', viewBox: '0 0 100 40', preserveAspectRatio: 'none', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
  for (const [k, v] of Object.entries({ 'vector-effect': 'non-scaling-stroke', 'stroke-width': 2, points: points.map((p, i) => `${(i / (points.length - 1)) * 100},${38 - ((p - low) / span) * 36}`).join(' ') })) line.setAttribute(k, v);
  svg.append(line);
  return svg;
}

const standard = (w) => [
  h('div', { class: 'head' }, h('span', { title: w.title }, w.title), w.at !== null && !w.system && h('time', {}, clock(w.at))),
  w.at === null ? !w.error && h('p', { class: 'note' }, 'รอข้อมูล')
    : Array.isArray(w.value) ? h('dl', { class: w.error ? 'stale' : '' }, w.value.map((r) => h('div', {}, r.label !== '' && h('dt', {}, r.label), h('dd', {}, show(r.value), w.unit && ` ${w.unit}`))))
      : h('b', { class: w.error ? 'stale' : '' }, show(w.value), w.unit && h('small', {}, ` ${w.unit}`)),
  w.view === 'chart' && w.history.length > 1 && chart(w.history),
  w.view === 'bar' && w.at !== null && h('div', { class: 'bar' }),
  w.error && h('p', { class: 'problem' }, w.error),
].filter(Boolean);

/** Puts the user's HTML in once and returns a function that fills its {{names}}, so CSS transitions keep running between updates. */
function custom(root, html) {
  root.setHTML(html, { sanitizer: SAFE });
  const css = [...root.querySelectorAll('style')].map((s) => { s.remove(); return s.textContent; }).join('\n');
  const slots = [];
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  while (walk.nextNode()) {
    const node = walk.currentNode;
    if (node.nodeType === Node.TEXT_NODE) { if (node.data.includes('{{')) { const text = node.data; slots.push((fill) => { node.data = fill(text); }); } continue; }
    for (const { name, value } of [...node.attributes]) {
      if (name === 'style') slots.push((fill) => { node.style.cssText = fill(value); }); // the page's rules block style="" in markup, not here
      else if (value.includes('{{')) slots.push((fill) => node.setAttribute(name, fill(value)));
    }
  }
  const problem = h('p', { class: 'problem', hidden: true });
  root.append(problem);
  return { css, update: (w) => {
    const known = { ...w.fields, value: show(w.value), unit: w.unit ?? '', title: w.title, time: w.at === null ? '' : clock(w.at) };
    const fill = (text) => text.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_, name) => (w.at === null ? '–' : show(known[name])));
    for (const slot of slots) slot(fill);
    problem.textContent = w.error ?? '';
    problem.hidden = !w.error;
  } };
}

export function tile(w) {
  // The user's CSS can restyle and move the card, but not the box around it, which clips.
  const card = h('div');
  const el = h('section', { class: 'widget', 'aria-label': w.title }, card);
  const root = card.attachShadow({ mode: 'open' });
  const own = new CSSStyleSheet();
  const made = w.html && root.setHTML ? custom(root, w.html) : { css: '', update: (next) => root.replaceChildren(...standard(next)) };
  own.replaceSync(`${made.css}\n${w.css ?? ''}`);
  root.adoptedStyleSheets = [base, own];
  el.update = (next) => {
    card.style.setProperty('--value', typeof next.value === 'number' ? next.value : 0);
    card.style.setProperty('--percent', percent(next));
    made.update(next);
  };
  el.update(w);
  return el;
}

const tiles = new Map();
/** The tiles for these widgets, reusing the ones already on screen. */
export function drawTiles(items) {
  const now = items.map((w) => {
    const key = JSON.stringify([w.title, w.html, w.css]);
    const old = tiles.get(key);
    old?.update(w);
    return [key, old ?? tile(w)];
  });
  tiles.clear();
  for (const [key, el] of now) tiles.set(key, el);
  return now.map(([, el]) => el);
}
