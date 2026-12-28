// Runs inside the app when started by smoke-launch.js. Drives the real window and hook, against a real server.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Devices } from '../../server/src/devices.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error('หมดเวลารอ');
    await wait(50);
  }
}

// Two real VK_MEDIA_PLAY_PAUSE presses through the Windows input queue. A pair leaves music as it was.
const doubleTap = (gapMs) => new Promise((resolve, reject) => {
  const script = `Add-Type -Name K -Namespace W -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte k, byte s, uint f, System.UIntPtr e);';
    foreach ($i in 1,2) { [W.K]::keybd_event(0xB3,0,1,[UIntPtr]::Zero); Start-Sleep -Milliseconds 30; [W.K]::keybd_event(0xB3,0,3,[UIntPtr]::Zero); Start-Sleep -Milliseconds ${gapMs - 30} }`;
  execFile('powershell', ['-NoProfile', '-Command', script], { windowsHide: true, timeout: 20_000 }, (err) => (err ? reject(err) : resolve()));
});

export async function run({ app, getWindow, showWindow, hideWindow, local, remote, hook, getLink }) {
  const out = process.env.KHAWHOM_SMOKE;
  const checks = [];
  const test = async (name, job) => {
    try { checks.push({ name, ok: true, detail: (await job()) || '' }); } catch (err) { checks.push({ name, ok: false, detail: err.message }); }
  };
  const js = (code) => getWindow().webContents.executeJavaScript(code);
  const shot = async (name) => { await wait(350); fs.writeFileSync(path.join(out, `${name}.png`), (await getWindow().webContents.capturePage()).toPNG()); };
  const state = () => local.state();
  const ledger = () => remote('ledger', {});
  const memory = () => {
    const parts = app.getAppMetrics().map((p) => [p.name ?? p.type, Math.round((p.memory.privateBytes ?? p.memory.workingSetSize) / 1024)]);
    return `${parts.reduce((n, p) => n + p[1], 0)} MB = ${parts.map(([type, mb]) => `${type} ${mb}`).join(' + ')}`;
  };
  const consoleErrors = [];
  const watchConsole = () => getWindow().webContents.on('console-message', (e) => { if (e.level === 'error' || e.level === 'warning') consoleErrors.push(e.message); });
  watchConsole();

  await test('pairing: a wrong code says so, the right one opens the app', async () => {
    const pairWith = (code) => js(`(() => {
      const [address, digits] = document.querySelectorAll('#panel input');
      for (const [box, value] of [[address, '${process.env.KHAWHOM_SERVER}'], [digits, '${code}']]) { box.value = value; box.dispatchEvent(new Event('change')); }
      document.querySelector('#panel button').click();
    })()`);
    await until(() => js('document.querySelectorAll("#panel input").length === 2').catch(() => false));
    await shot('0-pair');
    await pairWith('1');
    await until(() => js('document.querySelector("#panel").textContent.includes("โค้ดไม่ถูกต้อง")'));
    await pairWith(new Devices(path.join(out, 'data')).newCode());
    await until(() => js('!!document.querySelector("nav button") && !("offline" in document.body.dataset)').catch(() => false));
    const token = fs.readFileSync(path.join(process.env.KHAWHOM_USER_DATA, 'server-token'), 'utf8');
    if (process.platform === 'win32' && !Buffer.from(token, 'base64').toString('latin1').startsWith('v1')) throw new Error('โทเคนไม่ได้เข้ารหัส');
    await wait(300);
    await shot('1-overlay');
  });
  if (!checks[0].ok) { fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify({ checks })); await shot('0-failed'); app.quit(); return; }
  // First, so the lists are read before anything has used the microphone, as on a fresh start.
  await test('choosing a microphone and speaker takes effect', async () => {
    showWindow('full');
    await js('document.querySelector(\'nav [data-id="sound"]\').click()');
    await until(() => js('document.querySelectorAll("#panel select").length === 2'));
    const lists = await js('[...document.querySelectorAll("#panel select")].map((s) => [...s.options].slice(1).map((o) => o.text))');
    if (await js('document.querySelector("#panel").scrollWidth > document.querySelector("#panel").clientWidth')) throw new Error('หน้าเสียงล้นขอบ');
    if (lists.some((l) => !l.length || l.includes('อุปกรณ์ไม่มีชื่อ'))) throw new Error(JSON.stringify(lists));
    const wanted = await js(`(() => {
      globalThis.used = {};
      const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async (c) => { const s = await open(c); used.mic = s.getAudioTracks()[0].label; return s; };
      const sink = AudioContext.prototype.setSinkId;
      AudioContext.prototype.setSinkId = async function (id) { await sink.call(this, id); used.speaker = this.sinkId; };
      return [...document.querySelectorAll('#panel select')].map((s) => { s.selectedIndex = s.options.length - 1; s.dispatchEvent(new Event('change')); return [s.value, s.selectedOptions[0].text]; });
    })()`);
    const saved = async () => { const v = (await state()).device.voice; return v.inputDevice === wanted[0][0] && v.outputDevice === wanted[1][0]; };
    await until(saved, 2000);
    await wait(200);
    await js('[...document.querySelectorAll("#panel button")].find((b) => b.textContent === "ลองฟังเสียง").click()');
    await until(() => js('used.speaker !== undefined'), 15_000);
    await js('document.querySelector("nav button").click(); document.querySelector("#mic").click()');
    await until(() => js('used.mic'), 5000);
    await js('document.querySelector("#stop").click(); document.querySelector("#mic").click()');
    const used = await js('used');
    if (used.mic !== wanted[0][1] || used.speaker !== wanted[1][0]) throw new Error(JSON.stringify({ wanted, used }));
    local.setVoice({ inputDevice: '', outputDevice: '' });
    showWindow('compact');
    await until(() => js('document.body.dataset.state === "idle"'));
    return `${lists[0].length} mics, ${lists[1].length} speakers; used "${wanted[0][1]}" and "${wanted[1][1]}"`;
  });
  await test('choosing a voice changes who speaks', async () => {
    showWindow('full');
    await js('document.querySelector(\'nav [data-id="sound"]\').click()');
    const id = 'edge/en-US-AvaMultilingualNeural';
    await until(() => js(`!!document.querySelector('#panel input[value="${id}"]')`));
    await js(`document.querySelector('#panel input[value="${id}"]').click()`);
    await until(async () => (await state()).voices.find((v) => v.selected).id === id, 2000);
    await js(`document.querySelector('#panel input[value="${id}"]').closest('li').querySelector('button').click()`);
    await until(() => js('document.body.dataset.state === "speaking"'), 12_000);
    await js('document.querySelector("#stop").click()');
    const { label } = await remote('testVoice');
    if (label !== id) throw new Error(label);
    showWindow('compact');
    await until(() => js('document.body.dataset.state === "idle"'));
    return label;
  });
  await test('chat falls back, runs a tool and shows who answered', async () => {
    await js(`document.querySelector('#text').value = 'จ่ายค่าข้าวมันไก่ 60'; document.querySelector('#composer').requestSubmit()`);
    const label = await until(() => js('document.querySelector(".turn details summary")?.textContent'));
    if (!label.includes('fake/test-model')) throw new Error(label);
    if ((await ledger()).expense !== 60) throw new Error('ledger ไม่ถูกบันทึก');
    if (!Buffer.from((await remote('excel')).data, 'base64').toString('latin1').startsWith('PK')) throw new Error('Excel เสีย');
    await shot('2-answer');
    return label;
  });
  await test('setting the current money and the primary wallet on the page', async () => {
    showWindow('full');
    await js('document.querySelector(\'nav [data-id="finance"]\').click()');
    await until(() => js('document.querySelectorAll("#panel input[type=radio]").length === 2'));
    await js(`(() => {
      const row = document.querySelectorAll('#panel input[type=radio]')[1].closest('.row');
      const money = row.querySelector('input[type=number]');
      money.value = '5000';
      money.dispatchEvent(new Event('change'));
      row.querySelector('button').click();
    })()`);
    await until(async () => (await ledger()).wallets[1].balance === 5000);
    await until(() => js('document.querySelectorAll("#panel input[type=number]")[1]?.value === "5000"'));
    await js('document.querySelectorAll("#panel input[type=radio]")[1].click()');
    await until(async () => (await ledger()).wallets[1].primary);
    await until(() => js('document.querySelectorAll("#panel input[type=radio]")[1]?.checked && [...document.querySelectorAll("#panel select")].at(-1).value === "2"'));
    if (await js('document.querySelector("#panel").scrollWidth > document.querySelector("#panel").clientWidth')) throw new Error('หน้าการเงินล้นขอบ');
    await remote('updateWallet', { wallet: '1', primary: true });
    showWindow('compact');
  });
  await test('homework is added, edited and ticked off on the page', async () => {
    showWindow('full');
    await js('document.querySelector(\'nav [data-id="notes"]\').click()');
    const press = (label, i = 0) => js(`[...document.querySelectorAll('#panel button')].filter((b) => b.textContent === '${label}')[${i}].click()`);
    const fill = (from, values) => js(`${JSON.stringify(values)}.forEach((v, i) => { const box = document.querySelectorAll('#panel .field input')[${from} + i]; box.value = v; box.dispatchEvent(new Event('change')); })`);
    await until(() => js('document.querySelector("#panel h2")?.textContent === "โน้ต"'));
    await fill(0, ['คณิต', 'หน้า 20', '2020-01-01']);
    await press('เพิ่ม');
    await until(() => js('document.querySelector("#panel .list .problem")?.textContent.includes("เลยกำหนด")'));
    await press('แก้');
    await fill(3, ['คณิต', 'หน้า 21']);
    await press('บันทึก');
    await until(async () => (await remote('notes'))[0].text === 'หน้า 21');
    if (await js('document.querySelector("#panel").scrollWidth > document.querySelector("#panel").clientWidth')) throw new Error('หน้าโน้ตล้นขอบ');
    await shot('2-notes');
    await until(() => js('document.querySelector("#panel li .grow")?.textContent.startsWith("หน้า 21")'));
    await js('document.querySelector("#panel input[type=checkbox]").click()');
    await until(() => js('document.querySelector("#panel summary")?.textContent === "เสร็จแล้ว 1"'));
    if (!(await remote('notes'))[0].done) throw new Error('ไม่ได้ติ๊ก');
    showWindow('compact');
  });
  await test('asking for a diagram hosts a page and offers a button to open it', async () => {
    await until(() => js('document.body.dataset.state === "idle"'));
    await remote('send', 'ทำแผนภาพวงจรน้ำ');
    await until(() => js('[...document.querySelectorAll(".turn:last-child button")].some((b) => b.textContent === "เปิด วงจรน้ำ")'));
    await until(() => js('document.body.dataset.state === "idle"'));
    const [{ id }] = await remote('pages');
    const page = await fetch(`http://${process.env.KHAWHOM_SERVER}/p/${id}`);
    if (!page.ok || !(await page.text()).includes('แผนภาพ')) throw new Error(`HTTP ${page.status}`);
    await shot('2-page-button');
  });
  await test('widgets: live MQTT on top of the overlay, one added by hand from an API, a column beside the chat', async () => {
    await until(() => js('document.querySelector(".widget > div")?.shadowRoot.querySelector("b")?.textContent === "27.4 °C"'));
    await until(() => js('[...document.querySelectorAll(".widget > div")].some((w) => w.shadowRoot.querySelector("svg.chart"))'));
    if (!(await js('document.querySelector("#widgets").getBoundingClientRect().bottom <= document.querySelector("header").getBoundingClientRect().top + 1'))) throw new Error('ไม่ได้อยู่บนสุด');
    if (await js('document.querySelector("main").scrollHeight > document.querySelector("main").clientHeight')) throw new Error('overlay ตัดเนื้อหา');
    if ((await js('getComputedStyle(document.querySelector(".widget > div")).backgroundColor')) !== 'rgba(0, 0, 0, 0)') throw new Error('การ์ดซ้อนการ์ดใน overlay');
    await shot('2-widgets-overlay');
    showWindow('full');
    await js('document.querySelector("#widgets .manage button").click()');
    const press = (label) => js(`[...document.querySelectorAll('#panel button')].find((b) => b.textContent === '${label}').click()`);
    await until(() => js('document.querySelector("#panel h2")?.textContent === "วิดเจ็ต"'));
    await press('เพิ่มวิดเจ็ต');
    const url = `${(await state()).configs.app.providers.fake.baseUrl}/weather`;
    await js(`for (const [name, value] of Object.entries({ 'ชื่อ': 'พยากรณ์', 'แสดงแบบ': 'list', 'URL': '${url}', 'ค่าที่จะแสดง': 'daily', 'หน่วย': '°C' })) {
      const box = [...document.querySelectorAll('#panel .field')].find((f) => f.firstElementChild.textContent.startsWith(name)).querySelector('input, select');
      box.value = value; box.dispatchEvent(new Event('change'));
    }`);
    await press('ลองดึงข้อมูล');
    await until(() => js('document.querySelector("#panel").textContent.includes("ค่าที่ได้: จันทร์ 34, อังคาร 33")'));
    if (await js('document.querySelector("#panel").scrollWidth > document.querySelector("#panel").clientWidth')) throw new Error('หน้าวิดเจ็ตล้นขอบ');
    await js('document.querySelector("main").scrollTop = 60');
    await shot('2-widgets-form');
    await press('บันทึกวิดเจ็ต');
    await until(async () => (await state()).widgets.at(-1).value?.[0]?.value === 34);
    await js('document.querySelector("nav button").click()');
    await until(() => js('document.querySelectorAll(".widget").length === 3 && document.querySelectorAll(".widget > div")[2].shadowRoot.querySelectorAll("dd").length === 2'));
    if (!(await js('document.querySelector("#widgets").getBoundingClientRect().left >= document.querySelector("#chat").getBoundingClientRect().right'))) throw new Error('ไม่ได้อยู่ข้างแชต');
    await shot('2-widgets-full');
    showWindow('compact');
  });
  await test('own HTML and CSS: shows live data, cannot run, click or leave its card', async () => {
    const before = consoleErrors.length;
    const mine = {
      title: 'เครื่องนี้', system: 'memory', unit: '%', view: 'value',
      html: '<style>.big { font-size: 30px }</style><div class="big" style="letter-spacing: 1px" onclick="globalThis.hacked = 1">{{value}}{{unit}}</div><p>{{usedGB}} / {{totalGB}} GB</p><div class="track"><i></i></div><img src="x" onerror="globalThis.hacked = 1"><script>globalThis.hacked = 1</script><button popovertarget="p">x</button><div id="p" popover>y</div>',
      css: ':host { background: #5e5ce6; position: fixed; inset: 0 } .track { position: fixed; inset: 0; opacity: .2; background: #fff } i { display: block; width: calc(var(--percent) * 1%); height: 4px; background: #fff } p { margin: 0; font-size: 12px } body, main { display: none }',
    };
    const cfg = (await state()).configs.widgets;
    await local.saveConfig({ name: 'widgets', value: { ...cfg, widgets: [...cfg.widgets, mine] } });
    showWindow('full');
    const inside = (code) => js(`(() => { const card = [...document.querySelectorAll('.widget')].at(-1); const root = card.firstElementChild.shadowRoot; return ${code}; })()`);
    await until(() => inside('/^\\d+%$/.test(root.querySelector(".big")?.textContent)'));
    if ((await js('getComputedStyle([...document.querySelectorAll(".widget")].at(-1).firstElementChild).backgroundColor')) !== 'rgb(94, 92, 230)') throw new Error('สีการ์ดของผู้ใช้ไม่มีผล');
    const [size, spacing, left, escaped] = await inside('[getComputedStyle(root.querySelector(".big")).fontSize, getComputedStyle(root.querySelector(".big")).letterSpacing, root.querySelectorAll("script, button, [popover], [onclick], [onerror]").length, [card.firstElementChild, root.querySelector(".track")].some((e) => { const a = e.getBoundingClientRect(), b = card.getBoundingClientRect(); return a.top < b.top - 1 || a.left < b.left - 1 || a.bottom > b.bottom + 1 || a.right > b.right + 1; }) || card.clientWidth > 260]');
    if (size !== '30px' || spacing !== '1px' || left !== 0 || escaped) throw new Error(JSON.stringify({ size, spacing, left, escaped }));
    if (await js('globalThis.hacked') || !(await js('document.querySelector("main").checkVisibility()'))) throw new Error('หลุดออกนอกการ์ด');
    await inside('(root.querySelector(".big").kept = true)');
    await wait(5500);
    if (!(await inside('root.querySelector(".big").kept'))) throw new Error('สร้างใหม่ทุกครั้งที่อัปเดต');
    await shot('2-widgets-own');
    const blocked = consoleErrors.splice(before);
    consoleErrors.push(...blocked.filter((m) => !m.includes('Content Security Policy'))); // it was refused, as it should be
    showWindow('compact');
  });
  await test('session log written', async () => { const dir = path.join(out, 'data/conversations'); if (!fs.readdirSync(dir).some((f) => /^\d{4}-/.test(f))) throw new Error('ไม่มีไฟล์'); });
  await test('MCP stdio server connected', async () => { const server = async () => (await state()).mcp[0]; await until(async () => (await server())?.status === 'connected'); return `${(await server()).toolCount} tools`; });
  await test('delete asks first and "no" keeps the data', async () => {
    const { id } = (await ledger()).entries[0];
    await remote('send', `ลบ ${id}`);
    await until(() => js('!!document.querySelector("#confirms .card")'));
    await shot('3-confirm');
    const [content, box] = await js('[document.querySelector("main").scrollHeight, document.querySelector("main").clientHeight]');
    if (content > box) throw new Error(`overlay ตัดเนื้อหา ${content} > ${box}`);
    await js('[...document.querySelectorAll("#confirms button")].at(-1).click()');
    await until(() => js('document.body.dataset.state === "idle" && !document.querySelector("#confirms .card")'));
    if ((await ledger()).count !== 1) throw new Error('ข้อมูลหาย');
  });
  await test('Thai speech synthesis', async () => { const r = await remote('testVoice'); return `${r.label}, ${r.audio.length} characters`; });
  await test('playback starts and barge-in stops it', async () => {
    const { audio } = await remote('testVoice');
    getWindow().webContents.send('kh:event', { type: 'audio', audio });
    await until(() => js('document.body.dataset.state === "speaking"'));
    await wait(400);
    await js('document.querySelector("#stop").click()');
    await until(() => js('document.body.dataset.state === "idle"'), 1000);
  });
  if (process.env.KHAWHOM_REAL_MIC) {
    await test('real microphones', async () => {
      const levels = await js(`(async () => {
        (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach((t) => t.stop());
        const inputs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.deviceId !== 'communications');
        return Promise.all(inputs.map(async ({ deviceId, label }) => {
          try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: deviceId }, autoGainControl: false, noiseSuppression: false, echoCancellation: false } });
            const context = new AudioContext();
            const analyser = context.createAnalyser();
            context.createMediaStreamSource(stream).connect(analyser);
            const samples = new Float32Array(analyser.fftSize);
            let peak = 0;
            for (let i = 0; i < 50; i++) { await new Promise((r) => setTimeout(r, 40)); analyser.getFloatTimeDomainData(samples); peak = Math.max(peak, ...samples.map(Math.abs)); }
            stream.getTracks().forEach((t) => t.stop());
            await context.close();
            return label + ': ' + (peak ? Math.round(20 * Math.log10(peak)) + ' dBFS' : 'digital silence');
          } catch (err) { return label + ': ' + err.name; }
        }));
      })()`);
      return levels.join('; ');
    });
  } else {
    await test('voice loop: hear, detect silence, transcribe, answer, speak', async () => {
      const turns = await js('document.querySelectorAll(".turn").length');
      await js(`globalThis.seen = []; new MutationObserver(() => seen.push(document.body.dataset.state)).observe(document.body, { attributeFilter: ['data-state'] }); document.querySelector('#mic').click()`);
      await until(() => js('document.body.dataset.state === "recording"'), 6000);
      await shot('4-listening');
      await until(() => js('document.body.dataset.state === "speaking"'), 12_000);
      const heard = await js(`document.querySelectorAll('.turn')[${turns}].querySelector('.user').textContent`);
      if (heard !== 'สวัสดีข้าวหอม') throw new Error(heard);
      await until(() => js('document.body.dataset.state === "idle"'), 10_000);
      return (await js('seen')).filter((s, i, all) => s !== all[i - 1]).join(' > ');
    });
  }
  await test('every panel renders', async () => {
    showWindow('full');
    if (!(await js('[...document.querySelectorAll("nav button")].every((b) => b.checkVisibility())'))) throw new Error('มองไม่เห็นเมนู');
    if (!(await js('[...document.querySelectorAll("nav button, button.icon")].every((b) => !b.checkVisibility() || b.querySelector("svg")?.getBBox().width > 0)'))) throw new Error('ไอคอนหาย');
    await shot('5-chat');
    if (!(await js('document.fonts.check("14px Plex Thai", "ก")'))) throw new Error('ฟอนต์ไม่โหลด');
    for (const id of ['sound', 'finance', 'notes', 'pages', 'memory', 'widgets', 'skills', 'tools', 'briefing', 'shortcuts', 'devices', 'settings']) {
      await js(`document.querySelector('nav [data-id="${id}"]').click()`);
      await until(() => js(`document.querySelector('nav [data-id="${id}"]').getAttribute('aria-current') === 'page' && document.querySelector('#panel h2')?.textContent === document.querySelector('nav [data-id="${id}"]').textContent`));
      await shot(`5-${id}`);
    }
  });
  await test('a skill is drafted, improved from advice, saved and tried in the chat', async () => {
    const click = (label) => js(`[...document.querySelectorAll('#panel button')].filter((b) => b.textContent === '${label}').at(-1).click()`);
    const type = (selector, text) => js(`(() => { const e = [...document.querySelectorAll('${selector}')].at(-1); e.value = '${text}'; e.dispatchEvent(new Event('input')); })()`);
    const steps = (text) => until(() => js(`[...document.querySelectorAll('#panel textarea')].some((e) => e.value === '${text}')`));
    await js('document.querySelector(\'nav [data-id="skills"]\').click()');
    await until(() => js('!!document.querySelector(\'#panel textarea[aria-label="อธิบายสกิล"]\')'));
    await type('#panel textarea[aria-label="อธิบายสกิล"]', 'คิดเมนูเย็น');
    await click('ร่างให้ดู');
    await steps('เสนอหลายเมนูจากของที่มี');
    await type('#panel textarea[placeholder^="เช่น ตอบสั้น"]', 'ขอแค่สองเมนู');
    await click('ปรับตามคำแนะนำ');
    await steps('เสนอสองเมนู');
    await js('document.querySelector("main").scrollTop = 1e6');
    await shot('6-skill');
    if ((await state()).skills.some((s) => s.name === 'dinner')) throw new Error('บันทึกก่อนกดยืนยัน');
    await click('บันทึกแล้วลองในแชต');
    await until(() => js('document.querySelector(".turn:last-child .user")?.textContent === "เย็นนี้กินอะไรดี"'));
    if ((await state()).skills.find((s) => s.name === 'dinner')?.body !== 'เสนอสองเมนู') throw new Error('ไม่ถูกบันทึก');
    await until(() => js('document.body.dataset.state === "idle"'));
  });
  await test('a briefing opens the closed window and is read out in the app', async () => {
    const cfg = (await state()).configs.briefing;
    await remote('saveConfig', { name: 'briefing', value: { ...cfg, market_symbols: [], news: { topics: [], limit: 1 } } });
    showWindow('full');
    await js('document.querySelector(\'nav [data-id="briefing"]\').click()');
    await until(() => js('document.querySelector("#panel h2")?.textContent === "บรีฟ"'));
    await shot('briefing');
    if (await js('document.querySelector("#panel").scrollWidth > document.querySelector("#panel").clientWidth')) throw new Error('หน้าบรีฟล้นขอบ');
    showWindow('compact');
    getWindow().destroy();
    await wait(300);
    getLink().onEvent({ type: 'action', action: 'briefing' });
    await until(() => getWindow()?.isVisible() && js('document.body?.dataset.state === "speaking"').catch(() => false), 30_000);
    await js('document.querySelector("#stop").click()');
    await until(() => js('document.body.dataset.state === "idle"'));
  });
  await test('losing the server is shown, and it comes back with the conversation', async () => {
    showWindow('compact');
    getLink().socket.close();
    await until(() => js('document.body.dataset.state === "offline"'), 2000);
    await until(() => js('document.body.dataset.state === "idle"'), 5000);
    if (!(await js('document.querySelectorAll(".turn").length > 1'))) throw new Error('บทสนทนาหาย');
  });
  if (process.platform === 'win32') {
    await test('keyboard hook running', async () => { if (hook.status.hook !== 'on') throw new Error(hook.status.error ?? hook.status.hook); return hook.status.hotkeys.map((k) => `${k.accelerator}:${k.ok ? 'ok' : 'taken'}`).join(' '); });
    // Counts what the hook really delivered, so a miss says whether keys were lost or the gesture was misread.
    const presses = [];
    const { key } = hook.matcher;
    hook.matcher.key = function (type, name, time) { if (type === 'down') presses.push(`${name}@${time}`); return key.call(this, type, name, time); };
    const tapAndExpect = async (gapMs, summoned) => {
      hideWindow();
      presses.length = 0;
      await doubleTap(gapMs);
      await wait(400);
      const seen = presses.join(' ') || 'no key events';
      if (presses.filter((x) => x.startsWith('MediaPlayPause')).length !== 2) throw new Error(`expected 2 presses, hook saw: ${seen}`);
      if (!!getWindow()?.isVisible() !== summoned) throw new Error(`visible=${getWindow()?.isVisible()}, hook saw: ${seen}`);
    };
    await test('slow Pause taps (700 ms) do not summon', () => tapAndExpect(700, false));
    await test('double-tap VK_MEDIA_PLAY_PAUSE summons and listens', async () => {
      await tapAndExpect(200, true);
      await until(() => js('["listening", "recording"].includes(document.body.dataset.state)'), 5000);
      await js('document.querySelector("#hide").click()');
    });
  }
  await test('no console errors', async () => { if (consoleErrors.length) throw new Error([...new Set(consoleErrors)].join(' | ').slice(0, 600)); });
  await test('memory', async () => {
    const open = memory();
    getWindow().destroy();
    await wait(2500);
    return `window open ${open}; tray only ${memory()}`;
  });
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify({ checks }, null, 2));
  app.quit();
}
