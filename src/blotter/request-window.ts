import type { localClock } from './firm';

/**
 * Manual document checks use the firm's clock and staff window on weekdays.
 * A shift belongs to the day it opens. Keep the next opening in local calendar
 * time, so a weekend clock change cannot move Monday's start by an hour.
 */
export function requestWindow(clock: ReturnType<typeof localClock>, start: string, end: string) {
  const { localDate, localTime, timeZone, at } = clock;
  const date = new Date(localDate + 'T00:00:00Z');
  const weekday = (day: number) => day >= 1 && day <= 5;
  const afterMidnight = start > end && localTime < end;
  const openingDay = (date.getUTCDay() + (afterMidnight ? 6 : 0)) % 7;
  const open = weekday(openingDay) && clock.notificationsAllowed;
  const hours = { at, timeZone, start, end, open };
  if (open) return { ...hours, next: null };
  const time = start === end ? '00:00' : start;
  if (localTime >= time) date.setUTCDate(date.getUTCDate() + 1);
  while (!weekday(date.getUTCDay())) date.setUTCDate(date.getUTCDate() + 1);
  return { ...hours, next: { date: date.toISOString().slice(0, 10), time } };
}
