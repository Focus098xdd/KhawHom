// Text always goes through textContent, so model, web and MCP output can never become markup.
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k in el) el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

/** An icon from the sheet in index.html. */
export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = `<use href="#i-${name}"/>`;
  return svg;
}

export const $ = (selector) => document.querySelector(selector);
if (!window.kh) await import('./phone.js'); // Windows sets it in preload.cjs
export const call = (name, arg) => window.kh.call(name, arg);

/** Runs a click action with the button disabled, and shows any error next to it. */
export function action(label, run, props = {}) {
  const button = h('button', { type: 'button', ...props }, label);
  button.addEventListener('click', async () => {
    button.disabled = true;
    button.parentElement?.querySelector(':scope > .problem')?.remove();
    try { await run(button); } catch (err) { button.after(h('p', { class: 'problem', role: 'alert' }, err.message)); } finally { button.disabled = false; }
  });
  return button;
}

/** Delete button that needs a second press. */
export function dangerous(label, run) {
  let armed;
  const button = action(label, async () => {
    if (!armed) {
      button.textContent = `ยืนยัน${label}`;
      armed = setTimeout(() => { armed = null; button.textContent = label; }, 3000);
      return;
    }
    clearTimeout(armed);
    armed = null;
    button.textContent = label;
    await run();
  }, { class: 'quiet danger' });
  return button;
}

export const field = (label, input) => h('label', { class: 'field' }, h('span', {}, label), input);
export const check = (label, checked, onchange) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked, onchange: (e) => onchange(e.target.checked) }), label);
export const select = (options, value, onchange) => h('select', { onchange: (e) => onchange(e.target.value) }, options.map(([v, text]) => h('option', { value: v, selected: v === value }, text)));
export const input = (value, onchange, props = {}) => h('input', { value: value ?? '', onchange: (e) => onchange(e.target.value.trim()), ...props });
export const group = (title, ...children) => h('div', { class: 'group' }, title && h('h3', {}, title), children);
