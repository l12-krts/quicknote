// Days, months and clocks for the calendar, clock and timer components, and
// the daily notes (`Journal/2026-12-31.md`). Pure, so Node can test it.

const two = (n) => String(n).padStart(2, '0');

export const isoDay = (date) => `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;

// The six weeks a month's page shows: [{ iso, day, inMonth }] × 42, weeks
// starting on `weekStart` (0 Sunday, 1 Monday).
export function monthDays(year, month, weekStart = 1) {
  const first = new Date(year, month, 1);
  const lead = (first.getDay() - weekStart + 7) % 7;
  return Array.from({ length: 42 }, (_, i) => {
    const date = new Date(year, month, 1 - lead + i);
    return { iso: isoDay(date), day: date.getDate(), inMonth: date.getMonth() === month };
  });
}

// The first day of the week where the user is (Monday when that's unknown).
export function weekStartOf(locale) {
  try {
    const info = new Intl.Locale(locale);
    const day = (info.getWeekInfo?.() || info.weekInfo)?.firstDay;
    return Number.isInteger(day) ? day % 7 : 1;
  } catch {
    return 1;
  }
}

export function weekdayNames(weekStart = 1, locale) {
  const format = new Intl.DateTimeFormat(locale, { weekday: 'narrow' });
  // 2023-01-01 was a Sunday.
  return Array.from({ length: 7 }, (_, i) => format.format(new Date(2023, 0, 1 + weekStart + i)));
}

export function clockText(date, { seconds = false, hour12 = null } = {}, locale) {
  return new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
    ...(seconds ? { second: '2-digit' } : {}),
    ...(hour12 === null ? {} : { hourCycle: hour12 ? 'h12' : 'h23' })
  }).format(date);
}

// 1500 → '25:00'
export function timerText(seconds) {
  const whole = Math.max(0, Math.ceil(seconds));
  const hours = Math.floor(whole / 3600);
  return hours ? `${hours}:${two(Math.floor((whole % 3600) / 60))}:${two(whole % 60)}` : `${two(Math.floor(whole / 60))}:${two(whole % 60)}`;
}

export function greeting(date) {
  const hour = date.getHours();
  return hour < 5 ? 'Good night' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
}
