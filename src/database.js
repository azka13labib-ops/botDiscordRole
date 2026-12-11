import Database from 'better-sqlite3';
import { fileURLToPath } from 'node:url';

const DEFAULT_DB_PATH = fileURLToPath(new URL('../voice_tracker.db', import.meta.url));
const DAY_MS = 24 * 60 * 60 * 1000;
const JAKARTA_TIME_ZONE = 'Asia/Jakarta';

/**
 * Mengembalikan tanggal kalender hari ini di zona Asia/Jakarta dengan format
 * YYYY-MM-DD. Format ini sengaja dipakai agar perbandingan tanggal tidak
 * terpengaruh oleh zona waktu mesin tempat bot berjalan.
 */
export function getTodayInJakarta(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: JAKARTA_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);

  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function isValidDateString(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }

  const [year, month, day] = value.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));

  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

/**
 * Selisih hari kalender antara dua tanggal YYYY-MM-DD. Hasil positif berarti
 * `later` lebih baru daripada `earlier`.
 */
export function diffCalendarDays(later, earlier) {
  if (!isValidDateString(later) || !isValidDateString(earlier)) {
    throw new Error(`Tanggal tidak valid: ${later} / ${earlier}`);
  }

  const [laterYear, laterMonth, laterDay] = later.split('-').map(Number);
  const [earlierYear, earlierMonth, earlierDay] = earlier.split('-').map(Number);

  const laterUtc = Date.UTC(laterYear, laterMonth - 1, laterDay);
  const earlierUtc = Date.UTC(earlierYear, earlierMonth - 1, earlierDay);

  return Math.round((laterUtc - earlierUtc) / DAY_MS);
}

/**
 * Membuat koneksi SQLite dan menyiapkan seluruh query yang dipakai bot.
 * Tabel dibuat otomatis saat startup.
 */
export function createDatabase(dbPath = DEFAULT_DB_PATH) {
  const db = new Database(dbPath);

  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');

  db.exec(`
    CREATE TABLE IF NOT EXISTS voice_progress (
      user_id TEXT PRIMARY KEY,
      total_hari INTEGER NOT NULL DEFAULT 0,
      last_active_date TEXT NULL,
      has_role INTEGER NOT NULL DEFAULT 0
    );
  `);

  const statements = {
    getUser: db.prepare(`
      SELECT user_id, total_hari, last_active_date, has_role
      FROM voice_progress
      WHERE user_id = ?
    `),
    insertUser: db.prepare(`
      INSERT INTO voice_progress (user_id, total_hari, last_active_date, has_role)
      VALUES (?, 0, NULL, 0)
      ON CONFLICT(user_id) DO NOTHING
    `),
    addDay: db.prepare(`
      UPDATE voice_progress
      SET total_hari = total_hari + 1,
          last_active_date = ?
      WHERE user_id = ?
    `),
    setProgress: db.prepare(`
      INSERT INTO voice_progress (user_id, total_hari, last_active_date, has_role)
      VALUES (@userId, @totalHari, @lastActiveDate, 0)
      ON CONFLICT(user_id) DO UPDATE SET
        total_hari = excluded.total_hari,
        last_active_date = excluded.last_active_date
    `),
    markRoleGranted: db.prepare(`
      UPDATE voice_progress
      SET has_role = 1
      WHERE user_id = ?
    `),
    resetProgress: db.prepare(`
      UPDATE voice_progress
      SET total_hari = 0,
          last_active_date = NULL,
          has_role = 0
      WHERE user_id = ?
    `),
    usersForDailyCheck: db.prepare(`
      SELECT user_id, total_hari, last_active_date, has_role
      FROM voice_progress
      WHERE total_hari > 0 OR has_role = 1
      ORDER BY user_id ASC
    `),
  };

  const recordActiveDay = db.transaction((userId, date) => {
    if (!isValidDateString(date)) {
      throw new Error(`Tanggal tidak valid untuk pencatatan: ${date}`);
    }

    statements.insertUser.run(userId);
    const before = statements.getUser.get(userId);

    // Maksimal +1 per tanggal kalender WIB.
    if (before.last_active_date === date) {
      return { incremented: false, progress: before };
    }

    statements.addDay.run(date, userId);
    const progress = statements.getUser.get(userId);

    return { incremented: true, progress };
  });

  const setProgress = db.transaction((userId, totalHari, lastActiveDate) => {
    if (!Number.isInteger(totalHari) || totalHari < 0) {
      throw new Error('total_hari harus berupa bilangan bulat >= 0.');
    }

    if (lastActiveDate !== null && !isValidDateString(lastActiveDate)) {
      throw new Error(`Tanggal tidak valid: ${lastActiveDate}`);
    }

    statements.setProgress.run({
      userId,
      totalHari,
      lastActiveDate,
    });

    return statements.getUser.get(userId);
  });

  return {
    path: dbPath,
    getUser(userId) {
      return statements.getUser.get(userId);
    },
    recordActiveDay(userId, date) {
      return recordActiveDay(userId, date);
    },
    setProgress(userId, totalHari, lastActiveDate) {
      return setProgress(userId, totalHari, lastActiveDate);
    },
    markRoleGranted(userId) {
      statements.markRoleGranted.run(userId);
      return statements.getUser.get(userId);
    },
    resetProgress(userId) {
      statements.resetProgress.run(userId);
      return statements.getUser.get(userId);
    },
    getUsersForDailyCheck() {
      return statements.usersForDailyCheck.all();
    },
    close() {
      db.close();
    },
    raw: db,
  };
}

export { JAKARTA_TIME_ZONE };
