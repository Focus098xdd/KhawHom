# ข้าวหอม (KhaoHom)

A Thai voice assistant for Windows 11, in the spirit of talking to Grok in a Tesla. Double-tap Play/Pause, speak, and it answers out loud. It keeps your ledger and memory in plain files, uses MCP servers and skills, and can read a daily briefing in a Discord voice channel.

Electron, plain JavaScript, no build step and no UI framework. Electron's main process is the Node.js orchestrator, so there is no second service to manage.

## Set up

Needs Node.js 22.12 or newer.

```powershell
cd D:\Projects\khdesktop
npm install
npm start
```

1. Open the full window (arrow icon), then **ตั้งค่า > คีย์**, and add `GROQ_API_KEY`, `OPENROUTER_API_KEY` or both. Keys are encrypted with Windows DPAPI. Copying `.env.example` to `.env` works too; the DPAPI value wins.
2. In **ตั้งค่า > เสียง**, choose your microphone. If the default is a virtual mixer such as Voicemeeter, it may carry no signal at all.
3. Double-tap Play/Pause and talk.

Start hidden in the tray at every logon (run in an administrator PowerShell):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\windows\install-startup.ps1 -Start
powershell -ExecutionPolicy Bypass -File scripts\windows\install-startup.ps1 -Uninstall
```

## Talking to it

| Do this | Result |
|---|---|
| Double-tap Play/Pause, or `Ctrl+Alt+Space` | Opens the overlay and listens until you stop talking |
| Hold right `Ctrl` | Push-to-talk; your current app keeps focus |
| `Ctrl+Alt+H` | Hands-free on or off |
| `Ctrl+Alt+S` | Stops an answer. In hands-free you can also just talk over it |

Change any of these in **ทางลัด**, which has a safe test area. The hook only listens, so media keys still reach your player: a double tap leaves music as it was. If another app takes the media key first, use "ติดตั้งตัวดักปุ่มใหม่" to get ahead of it, or use the `Ctrl+Alt` combinations, which do not depend on the hook. While an app running as administrator has focus, Windows hides keys from the hook.

## Configuration

Real config files are created from the examples on first run and are ignored by git. A broken file is reported in the app and left untouched. Edit by hand, then restart; or use the app, which validates before saving.

| File | Holds |
|---|---|
| `config/app.json` | Data folder, providers, fallback chain per task, voice, tool permissions |
| `config/shortcuts.json` | Shortcuts: `double-tap`, `hold` or `hotkey` |
| `config/mcp.json` | MCP servers, stdio or URL. Write secrets as `${NAME}` |
| `config/briefing.json` | Discord IDs, schedule, symbols, news topics, extra tools |

**Fallback.** Each task (`chat`, `tools`, `briefing`, `stt`, `tts`) has its own ordered list. `tools` is used for the follow-up after a tool has run. A 429, 5xx, timeout, cut-off stream or invalid tool call is retried, then the next entry takes over and the failed one rests for a while. The line under each answer shows who replied and why. `local` is any OpenAI-compatible server (Ollama's port by default); add it to a chain to use it. `mock` is a canned "I can't connect" reply.

**Speech.** Groq has no Thai voice, so speech uses Microsoft Edge's free Read Aloud voices, then OpenRouter. The Edge endpoint is unofficial and can stop working.

## Your data

`D:\KhaoHomData` by default; change it in **ตั้งค่า > ข้อมูล**. Existing files are not moved for you.

```
finance/ledger.jsonl              one transaction per line
finance/summary-YYYY-MM.md        rebuilt when that month changes
preferences/likes.md
memory/profile.md
conversations/YYYY-MM-DD.md       daily log
conversations/frequent-topics.md
```

Adding is immediate. Editing or deleting always asks first, shows exactly what will change, and keeps the previous version as `.bak`. Logs are JSON lines in `%APPDATA%\KhaoHom\logs`, with keys redacted.

What leaves the PC: your speech, messages, `profile.md` and `likes.md` go to whichever providers are in the chains, and spoken text goes to the speech provider.

## Skills

A skill is `skills/<name>/SKILL.md` with a `description`; the assistant reads the rest when it is relevant. Edits load immediately. Describe a new one in **สกิล** or just ask for it; you see the draft before it is saved. For scripts, add `skill.json` as in `skills/dice`: arguments arrive as JSON on stdin. Name Node scripts `.mjs`.

## Tool permissions

**เครื่องมือ** lists every tool with allow, ask or deny, plus a trace of recent calls. MCP and script tools start at "ask". Tools that change or delete your data can never be set to run without asking.

## Discord briefing

1. Create a bot in the Discord Developer Portal and invite it with scopes `bot` and `applications.commands`, and permissions View Channel, Connect, Speak, Send Messages and Embed Links.
2. Save its token as `DISCORD_BOT_TOKEN` in **ตั้งค่า > คีย์**.
3. In **บรีฟ Discord**, enter the three IDs (Developer Mode > right-click > Copy ID) and turn the bot on.

Start it with `/briefing`, on a schedule, from the tray, or by asking. It joins, gathers news and prices, posts a card, reads it aloud, and leaves, including after an error or timeout. If it cannot join, the card is still posted. By default only members with Manage Server can use `/briefing`. Ledger and memory are left out unless you turn them on, because everyone in the channel would hear them.

To add an MCP tool, set it to "allow" and list it in `config/briefing.json`: `"tools": [{ "name": "mcp__server__tool", "args": {} }]`.

## Tests

```powershell
npm test                    # unit and integration tests
npm run smoke               # the real app with a fake model server and a synthetic microphone
npm run smoke -- --real-mic # the same, but lists each real microphone and its level
npm run briefing:dry        # today's real news and prices as text, without Discord
```

Run the smoke test from the desktop, not over SSH. It takes about 30 seconds, uses temporary data, and taps Play/Pause four times, which leaves music as it was. Screenshots land in `smoke-output/`.

## Layout

```
src/main/      main.js (app, tray, IPC), assistant.js (conversation), chain.js (retry and fallback),
               llm.js, speech.js, tools.js, skills.js, mcp.js, store.js, briefing.js, discord.js,
               hook.js and shortcuts.js, config.js, secrets.js
src/renderer/  app.js, voice.js (microphone and playback), panels.js
src/shared/    vad.js (silence detection)
```
