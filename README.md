# ข้าวหอม (KhawHom)

A Thai voice assistant for Windows and Android, with one server of your own that holds the data. Double-tap Play/Pause on the PC, or hold the power button on the phone, speak, and it answers out loud. It keeps your ledger and memory in plain files, uses MCP servers and skills, and can read you a briefing when you join a Discord voice channel.

| Folder | What it is |
|---|---|
| `server/` | The brain: conversations, ledger, memory, keys, widgets, Discord. Runs with Docker Compose |
| `windows/` | The PC app: overlay, tray, media keys, microphone and speaker |
| `android/` | The phone and tablet app, which can be the phone's digital assistant |
| `ui/` | The screens both apps show |
| `docs/` | Diagrams: [how it fits together](docs/architecture.html), [folders](docs/folder-tree.html) |

## 1. Start the server

On any computer that stays on and has Docker:

```sh
cd server
docker compose up -d
docker compose exec server npm run -s pair    # shows an 8-digit pairing code
```

A code works once, for 10 minutes. Later codes can also be made in an app that is already paired, under **อุปกรณ์**.

On Linux, copy `.env.example` to `.env` and set `PUID` and `PGID` if your ids are not 1000. Everything the server knows is in `server/data`: back up that folder. To update, run `docker compose up -d --build`.

**Tailscale.** Install it on the server computer, the PC and the phone, with the same account. In the app, type the server's Tailscale name or IP, such as `my-server` or `100.64.0.5`; the port is 8787 unless you write another.

- The server also answers on your home network, where the connection is not encrypted. Tailscale encrypts its own. To accept Tailscale only, put the server's `tailscale ip -4` in `.env` as `BIND=` and run `docker compose up -d`.
- For an `https://` address, run `tailscale serve --bg 8787` on the server and type the address it prints.
- Do not forward the port on your router.

A paired device can see and change everything, including the ledger. If you lose one, remove it under **อุปกรณ์**; it is cut off at once.

## 2. Windows

