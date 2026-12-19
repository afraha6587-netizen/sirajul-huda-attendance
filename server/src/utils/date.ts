export const DEFAULT_TIMEZONE = 'Asia/Kolkata';

export const MONTH_NAMES = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
] as const;

function safeTimeZone(timeZone?: string | null): string {
  const tz = String(timeZone || '').trim() || DEFAULT_TIMEZONE;
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
    return tz;
  } catch {
    return DEFAULT_TIMEZONE;
  }
}

/**
 * Returns today's calendar date as YYYY-MM-DD in the college timezone (default: Asia/Kolkata),
 * avoiding the UTC off-by-one bug caused by `new Date().toISOString().split('T')[0]`.
 */
export function getTodayDateString(timeZone?: string | null, now: Date = new Date()): string {
  const tz = safeTimeZone(timeZone);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);

  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;

  if (year && month && day) {
    return `${year}-${month}-${day}`;
  }

  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Returns the current year, 0-based month index, and lowercase English month name
 * in the college timezone (default: Asia/Kolkata).
 */
export function getCurrentYearMonth(timeZone?: string | null, now: Date = new Date()): {
  year: number;
  monthIndex: number;
  monthName: string;
} {
  const today = getTodayDateString(timeZone, now);
  const [yStr, mStr] = today.split('-');
  const year = Number(yStr);
  const monthIndex = Math.max(0, Math.min(11, Number(mStr) - 1));
  return {
    year,
    monthIndex,
    monthName: MONTH_NAMES[monthIndex],
  };
}
