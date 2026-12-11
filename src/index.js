import 'dotenv/config';
import {
  ActivityType,
  Client,
  Events,
  GatewayIntentBits,
} from 'discord.js';
import { createDatabase, JAKARTA_TIME_ZONE } from './database.js';
import { VoiceTracker } from './tracker.js';
import { startDailyScheduler } from './scheduler.js';
import { handleInteraction, registerCommands } from './commands.js';

const logger = console;

function loadConfig() {
  const token = requiredEnv('DISCORD_TOKEN');
  const guildId = requiredEnv('GUILD_ID');
  const rewardRoleId = requiredEnv('REWARD_ROLE_ID');
  const autoRoleId = process.env.AUTO_ROLE_ID?.trim() || null;
  const logChannelId = process.env.LOG_CHANNEL_ID?.trim() || null;
  const minVoiceMinutes = Number(process.env.MIN_VOICE_MINUTES ?? 10);
  const adminUserIds = (process.env.ADMIN_USER_IDS ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter((id) => /^\d{17,20}$/.test(id));

  if (!Number.isFinite(minVoiceMinutes) || minVoiceMinutes <= 0) {
    throw new Error('MIN_VOICE_MINUTES harus berupa angka lebih besar dari 0.');
  }

  return {
    token,
    guildId,
    rewardRoleId,
    autoRoleId,
    logChannelId,
    adminUserIds,
    minVoiceMinutes,
    minVoiceMs: minVoiceMinutes * 60_000,
    rewardThreshold: 7,
    timeZone: JAKARTA_TIME_ZONE,
  };
}

function requiredEnv(name) {
  const value = process.env[name]?.trim();

  if (!value) {
    throw new Error(`Environment variable ${name} wajib diisi di file .env.`);
  }

  return value;
}

let config;

try {
  config = loadConfig();
} catch (error) {
  logger.error(`[startup] Konfigurasi tidak valid: ${error.message}`);
  process.exit(1);
}

const db = createDatabase();
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMembers,
  ],
});

const tracker = new VoiceTracker({
  client,
  db,
  config,
  logger,
});

let schedulerTask = null;
let shuttingDown = false;

logger.info(`[startup] Database SQLite: ${db.path}`);

client.once(Events.ClientReady, (readyClient) => {
  void bootstrap(readyClient);
});

client.on(Events.VoiceStateUpdate, (oldState, newState) => {
  try {
    tracker.handleVoiceStateUpdate(oldState, newState);
  } catch (error) {
    logger.error(`[voice] VoiceStateUpdate error: ${error.stack ?? error.message}`);
  }
});

client.on(Events.ChannelDelete, (channel) => {
  try {
    tracker.handleChannelDelete(channel);
  } catch (error) {
    logger.error(`[voice] ChannelDelete error: ${error.stack ?? error.message}`);
  }
});

client.on(Events.GuildMemberRemove, (member) => {
  try {
    tracker.handleGuildMemberRemove(member);
  } catch (error) {
    logger.error(`[voice] GuildMemberRemove error: ${error.stack ?? error.message}`);
  }
});

client.on(Events.GuildMemberAdd, (member) => {
  void handleAutoRole(member);
});

client.on(Events.InteractionCreate, (interaction) => {
  void handleInteraction(interaction, {
    client,
    db,
    config,
    tracker,
    logger,
  });
});

client.on(Events.Warn, (message) => {
  logger.warn(`[discord] ${message}`);
});

client.on(Events.Error, (error) => {
  logger.error(`[discord] Client error: ${error.stack ?? error.message}`);
});

async function handleAutoRole(member) {
  if (!config.autoRoleId || member.user.bot) {
    return;
  }

  if (member.guild.id !== config.guildId) {
    return;
  }

  try {
    const role =
      member.guild.roles.cache.get(config.autoRoleId) ??
      (await member.guild.roles.fetch(config.autoRoleId).catch(() => null));

    if (!role) {
      logger.error(
        `[autorole] Role ${config.autoRoleId} tidak ditemukan di guild ${member.guild.id}.`,
      );
      return;
    }

    if (member.roles.cache.has(role.id)) {
      return;
    }

    await member.roles.add(role, 'Auto role untuk member baru');
    logger.info(
      `[autorole] ${member.user.tag} (${member.id}) mendapat role ${role.name}.`,
    );
  } catch (error) {
    logger.error(
      `[autorole] Gagal memberi role ke ${member.user.tag}: ${error.message}`,
    );
  }
}

async function bootstrap(readyClient) {
  try {
    logger.info(`[startup] Login sebagai ${readyClient.user.tag}.`);

    if (config.autoRoleId && config.autoRoleId === config.rewardRoleId) {
      logger.warn(
        '[autorole] AUTO_ROLE_ID sama dengan REWARD_ROLE_ID. Member baru akan langsung mendapat role reward; sebaiknya gunakan role berbeda.',
      );
    }

    await readyClient.user.setPresence({
      status: 'online',
      activities: [{ name: 'Kesatria Voice', type: ActivityType.Watching }],
    });

    try {
      await registerCommands(readyClient, config, logger);
    } catch (error) {
      logger.error(
        `[commands] Gagal mendaftarkan slash command: ${error.stack ?? error.message}`,
      );
    }

    let guild = readyClient.guilds.cache.get(config.guildId);

    if (!guild) {
      guild = await readyClient.guilds.fetch(config.guildId).catch(() => null);
    }

    if (!guild) {
      logger.error(
        `[startup] Guild ${config.guildId} tidak ditemukan. Pastikan GUILD_ID benar dan bot sudah masuk ke server.`,
      );
    } else {
      logger.info(`[startup] Guild target: ${guild.name} (${guild.id}).`);
      await tracker.recoverGuild(guild);
    }

    if (config.adminUserIds.length > 0) {
      logger.info(
        `[startup] Admin command dibatasi untuk ${config.adminUserIds.length} user: ${config.adminUserIds.join(', ')}.`,
      );
    } else {
      logger.warn(
        '[startup] ADMIN_USER_IDS kosong. Semua member dengan permission Administrator bisa memakai /admin-voice.',
      );
    }

    schedulerTask = startDailyScheduler({ client, db, config, logger });
  } catch (error) {
    logger.error(`[startup] Bootstrap gagal: ${error.stack ?? error.message}`);
  }
}

client.login(config.token).catch((error) => {
  logger.error(`[startup] Login Discord gagal: ${error.message}`);
  void shutdown('login-failed', 1);
});

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});

process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});

process.on('unhandledRejection', (reason) => {
  logger.error('[process] Unhandled rejection:', reason);
});

process.on('uncaughtException', (error) => {
  logger.error(`[process] Uncaught exception: ${error.stack ?? error.message}`);
  void shutdown('uncaught-exception', 1);
});

async function shutdown(signal, exitCode = 0) {
  if (shuttingDown) {
    return;
  }

  shuttingDown = true;
  logger.info(`[shutdown] Menerima ${signal}; menutup bot...`);

  try {
    schedulerTask?.stop();
    tracker.stop();
    await client.destroy();
    db.close();
  } catch (error) {
    logger.error(`[shutdown] Error saat menutup: ${error.message}`);
  } finally {
    process.exit(exitCode);
  }
}
