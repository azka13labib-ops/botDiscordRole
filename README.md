# Kesatria Voice Bot

Bot Discord untuk mencatat keaktifan voice member. Member yang mengumpulkan 7 hari aktif voice mendapatkan role **Kesatria Voice**. Bolos 2 hari penuh berturut-turut akan mencabut role dan mereset progres.

## Persiapan

1. Pastikan Node.js **v20+** terpasang.
2. Buat bot di [Discord Developer Portal](https://discord.com/developers/applications), lalu aktifkan **Server Members Intent**.
3. Undang bot ke server dengan izin minimal:
   - View Channels
   - Read Message History (untuk log channel)
   - Send Messages (untuk log channel)
   - Manage Roles (posisi role bot harus di atas role Kesatria Voice)
4. Isi `.env`:

```env
DISCORD_TOKEN=...
GUILD_ID=...
REWARD_ROLE_ID=...
AUTO_ROLE_ID=
LOG_CHANNEL_ID=
ADMIN_USER_IDS=909788964020445194
MIN_VOICE_MINUTES=10
```

- `LOG_CHANNEL_ID` opsional. Jika diisi, bot mengirim notifikasi saat role diberikan dan progres direset.
- `AUTO_ROLE_ID` opsional. Jika diisi, member baru yang join ke server otomatis mendapat role tersebut. Jangan gunakan role Kesatria Voice di sini.
- `ADMIN_USER_IDS` opsional. Daftar Discord User ID yang boleh memakai `/admin-voice`, dipisah koma. Kalau kosong, semua Administrator bisa memakai command tersebut.

## Menjalankan

```bash
npm install
npm start
```

Database `voice_tracker.db` dibuat otomatis saat startup. Slash command didaftarkan ke guild `GUILD_ID`.

## Command

- `/progress` — melihat progres pribadi.
- `/admin-voice set` — mengatur `total_hari` dan `last_active_date` seorang member (Administrator, dibatasi `ADMIN_USER_IDS`).
- `/admin-voice force-check` — menjalankan pengecekan bolos harian secara manual (Administrator, dibatasi `ADMIN_USER_IDS`).

## Database Tools

Cara paling mudah, buka editor database interaktif:

```bash
npm run db
```

Menu yang tersedia: lihat user, edit total/tanggal, ubah flag role, reset, dan hapus user.

Untuk command cepat non-interaktif (advanced), gunakan `db:raw`:

```bash
npm run db:raw -- list
npm run db:raw -- get <user_id>
npm run db:raw -- set <user_id> <total_hari> [YYYY-MM-DD]
npm run db:raw -- backdate <user_id> <total_hari> <days_ago>
npm run db:raw -- role <user_id> <0|1>
npm run db:raw -- reset <user_id>
npm run db:raw -- delete <user_id>
npm run db:raw -- today
```

Contoh mengetes user akan mencapai 7 hari:

```bash
npm run db:raw -- backdate 123456789012345678 6 0
```

Lalu masuk voice bersama minimal satu manusia lain selama durasi minimal. `set` hanya mengubah database; `role` hanya mengubah flag `has_role`, bukan role Discord asli.

## Catatan

- Timer voice hanya berjalan jika ada minimal **2 manusia non-bot** di channel yang sama dan channel bukan AFK.
- Durasi minimal satu sesi adalah `MIN_VOICE_MINUTES` (default 10 menit).
- Progres maksimal bertambah satu kali per tanggal `Asia/Jakarta`.
- Cron pengecekan bolos berjalan setiap `00:00` WIB.
