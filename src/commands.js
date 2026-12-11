import {
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  REST,
  Routes,
  SlashCommandBuilder,
} from 'discord.js';
import {
  diffCalendarDays,
  getTodayInJakarta,
  isValidDateString,
} from './database.js';
import { runDailyAbsenceCheck } from './scheduler.js';
import {
  COLORS,
  authorLine,
  formatDateID,
  formatDuration,
  formatTimeWIB,
  progressBar,
} from './ui.js';

export const commands = [
  new SlashCommandBuilder()
    .setName('progress')
    .setDescription('Lihat progres Kesatria Voice kamu'),
  new SlashCommandBuilder()
    .setName('admin-voice')
    .setDescription('Perintah admin untuk mengatur dan mengecek progres voice')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand((subcommand) =>
      subcommand
        .setName('set')
        .setDescription('Atur total hari dan tanggal aktif terakhir seorang member')
        .addUserOption((option) =>
          option
            .setName('user')
            .setDescription('Member yang ingin diatur')
            .setRequired(true),
        )
        .addIntegerOption((option) =>
          option
            .setName('total_hari')
            .setDescription('Jumlah hari aktif yang disimpan')
            .setRequired(true)
            .setMinValue(0)
            .setMaxValue(100_000),
        )
        .addStringOption((option) =>
          option
            .setName('last_active_date')
            .setDescription('Tanggal aktif terakhir, format YYYY-MM-DD (default: hari ini WIB)')
            .setRequired(false)
            .setMinLength(10)
            .setMaxLength(10),
        ),
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('force-check')
        .setDescription('Jalankan pengecekan bolos harian sekarang juga'),
    ),
];

export async function registerCommands(client, config, logger = console) {
  const rest = new REST({ version: '10' }).setToken(config.token);
  const body = commands.map((command) => command.toJSON());

  const route = config.guildId
    ? Routes.applicationGuildCommands(client.user.id, config.guildId)
    : Routes.applicationCommands(client.user.id);

  await rest.put(route, { body });

  logger.info(
    `[commands] ${body.length} slash command terdaftar${config.guildId ? ` di guild ${config.guildId}` : ' secara global'}.`,
  );
}

export async function handleInteraction(interaction, context) {
  if (!interaction.isChatInputCommand()) {
    return;
  }

  try {
    if (interaction.commandName === 'progress') {
      await handleProgress(interaction, context);
      return;
    }

    if (interaction.commandName === 'admin-voice') {
      await handleAdminVoice(interaction, context);
    }
  } catch (error) {
    context.logger.error(
      `[commands] Error pada /${interaction.commandName}: ${error.stack ?? error.message}`,
    );
    await sendError(
      interaction,
      'Ada yang gagal diproses. Detailnya sudah tercatat di log bot.',
    );
  }
}

async function handleProgress(interaction, { db, config }) {
  const today = getTodayInJakarta();
  const row = db.getUser(interaction.user.id);

  const totalHari = row?.total_hari ?? 0;
  const hasRole = row?.has_role === 1;
  const lastActiveDate = row?.last_active_date ?? null;
  const threshold = config.rewardThreshold;
  const safeMisses = getRemainingSafeMisses(lastActiveDate, today);
  const displayName = interaction.member?.displayName ?? interaction.user.username;
  const roleName =
    interaction.guild?.roles.cache.get(config.rewardRoleId)?.name ?? 'Kesatria Voice';

  const embed = new EmbedBuilder()
    .setColor(hasRole ? COLORS.success : COLORS.brand)
    .setAuthor(authorLine('PROGRES', interaction.guild?.iconURL({ size: 128 })))
    .setTitle(displayName)
    .setThumbnail(interaction.user.displayAvatarURL({ size: 256 }))
    .setDescription(
      [
        `\`${progressBar(totalHari, threshold)}\`   **${totalHari} / ${threshold} hari**`,
        '',
        describeProgress(totalHari, threshold, hasRole, roleName, config),
      ].join('\n'),
    )
    .addFields(
      {
        name: 'Hari aktif',
        value: `**${totalHari}** dari ${threshold}`,
        inline: true,
      },
      {
        name: 'Status role',
        value: hasRole ? 'Aktif' : 'Belum aktif',
        inline: true,
      },
      {
        name: 'Terakhir tercatat',
        value: formatDateID(lastActiveDate, 'Belum pernah'),
        inline: true,
      },
      {
        name: 'Toleransi absen',
        value: describeTolerance(safeMisses),
        inline: true,
      },
    )
    .setFooter({
      text: `Data per ${formatDateID(today)}, ${formatTimeWIB()} · Sesi dihitung setelah ${formatDuration(config.minVoiceMinutes)}`,
    });

  await interaction.reply({ embeds: [embed] });
}

