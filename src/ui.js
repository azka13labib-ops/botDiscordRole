const MONTHS_ID = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'Mei',
  'Jun',
  'Jul',
  'Agu',
  'Sep',
  'Okt',
  'Nov',
  'Des',
];

export const BRAND = 'KESATRIA VOICE';

export const COLORS = {
  brand: 0xc8a96b,
  success: 0x4e9f6b,
  danger: 0xc65b5b,
  muted: 0x4b5563,
};

export function authorLine(section, iconURL) {
  return {
    name: section ? `${BRAND} · ${section}` : BRAND,
    iconURL: iconURL ?? undefined,
  };
}

/**
 * Bar progres dengan jumlah segmen yang sama dengan target, sehingga
 * 6 dari 7 hari terlihat pas enam kotak terisi.
 */
export function progressBar(total, target) {
  const safeTarget = Math.max(1, Math.round(target));
  const segments = safeTarget >= 4 && safeTarget <= 12 ? safeTarget : 10;
  const filled = Math.min(
    segments,
    Math.max(0, Math.round((total / safeTarget) * segments)),
  );

  return `${'▰'.repeat(filled)}${'▱'.repeat(segments - filled)}`;
}

export function formatDateID(isoDate, fallback = 'Belum ada') {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate ?? '');

  if (!match) {
    return fallback;
  }

  const [, year, month, day] = match;
  return `${Number(day)} ${MONTHS_ID[Number(month) - 1]} ${year}`;
}

export function formatTimeWIB(date = new Date()) {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  return `${formatter.format(date)} WIB`;
}

export function formatDuration(minutes) {
  const value = Number(minutes);

  if (!Number.isFinite(value) || value <= 0) {
    return '10 menit';
  }

  if (value < 1) {
    return `${Math.round(value * 60)} detik`;
  }

  return Number.isInteger(value) ? `${value} menit` : `${value} menit`;
}

export function pluralHari(count) {
  return `${count} hari`;
}