Download one of these from [Releases](https://github.com/Focus098xdd/KhawHom/releases/latest) (64-bit Windows 11):

| File | Use it when |
|---|---|
| `KhawHom-Setup-….exe` | You want it installed, with a Start menu entry and **เปิดพร้อม Windows** (start with Windows) in the tray menu. Needs no administrator rights |
| `KhawHom-Portable-….exe` | You want to run one file without installing. It unpacks itself each time, so it starts more slowly |

The files are not signed, so Windows SmartScreen may warn about an unknown publisher: **More info > Run anyway**. Both keep their settings in `%APPDATA%\KhawHom`, so a portable copy taken to another PC has to be paired there. To update, quit KhawHom from the tray and run the newer file.

1. Type the server's address and the pairing code.
2. Under **ตั้งค่า > คีย์**, add `GROQ_API_KEY`, `OPENROUTER_API_KEY` or both. They are stored on the server.
3. Under **เสียง**, choose this PC's microphone and speaker. A virtual mixer such as Voicemeeter may carry no signal at all.

**Coming from the version without a server:** quit the old one first, and remove its autostart with its own `install-startup.ps1 -Uninstall`. After pairing, **อุปกรณ์ > เลือกโฟลเดอร์เดิม**, pick the old program folder (the one with `config` in it) and press **ย้ายขึ้นเซิร์ฟเวอร์**. The ledger, memory, settings, skills and keys move once; the old files stay as they are. Choose this PC's microphone and shortcuts again.

| Do this | Result |
|---|---|
| Double-tap Play/Pause, or `Ctrl+Alt+Space` | Opens the overlay and listens until you stop talking |
| Hold right `Ctrl` | Push-to-talk; your current app keeps focus |
| `Ctrl+Alt+H` | Hands-free on or off |
| `Ctrl+Alt+S` | Stops an answer. In hands-free you can also just talk over it |

Change these in **ทางลัด**, which has a safe test area. The hook only listens, so media keys still reach your player. If another app takes the media key first, use "ติดตั้งตัวดักปุ่มใหม่", or the `Ctrl+Alt` combinations. While an app running as administrator has focus, Windows hides keys from the hook.

## 3. Android

Android 11 or newer. Download `KhawHom-Android-….apk` from [Releases](https://github.com/Focus098xdd/KhawHom/releases/latest) on the phone, open it, and allow installing from that app.

1. Open KhawHom once, type the address and code, and allow the microphone. Android only lets the overlay use the microphone after that.
2. Under **อุปกรณ์**, press **เปิดหน้าเลือกผู้ช่วย** and choose ข้าวหอม as the default digital assistant.
3. Make the power button call the assistant. The setting is usually under **Settings > System > Gestures > Press and hold power button**; on Samsung, look for the side button under **Advanced features**. Swiping up from a bottom corner calls it too, where the phone offers that.

Then hold the power button over any app: a sheet opens and listens. Tap outside it to close, or the arrows to continue the same conversation in the app. A locked phone has to be unlocked first, because the ledger is private. KhawHom never receives what is on your screen.

## Configuration

Files are in `server/data/config`, created from the examples on first run: `app.json` (providers, fallback order, tool permissions), `mcp.json`, `briefing.json` and `widgets.json`. The PC's own microphone, voice and shortcut settings are in `%APPDATA%\KhawHom\config` (`windows/config` when run from source); the phone keeps its own. A broken file is reported and left untouched. Use the apps, which validate before saving, or edit by hand and run `docker compose restart`.

Keys saved in the app are in `server/data/secrets.json`, readable only by the server's user but not encrypted, so protect that computer and its backups. Keys in `server/.env` work too; the ones saved in the app win.

MCP servers run inside the container, which has Node.js. One that needs programs or files on your PC has to be reached by URL.

**Fallback.** Each task (`chat`, `tools`, `briefing`, `stt`, `tts`) has its own ordered list. `tools` is used for the follow-up after a tool has run. A 429, 5xx, timeout, cut-off stream or invalid tool call is retried, then the next entry takes over and the failed one rests for a while. If nothing is left and a provider asks for 30 seconds or less, the app waits and tries once more. The line under each answer shows who replied and why. `local` is any OpenAI-compatible model server on the computer that runs Docker (Ollama's port by default); add it to a chain to use it. `mock` is a canned "I can't connect" reply.

**Speech.** New servers speak with HeyGen's `nadine` through OpenRouter, which needs `OPENROUTER_API_KEY`; without one, or when it fails, Microsoft Edge's free Read Aloud voices take over. A server set up before this keeps its voice until you pick **Nadine** in **เสียง**. The voice you pick goes first in the `tts` chain and the rest stay as fallbacks. If everything in the chain fails, the other free Edge voices are tried too, and the answer is always shown as text. The Edge endpoint is unofficial and can stop working, one voice at a time or all at once. For any other voice, add its name to the chain in **ตั้งค่า**.

OpenRouter's free models allow 20 requests a minute and 50 a day (1,000 a day once you have ever bought $10 of credits), counted together. So with a `:free` voice first, a normal answer is one request sent when the text is complete, not one per sentence, and when the day is used up HeyGen rests until it resets (07:00 in Thailand). HeyGen has no speed setting, so the speed in **เสียง** changes only the Edge voices.

Each entry of the `tts` chain in `app.json` takes `model`, `voice`, `format`, `timeoutMs` and `params`, which is merged into the request. HeyGen detects the language by itself; to fix it, add `"params": { "provider": { "options": { "heygen": { "language": "th" } } } }`. Spoken questions are always answered aloud; **อ่านคำตอบออกเสียงแม้พิมพ์ถาม** (`voice.speakTyped`) does the same for typed ones.

## Your data

```
server/data/finance/รายรับรายจ่าย.xlsx     entries, monthly totals and spending by category
server/data/finance/ledger.jsonl        the original record, one transaction per line
server/data/finance/wallets.json        wallet names, which one is primary, and the balances you set
server/data/notes/notes.json           homework and other notes
server/data/pages/<id>.html             web pages it built
server/data/preferences/likes.md
server/data/memory/profile.md           facts about you, including what it learned from conversations
server/data/conversations/YYYY-MM-DD.md daily log
```

The Excel file is rebuilt after every change, so add and delete entries in the app. **เปิดไฟล์ Excel** gives you the latest copy.

**Wallets.** There are two, cash and bank until you rename them in **การเงิน**. Entries go to the primary wallet unless you name the other one ("จ่ายค่าเน็ต 599 จากธนาคาร"), so it never asks. Set what each holds once, on that page or by saying "ตอนนี้ในธนาคารมีเงิน 5000", and the balance follows the entries added after that. An entry dated before the day you set the balance does not change it. Balances are never part of the Discord briefing. Entries from before there were wallets belong to the first one. Moving money between wallets is not an entry: set both balances again.

Adding is immediate. Editing or deleting always asks first, shows exactly what will change, and keeps the previous version as `.bak`. Logs are JSON lines in `server/data/logs` and, for the PC app, `%APPDATA%\KhawHom\logs`, with keys redacted.

**Learning.** Ten minutes after a conversation ends, or a minute after the app starts, it reads the conversation files it has not read yet and adds lasting facts and preferences to `profile.md` and `likes.md`. It reads only what you said, skips anything that looks like a password or long number, and does not bring back what you deleted. **ความจำ > เรียนรู้ตอนนี้** does it at once.

What leaves your devices: your speech, messages, `profile.md` and `likes.md` go to whichever providers are in the chains, and spoken text goes to the speech provider.

## Notes and homework

Say "จดการบ้านคณิต หน้า 20 ส่งวันศุกร์", then later "มีการบ้านอะไรบ้าง" or "ทำคณิตเสร็จแล้ว". Each note has a text and, if you give them, a subject and a due date. **โน้ต** lists the open ones by due date, marks what is late, and lets you add, edit and tick them off. It does not send reminders.

## Web pages

Ask for a diagram, table, summary or small tool ("ทำแผนภาพวงจรน้ำให้หน่อย"). The assistant writes the page, the server hosts it at once at `http://<server>:8787/p/<id>`, and a button in the answer opens it in your browser. "เปลี่ยนเป็นสีเขียว" changes it at the same address: it asks first, and keeps one older version as `.bak`. **หน้าเว็บ** lists every page with its link, and deletes them.

A page needs no pairing: anyone who can reach the server and has the link can open it, so think before asking for one with private figures. The address is random and cannot be guessed. Pages run on their own: they cannot load anything from the web, send data out or remember anything between visits.

## Skills

A skill is `server/data/skills/<name>/SKILL.md` with a `description`; the assistant reads the rest when it is relevant. Edits load immediately. Ask for a new one in the chat, by voice or text: the bundled `skill-creator` skill asks what is missing, writes it, and you approve the text before it is saved. Say what you did not like and it rewrites the skill, keeping the old text as `SKILL.md.bak`. **สกิล** has the same steps with buttons. It writes instructions that use existing tools, not scripts. For scripts, add `skill.json` as in `server/skills/dice`: arguments arrive as JSON on stdin. Name Node scripts `.mjs`. Scripts run inside the server's container, not on your PC.

## Widgets

Live data on top of the overlay and in a column beside the chat in the full window. A widget reads one value, or a short list, from an MQTT topic, from any web address that answers a GET with JSON, or from the Windows PC (CPU, memory, NVIDIA graphics card, disks, network speed, battery, uptime, clock).

Each device has its own widgets: what you add, reorder or delete on the PC does not change the phone, and the assistant only sees the widgets of the device you are talking to. The MQTT broker and the keys are shared. Removing a device in **อุปกรณ์** deletes its widgets. A PC reads itself; a phone reads the PC that connected last.

- **Ask for one:** "ทำวิดเจ็ตอุณหภูมิกรุงเทพ". You see the address before anything is contacted, and it is saved only if the data really arrives. "เปลี่ยนเป็นกราฟ" changes it, and it can answer questions from the latest values.
- **Make one:** **วิดเจ็ต > เพิ่มวิดเจ็ต**. **ลองดึงข้อมูล** shows the raw answer, so you can pick the path, such as `current.temperature_2m` or `items.0.price`.
- **Your own look:** each widget can have its own HTML and CSS, by hand or by asking ("ทำวิดเจ็ต CPU เป็นวงกลม"). Fill in data with `{{value}}`, `{{unit}}`, `{{title}}`, `{{time}}` or any path such as `{{daily.0.high}}`. In CSS, `:host` is the whole card, and `var(--value)` and `var(--percent)` follow the data. Scripts, links, buttons and pictures from the web are removed, and the CSS cannot reach outside its own widget.
- **MQTT:** set the broker on the same page (`mqtt://`, `mqtts://`, `ws://` or `wss://`), and its password as `MQTT_PASSWORD` in **ตั้งค่า > คีย์**. It only receives, never publishes.
- **APIs with a key:** save the key in **ตั้งค่า > คีย์** and write `${NAME}` in the header or address. The assistant cannot add a key to a widget, and a key is dropped if it moves the widget to another site.

Widgets are in `server/data/config/widgets.json`. Addresses are read every 60 seconds unless you set another interval (10 seconds at least). `device` in that file says whose a widget is (ids are in `server/data/devices.json`); one without it goes to the first device that connects. The PC is read more often, but only while KhawHom is open on the device showing it and the PC is connected. Values and graph history are kept in memory only.

## Tool permissions

**เครื่องมือ** lists every tool with allow, ask or deny, plus a trace of recent calls. MCP and script tools start at "ask". Tools that change or delete your data can never be set to run without asking.

## Briefing

News and market prices, read out loud in the app. Press **บรีฟตอนนี้**, ask for it, use the tray, or set a schedule (it plays on the PC if that is connected). Stop it like any other answer, and ask about it afterwards.

**When you enter a Discord voice channel.** The Windows app can start the briefing when you join any voice channel or call, in any server, the first time each day or every time. The sound plays in KhawHom; nothing joins the channel. It asks the Discord app on that PC, so joining from a phone is not noticed.

1. Create an application at [discord.com/developers/applications](https://discord.com/developers/applications). Under **OAuth2**, add the redirect `http://localhost` and copy the Client ID and Client Secret.
2. In **บรีฟ** on the PC, paste both and press **เชื่อม Discord**. Discord asks; press Authorize.

Discord allows this only for the application's own team and testers, so everyone makes their own application.

**A card in a text channel (optional).** Add a bot to the application, invite it with scopes `bot` and `applications.commands` and permissions View Channel, Send Messages and Embed Links, save its token as `DISCORD_BOT_TOKEN` in **ตั้งค่า > คีย์**, then enter the server and channel IDs and turn the bot on. `/briefing` then starts one on your PC; by default only members with Manage Server can use it. Ledger and memory are left out unless you turn them on, because the card would show them.

To add an MCP tool, set it to "allow" and list it in `server/data/config/briefing.json`: `"tools": [{ "name": "mcp__server__tool", "args": {} }]`.

## Updates

The apps move to the GitHub release with the same version as the server, so update the server first. Files are checked against GitHub's checksum before anything is installed.

- **Windows** downloads by itself and installs after five minutes without keyboard or mouse, or when you press **อัปเดต**. If it was installed for every Windows user, it waits for you to press.
- **Android** shows **อัปเดต**; Android asks before installing. The first time, allow KhawHom to install apps.

**Version numbers** look like `KH3-0.5.0`: the generation, then [Pride Versioning](https://pridever.org), `PROUD.DEFAULT.SHAME`. PROUD goes up for a release to be proud of, DEFAULT for a normal one, SHAME for fixing something embarrassing. For a new one, change `version` in `server/package.json` and `windows/package.json` and `versionName` and `versionCode` in `android/app/build.gradle.kts`, and name the release's tag exactly like the version.

## Build it yourself

Needs Node.js 22.12 or newer; the phone app needs JDK 21 and the Android SDK (platform 35).

```sh
cd windows && npm install
npm start                                # run from source
npm run dist                             # setup and portable .exe in windows/dist, also from a Mac
cd ../android && ./gradlew assembleRelease # app/build/outputs/apk/release/app-release.apk
```

The `.apk` is signed with the building computer's debug key, so a phone accepts updates only from the same computer. When run from source, `windows/scripts/install-startup.ps1` starts it at logon.

## Tests

```sh
cd server && npm install && npm test     # the server
npm run briefing:dry                     # today's real news and prices as text, without Discord
cd ../windows && npm install && npm test # the PC app
npm run smoke                            # the real PC app and server, with a fake model and a synthetic microphone
npm run smoke -- --exe=<KhawHom.exe>     # the same, on a built app
npm run smoke -- --real-mic              # the same, but lists each real microphone and its level
```

Run the smoke test from the desktop, not over SSH, and not while the PC is busy. It uses temporary data and taps Play/Pause four times.

Fonts: IBM Plex Sans Thai (SIL Open Font License). Icons: Google Material Symbols (Apache License 2.0).
