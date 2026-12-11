import path from 'node:path';
import readline from 'node:readline/promises';
import {
  createDatabase,
  getTodayInJakarta,
  isValidDateString,
} from '../src/database.js';

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
});

const dbPath = process.env.DB_PATH ? path.resolve(process.env.DB_PATH) : undefined;
const db = createDatabase(dbPath);

try {
  await main();
} catch (error) {
  console.error(`❌ ${error.message}`);
  process.exitCode = 1;
} finally {
  rl.close();
  db.close();
}

async function main() {
  while (true) {
    console.log(`
========================================
   Kesatria Voice — Database Editor
========================================
  1. Lihat semua user
  2. Lihat satu user
  3. Edit total hari & tanggal
  4. Ubah flag has_role
  5. Reset user
  6. Hapus user
  0. Keluar
`);

    const choice = (await ask('Pilih menu: ')).trim();

    try {
      switch (choice) {
        case '1':
          listUsers();
          break;
        case '2':
          await showUser();
          break;
        case '3':
          await editUser();
          break;
        case '4':
          await editRoleFlag();
          break;
        case '5':
          await resetUser();
          break;
        case '6':
          await deleteUser();
          break;
        case '0':
          console.log('👋 Keluar dari database editor.');
          return;
        default:
          console.log('❌ Pilihan tidak valid.');
      }
    } catch (error) {
      console.log(`❌ ${error.message}`);
    }
  }
}

function listUsers() {
  const rows = db.raw
    .prepare(
      `SELECT user_id, total_hari, last_active_date, has_role
       FROM voice_progress
       ORDER BY user_id ASC`,
    )
    .all();

  if (rows.length === 0) {
    console.log('📭 Database masih kosong.');
    return;
  }

  console.table(
    rows.map((row) => ({
      user_id: row.user_id,
      total_hari: row.total_hari,
      last_active_date: row.last_active_date ?? '-',
      has_role: row.has_role === 1 ? 'YA' : 'tidak',
    })),
  );
}

async function showUser() {
  const userId = await askRequired('User ID: ');
  const row = db.getUser(userId);

  if (!row) {
    console.log('📭 User belum ada di database.');
    return;
  }

  console.table([
    {
      user_id: row.user_id,
      total_hari: row.total_hari,
      last_active_date: row.last_active_date ?? '-',
      has_role: row.has_role === 1 ? 'YA' : 'tidak',
    },
  ]);
}

async function editUser() {
  const userId = await askRequired('User ID: ');
  const current = db.getUser(userId);

  if (current) {
    console.log(
      `📌 Data sekarang: ${current.total_hari} hari, tanggal ${current.last_active_date ?? '-'}, role ${current.has_role === 1 ? 'YA' : 'tidak'}`,
    );
  } else {
    console.log('ℹ️ User belum ada; data baru akan dibuat.');
  }

  const totalInput = await ask(`Total hari [${current?.total_hari ?? 0}]: `);
  const totalHari = totalInput.trim() === ''
    ? (current?.total_hari ?? 0)
    : Number(totalInput.trim());

  if (!Number.isInteger(totalHari) || totalHari < 0) {
    throw new Error('Total hari harus bilangan bulat >= 0.');
  }

  const defaultDate = current?.last_active_date ?? getTodayInJakarta();
  const dateInput = await ask(`Tanggal aktif terakhir [${defaultDate}]: `);
  const lastActiveDate = dateInput.trim() || defaultDate;

  if (!isValidDateString(lastActiveDate)) {
    throw new Error('Tanggal harus valid dengan format YYYY-MM-DD.');
  }

  const row = db.setProgress(userId, totalHari, lastActiveDate);

  console.log('✅ Data berhasil disimpan.');
  console.log(row);

  if (row.total_hari >= 7 && row.has_role === 0) {
    console.log(
      'ℹ️ Total sudah >= 7, tetapi role Discord belum diberikan. Gunakan /admin-voice set atau biarkan progres voice berikutnya memicu reward.',
    );
  }
}

async function editRoleFlag() {
  const userId = await askRequired('User ID: ');
  const flagInput = (await ask('Flag has_role (0/1): ')).trim();

  if (flagInput !== '0' && flagInput !== '1') {
    throw new Error('Flag has_role harus 0 atau 1.');
  }

  db.raw
    .prepare(
      `INSERT INTO voice_progress (user_id, total_hari, last_active_date, has_role)
       VALUES (?, 0, NULL, ?)
       ON CONFLICT(user_id) DO UPDATE SET has_role = excluded.has_role`,
    )
    .run(userId, Number(flagInput));

  console.log('✅ Flag has_role diperbarui.');
  console.log(db.getUser(userId));
  console.log('ℹ️ Ini hanya flag database, bukan role Discord asli.');
}

async function resetUser() {
  const userId = await askRequired('User ID: ');
  const confirm = (await ask(`Reset semua progres user ${userId}? (y/n): `))
    .trim()
    .toLowerCase();

  if (confirm !== 'y') {
    console.log('↩️ Dibatalkan.');
    return;
  }

  const row = db.resetProgress(userId);

  if (!row) {
    throw new Error('User tidak ditemukan.');
  }

  console.log('✅ User direset.');
  console.log(row);
}

async function deleteUser() {
  const userId = await askRequired('User ID: ');
  const confirm = (await ask(`Hapus permanen user ${userId} dari database? (y/n): `))
    .trim()
    .toLowerCase();

  if (confirm !== 'y') {
    console.log('↩️ Dibatalkan.');
    return;
  }

  const result = db.raw
    .prepare('DELETE FROM voice_progress WHERE user_id = ?')
    .run(userId);

  if (result.changes === 0) {
    throw new Error('User tidak ditemukan.');
  }

  console.log('✅ User dihapus dari database.');
}

async function ask(question) {
  return rl.question(question);
}

async function askRequired(question) {
  const answer = (await ask(question)).trim();

  if (!answer) {
    throw new Error('User ID tidak boleh kosong.');
  }

  return answer;
}
