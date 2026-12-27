import { Readable } from 'node:stream';

const JOIN_TIMEOUT_MS = 20_000;

/** Converts 16-bit PCM WAV to the 48 kHz stereo PCM Discord needs. */
export function wavToDiscordPcm(wav) {
  if (wav.toString('latin1', 0, 4) !== 'RIFF') throw new Error('ไม่ใช่ไฟล์ WAV');
  let format;
  for (let at = 12; at + 8 <= wav.length;) {
    const id = wav.toString('latin1', at, at + 4);
    const body = at + 8;
    const size = Math.min(wav.readUInt32LE(at + 4), wav.length - body); // streamed WAVs declare 0xFFFFFFFF
    if (id === 'fmt ') format = { codec: wav.readUInt16LE(body), channels: wav.readUInt16LE(body + 2), rate: wav.readUInt32LE(body + 4), bits: wav.readUInt16LE(body + 14) };
    if (id === 'data') {
      if (format?.codec !== 1 || format.bits !== 16) throw new Error('รองรับเฉพาะ WAV แบบ PCM 16 บิต');
      const frame = format.channels * 2;
      const frames = Math.floor(size / frame);
      const sample = (i) => wav.readInt16LE(body + Math.min(i, frames - 1) * frame);
      const total = Math.floor((frames * 48_000) / format.rate);
      const out = Buffer.alloc(total * 4);
      for (let i = 0; i < total; i++) {
        const pos = (i * format.rate) / 48_000;
        const left = Math.floor(pos);
        const value = Math.round(sample(left) + (sample(left + 1) - sample(left)) * (pos - left));
        out.writeInt16LE(value, i * 4);
        out.writeInt16LE(value, i * 4 + 2);
      }
      return out;
    }
    at = body + size + (size % 2);
  }
  throw new Error('WAV ไม่มีข้อมูลเสียง');
}

// Edge's WebM/Opus goes to Discord untouched; WAV is encoded by opusscript. Neither path needs ffmpeg.
export async function toResource({ audio, format }) {
  const { createAudioResource, StreamType } = await import('@discordjs/voice');
  const [data, inputType] = format === 'webm' ? [audio, StreamType.WebmOpus] : [wavToDiscordPcm(audio), StreamType.Raw];
  return createAudioResource(Readable.from([data], { objectMode: false }), { inputType });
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
    const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates], allowedMentions: { parse: [] } });
    this.client = client;
    client.on(Events.Error, (err) => this.log?.error('discord.error', { error: err.message }));
    client.on(Events.InteractionCreate, async (i) => {
      if (!i.isChatInputCommand() || i.commandName !== 'briefing') return;
      const reply = (content) => i.reply({ content, flags: MessageFlags.Ephemeral });
      try {
        if (!this.isAllowed(i)) return await reply('คุณไม่มีสิทธิ์สั่งบรีฟค่ะ');
        await reply('ข้าวหอมกำลังเตรียมบรีฟค่ะ');
        const report = await this.onBriefing();
        if (report.errors.length) await i.editReply(`จบบรีฟแล้ว แต่มีปัญหา:\n${report.errors.join('\n')}`.slice(0, 1900));
      } catch (err) { this.log?.error('discord.interaction', { error: err.message }); }
    });
    client.once(Events.ClientReady, async () => {
      try {
        const guild = await client.guilds.fetch(cfg.guild_id);
        // create() upserts by name, so other commands on a shared bot are left alone.
        await guild.commands.create({ name: 'briefing', description: 'ให้ข้าวหอมเข้าห้องเสียงแล้วอ่านบรีฟวันนี้', default_member_permissions: PermissionFlagsBits.ManageGuild.toString() });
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

  async join(signal) {
    const client = this.#ready();
    const { guild_id: guildId, voice_channel_id: channelId } = this.getConfig();
    if (!channelId) throw new Error('ยังไม่ได้ตั้ง voice_channel_id');
    const { AudioPlayerStatus, NoSubscriberBehavior, VoiceConnectionStatus, createAudioPlayer, entersState, joinVoiceChannel } = await import('@discordjs/voice');
    const guild = await client.guilds.fetch(guildId);
    const connection = joinVoiceChannel({ channelId, guildId, adapterCreator: guild.voiceAdapterCreator, selfDeaf: true });
    const leave = () => { if (connection.state.status !== VoiceConnectionStatus.Destroyed) connection.destroy(); };
    connection.on('error', (err) => this.log?.warn('discord.voice', { error: err.message }));
    try {
      await entersState(connection, VoiceConnectionStatus.Ready, AbortSignal.any([signal, AbortSignal.timeout(JOIN_TIMEOUT_MS)]));
    } catch (err) {
      leave();
      signal.throwIfAborted();
      throw new Error('ต่อห้องเสียงไม่สำเร็จ เช็กสิทธิ์ Connect/Speak ของบอต', { cause: err });
    }
    // Stop, not pause: if someone kicks the bot mid-sentence the player must finish instead of waiting forever.
    const player = createAudioPlayer({ behaviors: { noSubscriber: NoSubscriberBehavior.Stop } });
    connection.subscribe(player);
    return {
      play: async (audio, playSignal) => {
        let failure;
        const onError = (err) => { failure = err; };
        player.once('error', onError);
        player.play(await toResource(audio));
        try { await entersState(player, AudioPlayerStatus.Idle, playSignal); } finally { player.off('error', onError); }
        if (failure) throw failure;
        if (connection.state.status === VoiceConnectionStatus.Destroyed || connection.state.status === VoiceConnectionStatus.Disconnected) throw new Error('หลุดจากห้องเสียงกลางคัน');
      },
      leave: () => { player.stop(true); leave(); },
    };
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
