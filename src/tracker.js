import { EmbedBuilder } from 'discord.js';
import { getTodayInJakarta } from './database.js';
import {
  COLORS,
  authorLine,
  formatDateID,
  formatTimeWIB,
} from './ui.js';

const DEFAULT_MIN_VOICE_MINUTES = 10;
const TICK_INTERVAL_MS = 30_000;

/**
 * Menyimpan timer sesi voice di memori.
 *
 * Satu sesi dianggap valid hanya ketika channel bukan AFK dan ada minimal dua
 * manusia (non-bot) di channel yang sama. Timer dihentikan saat kondisi itu
 * tidak lagi terpenuhi, lalu durasi sesi dievaluasi.
 */
export class VoiceTracker {
  constructor({ client, db, config, logger = console }) {
    this.client = client;
    this.db = db;
    this.config = config;
    this.logger = logger;

    const minutes = Number(config.minVoiceMinutes ?? DEFAULT_MIN_VOICE_MINUTES);
    this.minVoiceMs = Number.isFinite(minutes) && minutes > 0
      ? minutes * 60_000
      : DEFAULT_MIN_VOICE_MINUTES * 60_000;

    this.rewardThreshold = Number(config.rewardThreshold ?? 7);
    this.sessions = new Map();

    // Tick ringan agar member yang sudah memenuhi durasi minimal langsung
    // mendapat progres tanpa harus menunggu keluar dari voice channel.
    this.tickTimer = setInterval(() => this.#tick(), TICK_INTERVAL_MS);
    this.tickTimer.unref?.();
  }

  getActiveSessionCount() {
    return this.sessions.size;
  }

  handleVoiceStateUpdate(oldState, newState) {
    const member = newState.member ?? oldState.member;

    // Semua bot wajib diabaikan, dan bot hanya melacak guild target.
    if (!member || member.user?.bot) {
      return;
    }

    if (member.guild.id !== this.config.guildId) {
      return;
    }

    const affectedChannels = new Map();

    for (const channel of [oldState.channel, newState.channel]) {
      if (channel) {
        affectedChannels.set(channel.id, channel);
      }
    }

    for (const channel of affectedChannels.values()) {
      this.evaluateChannel(channel);
    }
  }

  /**
   * Recovery saat startup: pastikan member yang sudah berada di voice channel
   * ter-cache, lalu mulai timer untuk channel yang valid.
   */
  async recoverGuild(guild) {
    const missingMemberIds = [];

    for (const state of guild.voiceStates.cache.values()) {
      if (!state.member) {
        missingMemberIds.push(state.id);
      }
    }

    if (missingMemberIds.length > 0) {
      try {
        await guild.members.fetch({ user: missingMemberIds });
      } catch (bulkError) {
        // Fallback satu per satu agar satu member yang gagal tidak
        // menggagalkan cache member voice lainnya.
        await Promise.all(
          missingMemberIds.map((userId) =>
            guild.members.fetch(userId).catch(() => null),
          ),
        );
        this.logger.warn(
          `[voice] Bulk fetch member voice gagal (${bulkError.message}); fallback per-member digunakan.`,
        );
      }
    }

    let voiceChannelCount = 0;

    for (const channel of guild.channels.cache.values()) {
      if (!channel.isVoiceBased()) {
        continue;
      }

      this.evaluateChannel(channel);
      voiceChannelCount += 1;
    }

    this.logger.info(
      `[voice] Recovery selesai. ${voiceChannelCount} voice channel diperiksa, ${this.sessions.size} sesi timer aktif.`,
    );
  }

  evaluateChannel(channel) {
    if (!channel?.guild || channel.guild.id !== this.config.guildId) {
      return;
    }

    const humans = channel.members.filter((member) => !member.user.bot);
    const isAfkChannel = channel.id === channel.guild.afkChannelId;
    const isValidSession = !isAfkChannel && humans.size >= 2;

    if (isValidSession) {
      for (const member of humans.values()) {
        this.#startSession(member);
      }
    } else {
      for (const member of humans.values()) {
        const session = this.sessions.get(member.id);

        if (session?.channelId === channel.id) {
          this.#finalizeSession(member.id, 'channel tidak lagi valid');
        }
      }
    }

    // Timer milik user yang sudah tidak ada di channel ini juga harus
    // dievaluasi/dihentikan.
    for (const [userId, session] of this.sessions.entries()) {
      if (session.channelId === channel.id && !humans.has(userId)) {
        this.#finalizeSession(userId, 'keluar dari channel');
      }
    }
  }

  handleChannelDelete(channel) {
    for (const [userId, session] of this.sessions.entries()) {
      if (session.channelId === channel.id) {
        this.#finalizeSession(userId, 'channel dihapus');
      }
    }
  }

  handleGuildMemberRemove(member) {
    if (member.guild.id === this.config.guildId) {
      this.#finalizeSession(member.id, 'keluar dari server');
    }
  }

  /**
   * Memberikan role reward jika user sudah memenuhi ambang batas dan belum
   * ditandai memiliki role. Dipakai oleh tracker, command admin, dan recovery
   * hadiah.
   */
  async awardRoleIfEligible(guild, userId, source = 'Progres voice tercapai') {
    // Fallback ke GUILD_ID dari .env jika interaction.guild tidak tersedia
    // (misalnya cache guild belum siap atau command dijalankan dari konteks
    // tanpa guild).
    const targetGuild =
      guild ??
      this.client.guilds.cache.get(this.config.guildId) ??
      (await this.client.guilds.fetch(this.config.guildId).catch(() => null));

    if (!targetGuild) {
      this.logger.error(
        `[reward] Guild tidak ditemukan. interaction guild kosong dan GUILD_ID=${this.config.guildId} tidak bisa diakses bot.`,
      );
      return { awarded: false, reason: 'guild-not-found' };
    }

    const row = this.db.getUser(userId);

    if (!row || row.total_hari < this.rewardThreshold) {
      return { awarded: false, reason: 'not-eligible' };
    }

    if (row.has_role === 1) {
      return { awarded: false, reason: 'already-has-role' };
    }

    let role = targetGuild.roles.cache.get(this.config.rewardRoleId);

    if (!role) {
      role = await targetGuild.roles.fetch(this.config.rewardRoleId).catch(() => null);
    }

    if (!role) {
      this.logger.error(
        `[reward] Role ${this.config.rewardRoleId} tidak ditemukan di guild ${targetGuild.id}.`,
      );
      return { awarded: false, reason: 'role-not-found' };
    }

    let member = targetGuild.members.cache.get(userId);

    if (!member) {
      member = await targetGuild.members.fetch(userId).catch(() => null);
    }

    if (!member) {
      this.logger.warn(
        `[reward] Member ${userId} tidak ditemukan di guild ${targetGuild.id}; role belum bisa diberikan.`,
      );
      return { awarded: false, reason: 'member-not-found' };
    }

    try {
      if (!member.roles.cache.has(role.id)) {
        await member.roles.add(role, source);
      }

      this.db.markRoleGranted(userId);

      await this.#sendLog(
        new EmbedBuilder()
          .setColor(role.color || COLORS.brand)
          .setAuthor(
            authorLine('REWARD', targetGuild.iconURL({ size: 128 })),
          )
          .setTitle('Role diberikan')
          .setDescription(
            `<@${userId}> genap **${row.total_hari} hari** aktif voice. Role **${role.name}** sudah ditambahkan.`,
          )
          .setThumbnail(member.displayAvatarURL({ size: 256 }))
          .addFields(
            { name: 'Hari aktif', value: `${row.total_hari}`, inline: true },
            { name: 'Syarat', value: `${this.rewardThreshold} hari`, inline: true },
            { name: 'Tanggal', value: formatDateID(getTodayInJakarta()), inline: true },
          )
          .setFooter({
            text: `Kesatria Voice · ${formatTimeWIB()}`,
          }),
      );

      this.logger.info(`[reward] Role Kesatria Voice diberikan kepada ${userId}.`);
      return { awarded: true, roleName: role.name };
    } catch (error) {
      this.logger.error(`[reward] Gagal memberi role kepada ${userId}: ${error.message}`);
      return { awarded: false, reason: 'discord-error', error };
    }
  }

