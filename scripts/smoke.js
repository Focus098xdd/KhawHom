// Runs inside the app when started by smoke-launch.js. Drives the real window, hook and storage.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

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

export async function run({ app, getWindow, showWindow, hideWindow, handlers, hook, secrets, getStore, tools, speech, mcp }) {
  const out = process.env.KHAOHOM_SMOKE;
  const checks = [];
  const test = async (name, job) => {
    try { checks.push({ name, ok: true, detail: (await job()) || '' }); } catch (err) { checks.push({ name, ok: false, detail: err.message }); }
  };
  const js = (code) => getWindow().webContents.executeJavaScript(code);
  const shot = async (name) => { await wait(350); fs.writeFileSync(path.join(out, `${name}.png`), (await getWindow().webContents.capturePage()).toPNG()); };
  const memory = () => {
    const parts = app.getAppMetrics().map((p) => [p.name ?? p.type, Math.round((p.memory.privateBytes ?? p.memory.workingSetSize) / 1024)]);
    return `${parts.reduce((n, p) => n + p[1], 0)} MB = ${parts.map(([type, mb]) => `${type} ${mb}`).join(' + ')}`;
  };
  const consoleErrors = [];
  const watchConsole = () => getWindow().webContents.on('console-message', (e) => { if (e.level === 'error' || e.level === 'warning') consoleErrors.push(e.message); });
  watchConsole();

  await test('window loads', async () => { await until(() => js('!!document.querySelector("nav button")').catch(() => false)); await wait(300); await shot('1-overlay'); });
  await test('chat falls back, runs a tool and shows who answered', async () => {
    await js(`document.querySelector('#text').value = 'จ่ายค่าข้าวมันไก่ 60'; document.querySelector('#composer').requestSubmit()`);
    const label = await until(() => js('document.querySelector(".turn details summary")?.textContent'));
    if (!label.includes('fake/test-model')) throw new Error(label);
    if (getStore().queryLedger().expense !== 60) throw new Error('ledger ไม่ถูกบันทึก');
    await shot('2-answer');
    return label;
  });
  await test('session log written', async () => { const dir = path.join(getStore().root, 'conversations'); if (!fs.readdirSync(dir).some((f) => /^\d{4}-/.test(f))) throw new Error('ไม่มีไฟล์'); });
  await test('MCP stdio server connected', async () => { await until(() => mcp.status()[0]?.status === 'connected'); return `${mcp.status()[0].toolCount} tools`; });
  await test('delete asks first and "no" keeps the data', async () => {
    const { id } = getStore().queryLedger().entries[0];
    const running = tools.run('delete_transaction', { id });
    await until(() => js('!!document.querySelector("#confirms .card")'));
    await shot('3-confirm');
    const [content, box] = await js('[document.querySelector("main").scrollHeight, document.querySelector("main").clientHeight]');
    if (content > box) throw new Error(`overlay ตัดเนื้อหา ${content} > ${box}`);
    await js('[...document.querySelectorAll("#confirms button")].at(-1).click()');
    if ((await running).ok || getStore().queryLedger().count !== 1) throw new Error('ข้อมูลหาย');
  });
  await test('Thai speech synthesis', async () => { const r = await speech.synthesize('สวัสดีค่ะ ทดสอบเสียงข้าวหอม'); return `${r.label}, ${r.audio.length} bytes`; });
  await test('playback starts and barge-in stops it', async () => {
    const audio = [...(await speech.synthesize('ข้าวหอมกำลังพูดประโยคยาว ๆ เพื่อทดสอบการพูดแทรกค่ะ')).audio];
    getWindow().webContents.send('kh:event', { type: 'audio', audio: Uint8Array.from(audio) });
    await until(() => js('document.body.dataset.state === "speaking"'));
    await wait(400);
    await js('document.querySelector("#stop").click()');
    await until(() => js('document.body.dataset.state === "idle"'), 1000);
  });
  if (process.env.KHAOHOM_REAL_MIC) {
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
    for (const id of ['finance', 'memory', 'skills', 'tools', 'briefing', 'shortcuts', 'settings']) {
      await js(`document.querySelector('nav [data-id="${id}"]').click()`);
      await until(() => js(`document.querySelector('nav [data-id="${id}"]').getAttribute('aria-current') === 'page' && document.querySelector('#panel h2')?.textContent === document.querySelector('nav [data-id="${id}"]').textContent`));
      await shot(`5-${id}`);
    }
  });
  if (process.platform === 'win32') {
    await test('DPAPI stores a key unreadably', async () => {
      await secrets.set('SMOKE_KEY', 'smoke-secret-value');
      const raw = fs.readFileSync(path.join(process.env.KHAOHOM_USER_DATA, 'secrets.json'), 'utf8');
      if (raw.includes('smoke-secret-value') || !Buffer.from(JSON.parse(raw).SMOKE_KEY, 'base64').toString('latin1').startsWith('v1')) throw new Error('ไม่ได้เข้ารหัส');
      if (secrets.get('SMOKE_KEY') !== 'smoke-secret-value') throw new Error('อ่านกลับไม่ได้');
    });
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
  handlers.stop();
  app.quit();
}
