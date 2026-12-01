export function consultationTime(startsAt: string, endsAt: string, timeZone: string) {
  const start = new Date(startsAt), end = new Date(endsAt);
  const date = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
  const clock = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
  const startDate = date.format(start), endDate = date.format(end);
  return `${startDate} · ${clock.format(start)} – ${startDate === endDate ? '' : endDate + ' · '}${clock.format(end)}`;
}
