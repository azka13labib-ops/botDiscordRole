import path from 'node:path';
import {
  createDatabase,
  getTodayInJakarta,
  isValidDateString,
} from '../src/database.js';

const [command, ...args] = process.argv.slice(2);
const dbPath = process.env.DB_PATH ? path.resolve(process.env.DB_PATH) : undefined;
const db = createDatabase(dbPath);

try {
  switch (command) {
    case 'list':
      listRows();
      break;
    case 'get':
      requireArgs(args, 1, 'get <user_id>');
      printRow(db.getUser(args[0]));
      break;
    case 'set':
      setProgress(args);
      break;
    case 'backdate':
      backdateProgress(args);
      break;
    case 'role':
      setRoleFlag(args);
      break;
    case 'reset':
      requireArgs(args, 1, 'reset <user_id>');
      printRow(db.resetProgress(args[0]));
      break;
    case 'delete':
      deleteRow(args);
      break;
    case 'today':
      console.log(`Tanggal WIB hari ini: ${getTodayInJakarta()}`);
      break;
    default:
      usage();
      process.exitCode = 1;
  }
} catch (error) {
  console.error(`❌ ${error.message}`);
  process.exitCode = 1;
} finally {
  db.close();
}

function listRows() {
  const rows = db.raw
    .prepare(
      `SELECT user_id, total_hari, last_active_date, has_role
       FROM voice_progress
       ORDER BY user_id ASC`,
    )
    .all();

  if (rows.length === 0) {
    console.log('(database kosong)');
    return;
  }

  console.table(rows);
}

function setProgress(args) {
  requireArgs(args, 2, 'set <user_id> <total_hari> [YYYY-MM-DD]');

  const [userId, totalRaw, dateRaw] = args;
  const totalHari = Number(totalRaw);
  const lastActiveDate = dateRaw ?? getTodayInJakarta();

  if (!Number.isInteger(totalHari) || totalHari < 0) {
    throw new Error('total_hari harus bilangan bulat >= 0.');
  }

  if (!isValidDateString(lastActiveDate)) {
    throw new Error('Tanggal harus valid dengan format YYYY-MM-DD.');
  }

  const row = db.setProgress(userId, totalHari, lastActiveDate);
  console.log('✅ Progres diperbarui:');
  printRow(row);
}

function backdateProgress(args) {
  requireArgs(args, 3, 'backdate <user_id> <total_hari> <days_ago>');

  const [userId, totalRaw, daysAgoRaw] = args;
  const totalHari = Number(totalRaw);
  const daysAgo = Number(daysAgoRaw);

  if (!Number.isInteger(totalHari) || totalHari < 0) {
    throw new Error('total_hari harus bilangan bulat >= 0.');
  }

  if (!Number.isInteger(daysAgo) || daysAgo < 0) {
    throw new Error('days_ago harus bilangan bulat >= 0.');
  }

  const [year, month, day] = getTodayInJakarta().split('-').map(Number);
  const lastActiveDate = new Date(Date.UTC(year, month - 1, day - daysAgo))
    .toISOString()
    .slice(0, 10);

  const row = db.setProgress(userId, totalHari, lastActiveDate);
  console.log(`✅ Progres diperbarui (last_active_date = ${daysAgo} hari lalu):`);
  printRow(row);
}

function setRoleFlag(args) {
  requireArgs(args, 2, 'role <user_id> <0|1>');

  const [userId, flagRaw] = args;

  if (flagRaw !== '0' && flagRaw !== '1') {
    throw new Error('Flag role harus 0 atau 1.');
  }

  db.raw
    .prepare(
      `INSERT INTO voice_progress (user_id, total_hari, last_active_date, has_role)
       VALUES (?, 0, NULL, ?)
       ON CONFLICT(user_id) DO UPDATE SET has_role = excluded.has_role`,
    )
    .run(userId, Number(flagRaw));

  console.log('✅ Flag has_role diperbarui:');
  printRow(db.getUser(userId));
  console.log('Catatan: ini hanya mengubah database, bukan role Discord asli.');
}

function deleteRow(args) {
  requireArgs(args, 1, 'delete <user_id>');

  const result = db.raw
    .prepare('DELETE FROM voice_progress WHERE user_id = ?')
    .run(args[0]);

  if (result.changes === 0) {
    throw new Error(`User ${args[0]} tidak ditemukan.`);
  }

  console.log(`✅ Baris user ${args[0]} dihapus.`);
}

function printRow(row) {
  if (!row) {
    console.log('(user tidak ditemukan)');
    return;
  }

  console.log(JSON.stringify(row, null, 2));
}

function requireArgs(args, count, format) {
  if (args.length < count) {
    throw new Error(`Argumen kurang. Contoh: node scripts/db-tools.js ${format}`);
  }
}

function usage() {
  console.log(`
Kesatria Voice — Database Tools

Usage:
  npm run db -- list
  npm run db -- get <user_id>
  npm run db -- set <user_id> <total_hari> [YYYY-MM-DD]
  npm run db -- backdate <user_id> <total_hari> <days_ago>
  npm run db -- role <user_id> <0|1>
  npm run db -- reset <user_id>
  npm run db -- delete <user_id>
  npm run db -- today

Catatan:
  - "set" hanya mengubah total_hari dan last_active_date.
  - "role" hanya mengubah flag database, bukan role Discord asli.
  - Default database: voice_tracker.db di root proyek.
  - Bisa gunakan DB_PATH untuk database lain.
`);
}
