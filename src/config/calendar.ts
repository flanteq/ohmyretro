export function calendarAt(timeZone: string, now = Date.now()) {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const value = (type: string) =>
    parts.find((part) => part.type === type)!.value;
  return {
    today: `${value('year')}-${value('month')}-${value('day')}`,
    timeZone,
    todayUtc: new Date(now).toISOString().slice(0, 10),
  };
}
