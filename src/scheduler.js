import cron from 'node-cron';
import { EmbedBuilder } from 'discord.js';
import { diffCalendarDays, getTodayInJakarta } from './database.js';
import { COLORS, authorLine, formatDateID } from './ui.js';

export const DAILY_CHECK_CRON = '0 0 * * *';

/**
 * Mengecek seluruh user yang masih punya tabungan atau role. User yang bolos
 * dua hari kalender penuh berturut-turut akan kehilangan role dan seluruh
 * progresnya.
 */
export async function runDailyAbsenceCheck({ client, db, config, logger = console }) {
  const today = getTodayInJakarta();
  const rows = db.getUsersForDailyCheck();

  const summary = {
    today,
    checked: rows.length,
    resetCount: 0,
    safeCount: 0,
    skippedCount: 0,
    roleRemovalErrors: 0,
    resets: [],
    guildAvailable: true,
  };

  if (rows.length === 0) {
    return summary;
  }

  let guild = client.guilds.cache.get(config.guildId);

  if (!guild) {
    guild = await client.guilds.fetch(config.guildId).catch(() => null);
  }

  if (!guild) {
    summary.guildAvailable = false;
    logger.error(
      `[cron] Guild ${config.guildId} tidak ditemukan. Pengecekan dibatalkan agar progres tidak direset tanpa bisa mencabut role.`,
    );
    return summary;
  }

  for (const row of rows) {
    if (!row.last_active_date) {
      summary.skippedCount += 1;
      logger.warn(
        `[cron] User ${row.user_id} punya progres/role tetapi last_active_date kosong; dilewati.`,
      );
      continue;
    }

    let daysMissed;

    try {
      daysMissed = diffCalendarDays(today, row.last_active_date) - 1;
    } catch (error) {
      summary.skippedCount += 1;
      logger.warn(`[cron] Tanggal user ${row.user_id} tidak valid: ${error.message}`);
      continue;
    }

    // Bolos 0 atau 1 hari penuh masih aman.
    if (daysMissed < 2) {
      summary.safeCount += 1;
      continue;
    }

    let member = null;

    if (guild) {
      member = guild.members.cache.get(row.user_id);

      if (!member) {
        member = await guild.members.fetch(row.user_id).catch(() => null);
      }
    }

    let roleRemoved = false;
    let roleRemovalFailed = false;

    if (member && row.has_role === 1) {
      try {
        if (member.roles.cache.has(config.rewardRoleId)) {
          await member.roles.remove(
            config.rewardRoleId,
            'Kesatria Voice: tidak aktif voice 2 hari penuh berturut-turut',
          );
          roleRemoved = true;
        }
      } catch (error) {
        roleRemovalFailed = true;
        summary.roleRemovalErrors += 1;
        logger.error(
          `[cron] Gagal mencabut role dari ${row.user_id}: ${error.message}`,
        );
      }
    }

    // Reset tetap dilakukan meski member sudah keluar server atau role gagal
    // dicabut, sesuai aturan bisnis.
    db.resetProgress(row.user_id);
    summary.resetCount += 1;
    summary.resets.push({
      userId: row.user_id,
      daysMissed,
      memberFound: Boolean(member),
      roleRemoved,
      roleRemovalFailed,
      totalBefore: row.total_hari,
      lastActiveDate: row.last_active_date,
    });

    logger.info(
      `[cron] Reset progres ${row.user_id}: bolos ${daysMissed} hari penuh.`,
    );

    if (guild) {
      const roleStatus = row.has_role !== 1
        ? 'Tidak ada role tercatat'
        : roleRemovalFailed
          ? 'Gagal dicabut, cek permission bot'
          : !member
            ? 'Member sudah keluar'
            : roleRemoved
              ? 'Dicabut'
              : 'Tidak ada di member';

      await sendResetLog({
        client,
        config,
        userId: row.user_id,
        daysMissed,
        totalBefore: row.total_hari,
        lastActiveDate: row.last_active_date,
        roleStatus,
        logger,
      });
    }
  }

  return summary;
}

export function startDailyScheduler(options) {
  const logger = options.logger ?? console;

  const task = cron.schedule(
    DAILY_CHECK_CRON,
    () => {
      logger.info('[cron] Menjalankan pengecekan bolos harian (00:00 WIB)...');

      runDailyAbsenceCheck(options)
        .then((summary) => {
          logger.info(
            `[cron] Selesai: ${summary.checked} dicek, ${summary.resetCount} direset, ${summary.safeCount} aman.`,
          );
        })
        .catch((error) => {
          logger.error(`[cron] Pengecekan bolos gagal: ${error.stack ?? error.message}`);
        });
    },
    { timezone: 'Asia/Jakarta' },
  );

  logger.info('[cron] Penjadwal pengecekan bolos aktif: 00:00 Asia/Jakarta.');
  return task;
}

async function sendResetLog({
  client,
  config,
  userId,
  daysMissed,
  totalBefore,
  lastActiveDate,
  roleStatus,
  logger,
}) {
  if (!config.logChannelId) {
    return;
  }

  try {
    const channel =
      client.channels.cache.get(config.logChannelId) ??
      (await client.channels.fetch(config.logChannelId).catch(() => null));

    if (!channel?.isTextBased()) {
      return;
    }

    const embed = new EmbedBuilder()
      .setColor(COLORS.danger)
      .setAuthor(authorLine('RESET', channel.guild?.iconURL?.({ size: 128 })))
      .setTitle('Progres dikembalikan ke nol')
      .setDescription(
        `<@${userId}> tidak masuk voice selama **${daysMissed} hari penuh** berturut-turut. Progres dihapus dan role dilepas.`,
      )
      .addFields(
        { name: 'Total sebelumnya', value: `${totalBefore ?? 0} hari`, inline: true },
        { name: 'Terakhir aktif', value: formatDateID(lastActiveDate), inline: true },
        { name: 'Status role', value: roleStatus, inline: true },
      )
      .setFooter({ text: 'Pengecekan harian · 00:00 WIB' });

    await channel.send({ embeds: [embed] });
  } catch (error) {
    logger.warn(`[cron] Gagal mengirim log reset: ${error.message}`);
  }
}
