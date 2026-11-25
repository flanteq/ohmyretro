import { beforeEach, describe, it, expect } from 'vitest';
import { commitDisplayTime, prepareDisplayTime } from '../src/lib/display-time';
beforeEach(() =>
  commitDisplayTime(prepareDisplayTime({ displayTimeZone: 'UTC' })),
);
import {
  emptyBoardSearch,
  normalizeBoardDateRange,
  myBoardsPath,
  validBoardSearchDates,
  formatCreatedDate,
  formatBoardTileDate,
} from '../src/lib/my-boards-search';
import { createSeriesResource } from '../src/lib/retro-series';

describe('R8 unified search/calendar boundaries', () => {
  it('combines every filter without converting literal title text into query syntax', () => {
    const path = myBoardsPath({ all: 2 }, 'open', {
      ...emptyBoardSearch(),
      q: '  50%_ & x  ',
      createdFrom: '2024-02-29',
      createdTo: '2024-03-01',
      phase: 'closed',
      series: 'none',
      role: 'moderator',
    });
    const params = new URL(path, 'http://example.test').searchParams;
    expect(Object.fromEntries(params)).toEqual({
      view: 'all',
      page: '2',
      actionItems: 'open',
      q: '50%_ & x',
      createdFrom: '2024-02-29',
      createdTo: '2024-03-01',
      phase: 'closed',
      series: 'none',
      role: 'moderator',
    });
    expect(
      new URL(
        myBoardsPath({ all: 1 }, 'all', emptyBoardSearch()),
        'http://example.test',
      ).searchParams.has('phase'),
    ).toBe(false);
  });
  it('combines aggregate open state and explicit oldest sorting without changing filters or page', () => {
    const filters = {
      ...emptyBoardSearch(),
      q: 'retro',
      role: 'readonly',
      phase: 'open',
      series: 'none',
    };
    const params = new URL(
      myBoardsPath({ all: 17 }, 'open', filters, 'oldest'),
      'http://example.test',
    ).searchParams;
    expect(Object.fromEntries(params)).toEqual({
      view: 'all',
      page: '17',
      actionItems: 'open',
      q: 'retro',
      phase: 'open',
      series: 'none',
      role: 'readonly',
      sort: 'oldest',
    });
    expect(
      new URL(
        myBoardsPath({ all: 1 }, 'all', emptyBoardSearch(), 'newest'),
        'http://example.test',
      ).searchParams.has('sort'),
    ).toBe(false);
    expect(filters).toEqual({
      ...emptyBoardSearch(),
      q: 'retro',
      role: 'readonly',
      phase: 'open',
      series: 'none',
    });
  });
  it('keeps all current roles selectable and omits the unfiltered role from unified requests', () => {
    for (const role of ['owner', 'moderator', 'participant', 'readonly']) {
      const params = new URL(
        myBoardsPath({ all: 3 }, 'any', { ...emptyBoardSearch(), role }),
        'http://example.test',
      ).searchParams;
      expect(Object.fromEntries(params)).toEqual({
        view: 'all',
        page: '3',
        actionItems: 'any',
        role,
      });
      expect(params.has('ownerPage')).toBe(false);
      expect(params.has('participantPage')).toBe(false);
    }
    const params = new URL(
      myBoardsPath({ all: 1 }, 'all', emptyBoardSearch()),
      'http://example.test',
    ).searchParams;
    expect(params.has('role')).toBe(false);
  });
  it('normalizes a single chosen boundary into an open-ended application calendar start without converting dates', () => {
    expect(
      normalizeBoardDateRange({ createdFrom: '', createdTo: '2024-02-29' }),
    ).toEqual({ createdFrom: '2024-02-29', createdTo: '' });
    expect(
      normalizeBoardDateRange({ createdFrom: '2024-02-29', createdTo: '' }),
    ).toEqual({ createdFrom: '2024-02-29', createdTo: '' });
    expect(
      normalizeBoardDateRange({
        createdFrom: '2024-02-29',
        createdTo: '2024-03-01',
      }),
    ).toEqual({ createdFrom: '2024-02-29', createdTo: '2024-03-01' });
    expect(
      normalizeBoardDateRange({
        createdFrom: '2024-02-29',
        createdTo: '2024-02-29',
      }),
    ).toEqual({ createdFrom: '2024-02-29', createdTo: '2024-02-29' });
    expect(normalizeBoardDateRange({ createdFrom: '', createdTo: '' })).toEqual(
      { createdFrom: '', createdTo: '' },
    );
    expect(
      normalizeBoardDateRange({
        createdFrom: '2024-03-02',
        createdTo: '2024-03-01',
      }),
    ).toEqual({ createdFrom: '2024-03-02', createdTo: '2024-03-01' });
    const params = new URL(
      myBoardsPath({ all: 1 }, 'all', {
        ...emptyBoardSearch(),
        ...normalizeBoardDateRange({ createdTo: '2024-02-29' }),
      }),
      'http://example.test',
    ).searchParams;
    expect(params.get('createdFrom')).toBe('2024-02-29');
    expect(params.has('createdTo')).toBe(false);
  });
  it('rejects impossible/reversed dates and keeps creation dates in UTC', () => {
    expect(
      validBoardSearchDates({
        createdFrom: '2024-02-29',
        createdTo: '2024-03-01',
      }),
    ).toBe(true);
    expect(
      validBoardSearchDates({ createdFrom: '2023-02-29', createdTo: '' }),
    ).toBe(false);
    expect(
      validBoardSearchDates({
        createdFrom: '2024-03-01',
        createdTo: '2024-02-29',
      }),
    ).toBe(false);
    expect(formatCreatedDate('2024-01-01T23:59:00Z', 'en-US')).toBe(
      'Jan 1, 2024',
    );
  });
});

