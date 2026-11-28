import { validCalendarDate } from './action-items';
import { formatInstant } from './display-time';

export const emptyBoardSearch = () => ({
  q: '',
  createdFrom: '',
  createdTo: '',
  phase: '',
  series: '',
  role: '',
  aiSummary: '',
});
// One chosen calendar day is an inclusive start in the application's zone.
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
  return formatInstant(value, locale, { dateStyle: 'medium' });
}

// Tile dates are compact; history and inherited items retain their medium format.
export function formatBoardTileDate(value, locale) {
  return formatInstant(
    value,
    String(locale).startsWith('ru') ? 'ru-RU' : 'en-US',
    {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    },
  );
}