function describeProgress(totalHari, threshold, hasRole, roleName, config) {
  if (hasRole) {
    return `Role **${roleName}** sudah aktif. Absen dua hari penuh berturut-turut akan melepas role dan mengembalikan progres ke nol.`;
  }

  if (totalHari >= threshold) {
    return `Ambang tercapai. Role **${roleName}** akan diberikan pada pengecekan berikutnya.`;
  }

  if (totalHari === 0) {
    return `Belum ada hari tercatat. Masuk voice bareng minimal satu orang lain selama ${formatDuration(config.minVoiceMinutes)} untuk mulai.`;
  }

  const sisa = threshold - totalHari;
  return `Kurang **${sisa} hari** lagi untuk membuka role **${roleName}**.`;
}

function describeTolerance(safeMisses) {
  if (safeMisses >= 2) {
    return 'Aman, boleh absen 1 hari';
  }

  if (safeMisses === 1) {
    return 'Sisa 1 hari';
  }

  return 'Lewat batas, menunggu reset';
}

async function handleAdminVoice(interaction, context) {
  const { db, config, tracker, logger } = context;
  const adminUserIds = config.adminUserIds ?? [];

  // Kalau ADMIN_USER_IDS diisi, hanya ID tersebut yang boleh memakai command
  // ini, meskipun member lain punya permission Administrator.
  if (adminUserIds.length > 0 && !adminUserIds.includes(interaction.user.id)) {
    logger.warn(
      `[commands] ${interaction.user.tag} (${interaction.user.id}) mencoba /admin-voice tanpa izin.`,
    );
    await interaction.reply({
      content: 'Command ini tidak tersedia untuk akun kamu.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
    await interaction.reply({
      content: 'Command ini hanya bisa digunakan oleh Administrator.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const subcommand = interaction.options.getSubcommand();
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  if (subcommand === 'set') {
    const target = interaction.options.getUser('user', true);
    const totalHari = interaction.options.getInteger('total_hari', true);
    const lastActiveDate =
      interaction.options.getString('last_active_date') ?? getTodayInJakarta();

    if (!isValidDateString(lastActiveDate)) {
      await interaction.editReply({
        content: '`last_active_date` harus berupa tanggal valid dengan format `YYYY-MM-DD`.',
      });
      return;
    }

    const updated = db.setProgress(target.id, totalHari, lastActiveDate);

    let rewardStatus = 'Belum memenuhi syarat';
    let rewardWarning = null;

    if (totalHari >= config.rewardThreshold && updated.has_role === 0) {
      const reward = await tracker.awardRoleIfEligible(
        interaction.guild,
        target.id,
        `Admin set progres oleh ${interaction.user.tag}`,
      );

      if (reward.awarded) {
        rewardStatus = `Diberikan (${reward.roleName ?? 'Kesatria Voice'})`;
      } else if (reward.reason === 'already-has-role') {
        rewardStatus = 'Sudah aktif';
      } else {
        rewardStatus = 'Tertunda';
        rewardWarning = describeRewardFailure(reward.reason);
        logger.warn(
          `[commands] Admin set untuk ${target.id}: reward gagal (${reward.reason}). Guild interaction=${interaction.guildId ?? '-'}, GUILD_ID=${config.guildId}.`,
        );
      }
    } else if (totalHari >= config.rewardThreshold) {
      rewardStatus = 'Sudah aktif';
    }

    const embed = new EmbedBuilder()
      .setColor(rewardWarning ? COLORS.danger : COLORS.success)
      .setAuthor(
        authorLine('ADMIN', interaction.guild?.iconURL({ size: 128 })),
      )
      .setTitle('Progres diperbarui')
      .setDescription(
        `<@${target.id}> tercatat **${totalHari} hari** dengan aktivitas terakhir ${formatDateID(lastActiveDate)}.`,
      )
      .addFields(
        { name: 'Total hari', value: `${totalHari} / ${config.rewardThreshold}`, inline: true },
        { name: 'Terakhir aktif', value: formatDateID(lastActiveDate), inline: true },
        { name: 'Status role', value: rewardStatus, inline: true },
        { name: 'Diubah oleh', value: `<@${interaction.user.id}>`, inline: true },
      )
      .setFooter({
        text: `${formatDateID(getTodayInJakarta())}, ${formatTimeWIB()}`,
      });

    if (rewardWarning) {
      embed.addFields({ name: 'Yang perlu dicek', value: rewardWarning, inline: false });
    }

    await interaction.editReply({ embeds: [embed] });
    return;
  }

  if (subcommand === 'force-check') {
    logger.info(`[commands] Force-check dijalankan oleh ${interaction.user.tag}.`);

    const summary = await runDailyAbsenceCheck({
      client: context.client,
      db,
      config,
      logger,
    });

    const resetLines = summary.resets.slice(0, 15).map((reset) => {
      const roleNote = reset.roleRemoved
        ? 'role dicabut'
        : reset.roleRemovalFailed
          ? 'role gagal dicabut'
          : reset.memberFound
            ? 'role tidak ada di member'
            : 'sudah keluar server';

      return `• <@${reset.userId}> · ${reset.daysMissed} hari · ${roleNote}`;
    });

    if (summary.resets.length > 15) {
      resetLines.push(`• dan ${summary.resets.length - 15} user lainnya`);
    }

    const hasReset = summary.resetCount > 0;
    const embed = new EmbedBuilder()
      .setColor(
        !summary.guildAvailable ? COLORS.muted : hasReset ? COLORS.danger : COLORS.success,
      )
      .setAuthor(
        authorLine('ADMIN', interaction.guild?.iconURL({ size: 128 })),
      )
      .setTitle('Pengecekan bolos')
      .setDescription(
        hasReset
          ? `Dijalankan ${formatDateID(summary.today)}, ${formatTimeWIB()}. ${summary.resetCount} user melewati batas toleransi.`
          : summary.checked === 0
            ? `Dijalankan ${formatDateID(summary.today)}, ${formatTimeWIB()}. Belum ada user yang tercatat.`
            : `Dijalankan ${formatDateID(summary.today)}, ${formatTimeWIB()}. Semua progres masih aman.`,
      )
      .addFields(
        { name: 'Diperiksa', value: `${summary.checked} user`, inline: true },
        { name: 'Direset', value: `${summary.resetCount} user`, inline: true },
        { name: 'Aman', value: `${summary.safeCount} user`, inline: true },
        { name: 'Dilewati', value: `${summary.skippedCount} user`, inline: true },
      )
      .setFooter({ text: 'Pengecekan otomatis berjalan tiap 00:00 WIB' });

    if (summary.roleRemovalErrors > 0) {
      embed.addFields({
        name: 'Role gagal dicabut',
        value: `${summary.roleRemovalErrors} user. Periksa permission Manage Roles dan posisi role bot.`,
        inline: false,
      });
    }

    if (resetLines.length > 0) {
      embed.addFields({
        name: 'Yang direset',
        value: resetLines.join('\n'),
        inline: false,
      });
    }

    if (!summary.guildAvailable) {
      embed.addFields({
        name: 'Dibatalkan',
        value: 'Guild tidak bisa diakses bot. Pengecekan dihentikan supaya role dan progres tidak berselisih.',
        inline: false,
      });
    }

    await interaction.editReply({ embeds: [embed] });
  }
}

function getRemainingSafeMisses(lastActiveDate, today) {
  if (!lastActiveDate) {
    return 2;
  }

  let elapsedDays;

  try {
    elapsedDays = Math.max(0, diffCalendarDays(today, lastActiveDate));
  } catch {
    return 2;
  }

  if (elapsedDays <= 1) {
    return 2;
  }

  if (elapsedDays === 2) {
    return 1;
  }

  return 0;
}

function describeRewardFailure(reason) {
  switch (reason) {
    case 'role-not-found':
      return 'Role reward tidak ditemukan. Periksa `REWARD_ROLE_ID` dan pastikan role masih ada.';
    case 'member-not-found':
      return 'Member tidak ditemukan di guild.';
    case 'guild-not-found':
      return 'Guild tidak ditemukan oleh bot.';
    case 'discord-error':
      return 'Discord menolak pemberian role. Periksa permission **Manage Roles** dan posisi role bot.';
    default:
      return `Reward tidak diberikan (${reason}).`;
  }
}

async function sendError(interaction, message) {
  const payload = { content: message, flags: MessageFlags.Ephemeral };

  if (interaction.deferred || interaction.replied) {
    await interaction.editReply({ content: message }).catch(() => null);
    return;
  }

  await interaction.reply(payload).catch(() => null);
}
