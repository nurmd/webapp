/**
 * Local calendar date helpers (YYYY-MM-DD) free of UTC conversion drift.
 *
 * Avoids `date.toISOString().split('T')[0]`, which shifts midnight–05:30 IST
 * instants back to the previous UTC calendar day.
 */

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function toLocalISODate(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = pad2(date.getMonth() + 1);
  const d = pad2(date.getDate());
  return `${y}-${m}-${d}`;
}

export function todayLocalISODate(): string {
  return toLocalISODate(new Date());
}

/**
 * Pure Gregorian calendar arithmetic on YYYY-MM-DD strings without timezone or DST drift.
 */
export function addDaysToISODate(isoDate: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!match) {
    const base = new Date(isoDate);
    if (Number.isNaN(base.getTime())) return toLocalISODate(new Date());
    base.setDate(base.getDate() + days);
    return toLocalISODate(base);
  }
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  const day = Number(match[3]);
  // Use Date.UTC solely for pure calendar-day rollover (no local TZ/DST shift)
  const utc = new Date(Date.UTC(year, monthIndex, day + days));
  return `${utc.getUTCFullYear()}-${pad2(utc.getUTCMonth() + 1)}-${pad2(utc.getUTCDate())}`;
}
