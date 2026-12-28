const TOKEN_URL = 'https://discord.com/api/oauth2/token';
const REDIRECT = 'http://localhost'; // nothing opens it, but Discord wants the one registered in the Developer Portal

/**
 * Lets the Discord app on the PC tell us when its user enters a voice channel. A new code comes from the user pressing Authorize
 * there; without one the saved sign-in is renewed.
 * @returns {Promise<string|null>} an access token, null when nobody has signed in or the sign-in has ended
 */
export async function discordToken({ clientId, secrets, code, fetch = globalThis.fetch }) {
  const refresh = secrets.get('DISCORD_REFRESH_TOKEN');
  if (!code && !refresh) return null;
  const secret = secrets.get('DISCORD_CLIENT_SECRET');
  if (!clientId || !secret) throw new Error('ใส่ Client ID และ Client Secret ของ Discord ก่อน');
  const res = await fetch(TOKEN_URL, {
    method: 'POST', signal: AbortSignal.timeout(8000),
    body: new URLSearchParams({ client_id: clientId, client_secret: secret, ...(code ? { grant_type: 'authorization_code', code, redirect_uri: REDIRECT } : { grant_type: 'refresh_token', refresh_token: refresh }) }),
  });
  const body = await res.json().catch(() => ({}));
  if (!code && body.error === 'invalid_grant') { secrets.set('DISCORD_REFRESH_TOKEN', ''); return null; }
  if (!res.ok || !body.access_token) throw new Error(`Discord ไม่ให้เข้าสู่ระบบ: ${body.error_description ?? body.error ?? `HTTP ${res.status}`}`);
  secrets.set('DISCORD_REFRESH_TOKEN', body.refresh_token); // each one works once
  return body.access_token;
}

export class DiscordBot {
  constructor({ getConfig, secrets, onBriefing, log, onChange }) {
    Object.assign(this, { getConfig, secrets, onBriefing, log, onChange, client: null, state: { status: 'off', error: null } });
  }

  #set(status, error = null) { this.state = { status, error }; this.onChange?.(); }

  async restart() {
    await this.stop();
    const cfg = this.getConfig();
    if (!cfg.enabled) return;
    const token = this.secrets.get('DISCORD_BOT_TOKEN');
    if (!token || !cfg.guild_id) { this.#set('error', !token ? 'ยังไม่ได้ตั้ง DISCORD_BOT_TOKEN' : 'ยังไม่ได้ตั้ง guild_id'); return; }
    this.#set('connecting');
    const { Client, Events, GatewayIntentBits, MessageFlags, PermissionFlagsBits } = await import('discord.js');
    const client = new Client({ intents: [GatewayIntentBits.Guilds], allowedMentions: { parse: [] } });
    this.client = client;
    client.on(Events.Error, (err) => this.log?.error('discord.error', { error: err.message }));
    client.on(Events.InteractionCreate, async (i) => {
      if (!i.isChatInputCommand() || i.commandName !== 'briefing') return;
      const reply = (content) => i.reply({ content, flags: MessageFlags.Ephemeral });
      try {
        if (!this.isAllowed(i)) return await reply('คุณไม่มีสิทธิ์สั่งบรีฟค่ะ');
        await reply(this.onBriefing());
      } catch (err) { this.log?.error('discord.interaction', { error: err.message }); }
    });
    client.once(Events.ClientReady, async () => {
      try {
        const guild = await client.guilds.fetch(cfg.guild_id);
        // create() upserts by name, so other commands on a shared bot are left alone.
        await guild.commands.create({ name: 'briefing', description: 'ให้ข้าวหอมอ่านบรีฟวันนี้ในแอป', default_member_permissions: PermissionFlagsBits.ManageGuild.toString() });
        this.#set('ready');
      } catch (err) { this.#set('error', `เข้าถึงเซิร์ฟเวอร์ไม่ได้: ${err.message}`); }
    });
    try { await client.login(token); } catch (err) { this.#set('error', err.message); await this.stop(true); }
  }

  isAllowed(interaction) {
    const cfg = this.getConfig();
    return interaction.guildId === cfg.guild_id && (!cfg.allowed_user_ids.length || cfg.allowed_user_ids.includes(interaction.user.id));
  }

  async stop(keepState = false) {
    const { client } = this;
    this.client = null;
    await client?.destroy();
    if (!keepState) this.#set('off');
  }

  #ready() {
    if (!this.client?.isReady()) throw new Error(`Discord ไม่พร้อม (${this.state.error ?? this.state.status})`);
    return this.client;
  }

  async post(embed) {
    const client = this.#ready();
    const { text_channel_id: id } = this.getConfig();
    if (!id) throw new Error('ยังไม่ได้ตั้ง text_channel_id');
    const channel = await client.channels.fetch(id);
    if (!channel?.isSendable()) throw new Error('บอตส่งข้อความในช่องนี้ไม่ได้');
    await channel.send({ embeds: [embed] });
  }
}
