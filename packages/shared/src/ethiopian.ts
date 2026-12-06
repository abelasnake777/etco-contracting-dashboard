/**
 * Ethiopian ⇄ Gregorian calendar conversion via Julian Day Numbers (Decision 14).
 * Ethiopian year: 12 months of 30 days + Pagume (5 days, 6 in a leap year).
 */

export const ETH_MONTHS = [
  { am: 'መስከረም', en: 'Meskerem' },
  { am: 'ጥቅምት', en: 'Tikimt' },
  { am: 'ኅዳር', en: 'Hidar' },
  { am: 'ታኅሣሥ', en: 'Tahsas' },
  { am: 'ጥር', en: 'Tir' },
  { am: 'የካቲት', en: 'Yekatit' },
  { am: 'መጋቢት', en: 'Megabit' },
  { am: 'ሚያዝያ', en: 'Miyazya' },
  { am: 'ግንቦት', en: 'Ginbot' },
  { am: 'ሰኔ', en: 'Sene' },
  { am: 'ሐምሌ', en: 'Hamle' },
  { am: 'ነሐሴ', en: 'Nehase' },
  { am: 'ጳጉሜን', en: 'Pagume' },
] as const;

const ETH_EPOCH = 1723856;

export interface EthDate {
  year: number;
  month: number; // 1–13
  day: number; // 1–30 (Pagume 1–5/6)
}

function gregToJdn(y: number, m: number, d: number): number {
  const a = Math.floor((14 - m) / 12);
  const y2 = y + 4800 - a;
  const m2 = m + 12 * a - 3;
  return (
    d +
    Math.floor((153 * m2 + 2) / 5) +
    365 * y2 +
    Math.floor(y2 / 4) -
    Math.floor(y2 / 100) +
    Math.floor(y2 / 400) -
    32045
  );
}

function jdnToGreg(jdn: number): { year: number; month: number; day: number } {
  const a = jdn + 32044;
  const b = Math.floor((4 * a + 3) / 146097);
  const c = a - Math.floor((146097 * b) / 4);
  const d = Math.floor((4 * c + 3) / 1461);
  const e = c - Math.floor((1461 * d) / 4);
  const m = Math.floor((5 * e + 2) / 153);
  return {
    day: e - Math.floor((153 * m + 2) / 5) + 1,
    month: m + 3 - 12 * Math.floor(m / 10),
    year: 100 * b + d - 4800 + Math.floor(m / 10),
  };
}

function ethToJdn(y: number, m: number, d: number): number {
  return ETH_EPOCH + 365 + 365 * (y - 1) + Math.floor(y / 4) + 30 * m + d - 31;
}

function jdnToEth(jdn: number): EthDate {
  const r = (jdn - ETH_EPOCH) % 1461;
  const n = (r % 365) + 365 * Math.floor(r / 1460);
  return {
    year: 4 * Math.floor((jdn - ETH_EPOCH) / 1461) + Math.floor(r / 365) - Math.floor(r / 1460),
    month: Math.floor(n / 30) + 1,
    day: (n % 30) + 1,
  };
}

export const isEthLeapYear = (year: number) => year % 4 === 3;
export const ethMonthDays = (year: number, month: number) =>
  month < 13 ? 30 : isEthLeapYear(year) ? 6 : 5;

const pad = (n: number) => String(n).padStart(2, '0');

/** "2025-09-11" → { year: 2018, month: 1, day: 1 } */
export function toEthiopian(iso: string): EthDate {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return jdnToEth(gregToJdn(y, m, d));
}

/** { year: 2018, month: 1, day: 1 } → "2025-09-11". Throws on an impossible date. */
export function fromEthiopian(e: EthDate): string {
  if (e.month < 1 || e.month > 13 || e.day < 1 || e.day > ethMonthDays(e.year, e.month)) {
    throw new Error('That Ethiopian date does not exist.');
  }
  const g = jdnToGreg(ethToJdn(e.year, e.month, e.day));
  return `${g.year}-${pad(g.month)}-${pad(g.day)}`;
}

/** "ታኅሣሥ 29, 2018 ዓ.ም." or "Tahsas 29, 2018 E.C." */
export function formatEthiopian(iso: string, script: 'am' | 'en' = 'am'): string {
  const e = toEthiopian(iso);
  const name = ETH_MONTHS[e.month - 1]![script];
  return `${name} ${e.day}, ${e.year} ${script === 'am' ? 'ዓ.ም.' : 'E.C.'}`;
}

/** "7 Jan 2026 · ታኅሣሥ 29, 2018 ዓ.ም." */
export function formatBothCalendars(
  iso: string | null | undefined,
  script: 'am' | 'en' = 'am',
): string {
  if (!iso) return '—';
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  const greg = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
  return `${greg} · ${formatEthiopian(iso, script)}`;
}