describe('MyBoards compact global tile dates', () => {
  it('shows the same calendar date used by the global filter, independently of locale', () => {
    commitDisplayTime(
      prepareDisplayTime({ displayTimeZone: 'America/Los_Angeles' }),
    );
    expect(formatBoardTileDate('2026-11-19T00:30:00Z', 'ru')).toBe(
      '18.11.2026',
    );
    expect(formatBoardTileDate('2026-11-19T00:30:00Z', 'en')).toBe(
      '11/18/2026',
    );
    expect(formatCreatedDate('2026-11-19T00:30:00Z', 'en')).toBe(
      'Nov 18, 2026',
    );
  });
  it('uses numeric RU/EN dates without changing history formatting', () => {
    const value = '2024-03-01T00:30:00+14:00';
    expect(formatBoardTileDate(value, 'ru')).toBe('29.02.2024');
    expect(formatBoardTileDate(value, 'en')).toBe('02/29/2024');
    expect(formatBoardTileDate(value, 'ru-RU')).toBe('29.02.2024');
    expect(formatBoardTileDate(value, 'en-US')).toBe('02/29/2024');
    expect(formatBoardTileDate('', 'ru')).toBe('');
    expect(formatCreatedDate('2024-01-01T23:59:00Z', 'en-US')).toBe(
      'Jan 1, 2024',
    );
  });
});

describe('R8 mounted read fences', () => {
  it('late completion cannot overwrite a new page or clear its loading state', async () => {
    const pending = [];
    const resource = createSeriesResource({
      isCurrent: () => true,
      request: () => new Promise((resolve) => pending.push(resolve)),
    });
    const old = resource.read('/old'),
      next = resource.read('/new');
    pending[0]({ items: ['old'] });
    await old;
    expect(resource.state.data).toBeNull();
    expect(resource.state.loading).toBe(true);
    pending[1]({ items: ['new'] });
    await next;
    expect(resource.state.data.items).toEqual(['new']);
    expect(resource.state.loading).toBe(false);
    resource.dispose();
  });
  it('session loss and unmount fence both successful and rejected reads', async () => {
    let resolve,
      current = true;
    const resource = createSeriesResource({
      isCurrent: () => current,
      request: () => new Promise((done) => (resolve = done)),
    });
    const pending = resource.read('/private');
    current = false;
    resolve({ private: 'old' });
    await pending;
    expect(resource.state.data).toBeNull();
    resource.dispose();
    expect(await resource.read('/again')).toBeNull();
  });
});
