import { action, call, field, group, h, input, $ } from './dom.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Shown while there is no server to talk to. Resolves with the state once there is one. */
export async function connect(state) {
  const { connection } = state;
  document.body.dataset.offline = '';
  document.body.dataset.platform = state.platform;
  $('#status').textContent = 'ยังไม่ได้ต่อเซิร์ฟเวอร์';
  $('#hide').onclick = () => void call('hide');
  const problem = h('p', { class: 'problem', role: 'alert' });
  let { url = '' } = connection;
  let code = '';
  const pair = action('จับคู่', () => call('connect', { url, code }), { class: 'primary' });
  const form = [
    field('ที่อยู่เซิร์ฟเวอร์ (ชื่อหรือ IP ใน Tailscale หรือ Wi-Fi บ้าน)', input(url, (v) => { url = v; }, { placeholder: 'เช่น my-server หรือ 100.64.0.5', autocapitalize: 'none', spellcheck: false })),
    field('โค้ดจับคู่ 8 หลัก', input('', (v) => { code = v; }, { inputMode: 'numeric', autocomplete: 'one-time-code', maxLength: 9, onkeydown: (e) => { if (e.key === 'Enter') { e.target.blur(); pair.click(); } } })),
    h('div', { class: 'row' }, pair),
    h('p', { class: 'note' }, 'ดูโค้ดได้จากหน้า อุปกรณ์ ในเครื่องที่จับคู่แล้ว หรือสั่งที่เซิร์ฟเวอร์: docker compose exec server npm run -s pair'),
  ];
  const panel = $('#panel');
  panel.hidden = false;
  panel.replaceChildren(group(null, problem, ...(connection.paired
    ? [h('details', { open: connection.status === 'refused' }, h('summary', {}, 'จับคู่ใหม่หรือเปลี่ยนเซิร์ฟเวอร์'), h('div', { class: 'group' }, form))] : form)));
  const fit = () => {
    if (document.body.dataset.mode === 'compact') void call('fit', Math.ceil($('header').getBoundingClientRect().height + panel.getBoundingClientRect().height) + 1);
  };
  const observer = new ResizeObserver(fit);
  observer.observe(panel);
  for (;;) {
    document.body.dataset.mode = state.mode;
    problem.textContent = state.connection.error ?? '';
    fit();
    if (state.configs) break;
    await wait(1000);
    state = await call('state');
  }
  observer.disconnect();
  $('#hide').onclick = null;
  panel.replaceChildren();
  delete document.body.dataset.offline;
  return state;
}
