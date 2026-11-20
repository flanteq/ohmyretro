import { validCalendarDate } from './action-items';

export const emptyBoardSearch = () => ({
  q: '',
  createdFrom: '',
  createdTo: '',
  phase: '',
  series: '',
  role: '',
});
// The UI treats one chosen day as an inclusive, open-ended UTC start.
export function normalizeBoardDateRange({ createdFrom = '', createdTo = '' }) {
  return !createdFrom && createdTo
    ? { createdFrom: createdTo, createdTo: '' }
    : { createdFrom, createdTo };
}
export function validBoardSearchDates(filters) {
  return (
    (!filters.createdFrom || validCalendarDate(filters.createdFrom)) &&
    (!filters.createdTo || validCalendarDate(filters.createdTo)) &&
    (!filters.createdFrom ||
      !filters.createdTo ||
      filters.createdFrom <= filters.createdTo)
  );
}
export function myBoardsPath(pages, actionItems, filters, sort = 'newest') {
  const query = new URLSearchParams({
    view: 'all',
    page: String(pages.all ?? 1),
    actionItems,
  });
  for (const [key, raw] of Object.entries(filters)) {
    const value = raw.trim();
    if (value) query.set(key, value);
  }
  if (sort !== 'newest') query.set('sort', sort);
  return `/api/boards/my?${query}`;
}
export function formatCreatedDate(value, locale) {
  return value
    ? new Intl.DateTimeFormat(locale, {
        dateStyle: 'medium',
        timeZone: 'UTC',
      }).format(new Date(value))
    : '';
}

// Tile dates are compact; history and inherited items retain their medium format.
export function formatBoardTileDate(value, locale) {
  return value
    ? new Intl.DateTimeFormat(
        String(locale).startsWith('ru') ? 'ru-RU' : 'en-US',
        {
          day: '2-digit',
          month: '2-digit',
          year: 'numeric',
          timeZone: 'UTC',
        },
      ).format(new Date(value))
    : '';
}