  #startSession(member) {
    const channelId = member.voice?.channelId;

    if (!channelId) {
      return;
    }

    const existing = this.sessions.get(member.id);

    if (existing) {
      if (existing.channelId === channelId) {
        return;
      }

      // Pindah channel dihitung sebagai sesi baru.
      this.#finalizeSession(member.id, 'pindah channel');
    }

    this.sessions.set(member.id, {
      guildId: member.guild.id,
      channelId,
      startTime: Date.now(),
      // Sesi panjang yang melewati tengah malam tetap bisa mendapat progres
      // untuk tanggal baru, tetapi tidak pernah dua kali untuk tanggal yang sama.
      creditedDates: new Set(),
    });
  }

  #finalizeSession(userId, reason) {
    const session = this.sessions.get(userId);

    if (!session) {
      return;
    }

    this.sessions.delete(userId);

    const elapsed = Date.now() - session.startTime;

    if (elapsed >= this.minVoiceMs) {
      this.#creditSession(userId, session, reason);
    }
  }

  #tick() {
    const now = Date.now();

    for (const [userId, session] of this.sessions.entries()) {
      if (now - session.startTime >= this.minVoiceMs) {
        this.#creditSession(userId, session, 'durasi minimal tercapai');
      }
    }
  }

  #creditSession(userId, session, reason) {
    const today = getTodayInJakarta();

    if (session.creditedDates.has(today)) {
      return;
    }

    try {
      const { incremented, progress } = this.db.recordActiveDay(userId, today);
      session.creditedDates.add(today);

      if (!incremented) {
        return;
      }

      this.logger.info(
        `[voice] ${userId} mendapat +1 hari (total ${progress.total_hari}) via ${reason}.`,
      );

      const guild = this.client.guilds.cache.get(session.guildId);

      if (guild) {
        void this.#handleProgressIncrement(guild, userId, progress).catch((error) => {
          this.logger.error(
            `[reward] Gagal memproses reward untuk ${userId}: ${error.stack ?? error.message}`,
          );
        });
      }
    } catch (error) {
      this.logger.error(`[voice] Gagal mencatat progres ${userId}: ${error.message}`);
    }
  }

  async #handleProgressIncrement(guild, userId, progress) {
    if (
      progress.total_hari < this.rewardThreshold ||
      progress.has_role === 1
    ) {
      return;
    }

    await this.awardRoleIfEligible(guild, userId, 'Mencapai 7 hari aktif voice');
  }

  async #sendLog(embed) {
    if (!this.config.logChannelId) {
      return;
    }

    try {
      const channel =
        this.client.channels.cache.get(this.config.logChannelId) ??
        (await this.client.channels.fetch(this.config.logChannelId).catch(() => null));

      if (!channel?.isTextBased()) {
        this.logger.warn(
          `[log] Channel ${this.config.logChannelId} tidak ditemukan atau bukan channel teks.`,
        );
        return;
      }

      await channel.send({ embeds: [embed] });
    } catch (error) {
      this.logger.warn(`[log] Gagal mengirim notifikasi: ${error.message}`);
    }
  }

  stop() {
    clearInterval(this.tickTimer);
    this.sessions.clear();
  }
}
