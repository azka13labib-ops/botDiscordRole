# PRD: Discord Voice Tracker Bot ("Kesatria Voice") — Node.js Edition

## 1. Ringkasan Produk

Bot Discord berbasis Node.js untuk melacak keaktifan member di Voice Channel. Member yang mengumpulkan tabungan **7 hari aktif voice (tidak harus berturut-turut)** akan mendapatkan role **Kesatria Voice**. Jika member bolos **2 hari penuh berturut-turut**, role dicabut dan tabungan hari di-reset ke 0.

## 2. Tech Stack & Arsitektur

- **Runtime:** Node.js v20+ (ESM, `"type": "module"`, seluruh local import memakai ekstensi `.js`).
- **Library Utama:**
  - `discord.js` v14 — interaksi Discord API & Slash Commands.
  - `better-sqlite3` — database SQLite lokal `voice_tracker.db`, auto-create tabel saat startup.
  - `node-cron` — pengecekan harian pukul `00:00` WIB (`Asia/Jakarta`).
  - `dotenv` — konfigurasi `.env`.
- **Deployment:** Berjalan langsung di OS (Windows/Linux), tanpa Docker.

### Struktur Proyek

```text
kesatria-voice-bot/
├── .env
├── .env.example
├── .gitignore
├── package.json
├── PRD.md
└── src/
    ├── database.js     # Koneksi better-sqlite3 & query CRUD
    ├── tracker.js      # Map() timer sesi voice & validasi anti-curang
    ├── scheduler.js    # Cron job pengecekan bolos 00:00 WIB
    ├── commands.js     # Definisi & handler slash commands
    └── index.js        # Entry point, client intents, & event listener
```

## 3. Skema Database (`voice_progress`)

| Kolom | Tipe Data | Constraint | Deskripsi |
| :--- | :--- | :--- | :--- |
| `user_id` | `TEXT` | `PRIMARY KEY` | Discord User ID (string) |
| `total_hari` | `INTEGER` | `NOT NULL DEFAULT 0` | Akumulasi hari aktif valid |
| `last_active_date` | `TEXT` | `NULL` | Tanggal terakhir absen valid (`YYYY-MM-DD` WIB) |
| `has_role` | `INTEGER` | `NOT NULL DEFAULT 0` | `0` = belum punya role, `1` = sudah punya role |

## 4. Functional Requirements & Aturan Bisnis

### A. Tracking Voice & Filter Anti-Curang (`Events.VoiceStateUpdate`)

1. **Abaikan Bot:** Semua user dengan `member.user.bot === true` wajib diabaikan.
2. **Validasi Channel:** Sesi hanya dihitung jika channel bukan `guild.afkChannelId`.
3. **Anti-Solo Farming:** Sesi hanya dihitung jika di dalam voice channel yang sama terdapat minimal 2 manusia (non-bot).
   - Jika User A masuk sendirian, timer belum berjalan. Timer User A baru mulai saat User B (manusia) bergabung.
   - Jika User B keluar dan User A kembali sendirian, evaluasi durasi User A saat itu juga lalu hentikan timernya.
4. **Durasi Minimal:** User harus berada dalam kondisi valid minimal **10 menit (600.000 ms)** dalam satu sesi agar terhitung hadir hari itu.
5. **Batas Absen Harian:** Maksimal **+1 `total_hari` per tanggal kalender** (`YYYY-MM-DD` zona `Asia/Jakarta`). Jika `last_active_date === hari_ini`, abaikan penambahan hari.
6. **Startup Recovery (`Events.ClientReady`):** Saat bot restart, scan seluruh voice channel aktif di server dan mulai catat timer untuk user valid yang sudah berada di voice.

### B. Pemberian Role Reward

Setiap kali `total_hari` bertambah dan mencapai **`>= 7`** serta `has_role === 0`:

- Berikan role `REWARD_ROLE_ID` (Kesatria Voice).
- Update `has_role = 1` di SQLite.
- Kirim notifikasi ke `LOG_CHANNEL_ID` jika dikonfigurasi.

### C. Pengecekan Bolos Harian (`node-cron` setiap 00:00 WIB)

Cron: `0 0 * * *` dengan `{ timezone: "Asia/Jakarta" }`.

- Periksa semua user dengan `total_hari > 0` atau `has_role === 1`.
- Hitung: `hari_bolos = selisihHariKalender(hari_ini, last_active_date) - 1`.
- **`hari_bolos === 1`:** Aman.
- **`hari_bolos >= 2`:** Cabut role dengan `try-catch`, lalu reset `total_hari = 0`, `has_role = 0` (dan `last_active_date = NULL`).

### D. Slash Commands

1. **`/progress`** — semua member. Menampilkan tabungan (`X / 7 hari`), status role, tanggal terakhir aktif, dan sisa jatah bolos aman.
2. **`/admin-voice`** — khusus `Administrator`.
   - `set` — mengubah `total_hari`, `last_active_date`, dan otomatis mencoba memberi role jika memenuhi syarat.
   - `force-check` — menjalankan pengecekan bolos harian secara manual.

## 5. Konfigurasi Environment (`.env`)

```env
DISCORD_TOKEN=your_bot_token_here
GUILD_ID=your_server_id_here
REWARD_ROLE_ID=your_kesatria_voice_role_id_here
AUTO_ROLE_ID=optional_auto_role_for_new_members
LOG_CHANNEL_ID=optional_channel_id_here
ADMIN_USER_IDS=optional_comma_separated_user_ids
MIN_VOICE_MINUTES=10
```

## 6. Catatan Implementasi

- Timer sesi disimpan di `Map()` berdasarkan user ID dan hanya berlaku untuk `GUILD_ID`.
- Progres dicatat saat durasi sesi mencapai batas minimal (dicek periodik tiap 30 detik), dan juga saat sesi berakhir. Satu sesi hanya dapat menambah progres satu kali.
- Intents yang dibutuhkan: `Guilds`, `GuildVoiceStates`, `GuildMembers`. **Guild Members Intent wajib diaktifkan di Discord Developer Portal.**
- Bot membutuhkan permission **Manage Roles** dan posisi role bot harus lebih tinggi daripada role Kesatria Voice.
- Database dibuat otomatis di root proyek saat startup.
