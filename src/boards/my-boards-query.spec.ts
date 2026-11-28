import { myBoardsQuery } from './my-boards-query';
import { continueInput } from './series/validation';
import { commandIntent } from '../../test/r3-fixture';
describe('R8 strict search and continuation inputs', () => {
  it('normalizes literal search and real UTC date boundaries', () => {
    expect(
      myBoardsQuery({
        q: ' %_\\ ',
        createdFrom: '2024-02-29',
        createdTo: '2024-03-01',
        phase: 'closed',
        series: 'none',
      }),
    ).toEqual({
      q: '%_\\',
      createdFrom: '2024-02-29',
      createdTo: '2024-03-01',
      phase: 'closed',
      series: 'none',
    });
    expect(myBoardsQuery({ q: '  ' })).toEqual({});
  });
  it('accepts the opt-in unified view, one page and current board roles', () => {
    expect(
      myBoardsQuery({ view: 'all', page: '2', role: 'moderator' }),
    ).toEqual({
      view: 'all',
      page: 2,
      role: 'moderator',
    });
    for (const role of ['owner', 'moderator', 'participant', 'readonly'])
      expect(myBoardsQuery({ role })).toEqual({ role });
    expect(myBoardsQuery({ view: 'all' })).toEqual({ view: 'all' });
    expect(myBoardsQuery({})).toEqual({});
  });
  it('accepts both creation orders with or without the unified view and all phase filters', () => {
    for (const sort of ['newest', 'oldest']) {
      expect(myBoardsQuery({ sort })).toEqual({ sort });
      expect(myBoardsQuery({ view: 'all', sort, phase: 'open' })).toEqual({
        view: 'all',
        sort,
        phase: 'open',
      });
    }
    for (const phase of [
      'open',
      'created',
      'brainstorm',
      'voting',
      'discussion',
      'closed',
    ])
      expect(myBoardsQuery({ phase })).toEqual({ phase });
    expect(myBoardsQuery({ page: '9007199254740991' })).toEqual({
      page: Number.MAX_SAFE_INTEGER,
    });
  });
  it('accepts saved AI summary presence independently of other board filters', () => {
    for (const aiSummary of ['any', 'none']) {
      expect(myBoardsQuery({ aiSummary })).toEqual({ aiSummary });
      expect(
        myBoardsQuery({ view: 'all', page: '2', phase: 'closed', aiSummary }),
      ).toEqual({ view: 'all', page: 2, phase: 'closed', aiSummary });
    }
    expect(myBoardsQuery({})).not.toHaveProperty('aiSummary');
  });
  it.each([
    { view: '' },
    { view: 'owner' },
    { view: ['all', 'all'] },
    { role: '' },
    { role: 'all' },
    { role: 'admin' },
    { role: ['owner', 'participant'] },
    { page: '' },
    { page: '0' },
    { page: '-1' },
    { page: '1.5' },
    { page: '01' },
    { page: '9007199254740992' },
    { page: 1 },
    { page: ['1', '2'] },
    { phase: 'all' },
    { phase: '' },
    { phase: 'OPEN' },
    { phase: ['closed'] },
    { sort: '' },
    { sort: 'asc' },
    { sort: 'NEWEST' },
    { sort: 'oldest\0' },
    { sort: 'oldest; SELECT 1' },
    { sort: ['newest', 'oldest'] },
    { sort: 1 },
    { createdFrom: '2025-02-29' },
    { createdTo: '2024-02-30' },
    { createdFrom: '2026-02-02', createdTo: '2026-02-01' },
    { createdFrom: '0000-01-01' },
    { series: 'all' },
    { q: 'x'.repeat(151) },
    { q: ['one', 'two'] },
    { aiSummary: '' },
    { aiSummary: 'all' },
    { aiSummary: 'ready' },
    { aiSummary: 'ANY' },
    { aiSummary: 'any\0' },
    { aiSummary: ['any', 'none'] },
    { aiSummary: true },
  ])('rejects malformed filter %j', (query) => {
    expect(() => myBoardsQuery(query)).toThrow('VALIDATION_ERROR');
  });
  const base = () => ({
    ...commandIntent(),
    expectedContinuationVersion: '0',
    board: {
      name: 'Child',
      columns: [
        { name: 'A', color: 'blue' },
        { name: 'B', color: 'coral' },
      ],
      access: { mode: 'public' },
    },
  });
  it('defers conditional seriesName to receipt/business handling but rejects privilege/retention override', () => {
    expect(() => continueInput({ ...base(), seriesName: '' })).not.toThrow();
    expect(() => continueInput({ ...base(), owner: 'override' })).toThrow(
      'VALIDATION_ERROR',
    );
    expect(() =>
      continueInput({ ...base(), board: { ...base().board, is_guest: true } }),
    ).toThrow('VALIDATION_ERROR');
  });
  it('requires an explicit access choice and a fresh nonempty bounded password', () => {
    for (const access of [
      { mode: 'protected', password: '' },
      { mode: 'protected', password: 'x'.repeat(73) },
      { mode: 'public', password: 'old' },
      { mode: 'inherit' },
    ])
      expect(() =>
        continueInput({ ...base(), board: { ...base().board, access } }),
      ).toThrow();
  });
});
