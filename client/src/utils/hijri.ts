import { DEFAULT_TIMEZONE, parseCalendarDateUTC } from './date';

export const getHijriDateString = (dateInput?: string | Date, timeZone?: string | null): string => {
  try {
    let d: Date;
    let formatTimeZone: string;

    if (typeof dateInput === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateInput.trim())) {
      const parsed = parseCalendarDateUTC(dateInput);
      if (!parsed) return '';
      d = parsed;
      // Parsed at 12:00 UTC so formatting in UTC always matches the exact calendar day
      formatTimeZone = 'UTC';
    } else {
      d = dateInput ? new Date(dateInput) : new Date();
      if (isNaN(d.getTime())) return '';
      formatTimeZone = String(timeZone || '').trim() || DEFAULT_TIMEZONE;
    }

    // Convert date using Intl Islamic Umm al-Qura calendar
    const formatter = new Intl.DateTimeFormat('en-US-u-ca-islamic-uma', {
      timeZone: formatTimeZone,
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });

    const parts = formatter.formatToParts(d);
    let day = '';
    let month = '';
    let year = '';

    parts.forEach((p) => {
      if (p.type === 'day') day = p.value;
      if (p.type === 'month') month = p.value;
      if (p.type === 'year') year = p.value;
    });

    return `${day} ${month} ${year} AH`;
  } catch {
    return '';
  }
};
