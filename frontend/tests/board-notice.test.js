import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it('clears only the legacy notice and keeps the current flash out of storage and reload', async () => {
  const data = new Map([
    [
      'retro-board-exit',
      JSON.stringify({
        actorId: 'actor-a',
        boardId: 'board-a',
        code: 'BOARD_CONNECTION_REPLACED',
        boardName: 'Legacy board',
      }),
    ],
    ['unrelated-draft', 'Preserved'],
  ]);
  const getItem = vi.fn((key) => data.get(key) ?? null);
  const setItem = vi.fn((key, value) => data.set(key, value));
  const removeItem = vi.fn((key) => data.delete(key));
  vi.stubGlobal('sessionStorage', {
    getItem,
    setItem,
    removeItem,
  });
  const notice = await import('../src/lib/board-notice');
  expect(notice.boardNotice.value).toBeNull();
  expect(removeItem).toHaveBeenCalledExactlyOnceWith('retro-board-exit');
  expect(data.has('retro-board-exit')).toBe(false);
  expect(data.get('unrelated-draft')).toBe('Preserved');
  notice.setBoardNotice('actor-a', 'board-a', 'BOARD_CONNECTION_REPLACED');
  expect(notice.boardNotice.value).toEqual({
    actorId: 'actor-a',
    boardId: 'board-a',
    code: 'BOARD_CONNECTION_REPLACED',
  });
  notice.dismissBoardNotice('actor-b');
  expect(notice.boardNotice.value?.actorId).toBe('actor-a');
  notice.dismissBoardNotice('actor-a');
  expect(notice.boardNotice.value).toBeNull();
  expect(removeItem).toHaveBeenCalledTimes(1);
  notice.setBoardNotice('actor-a', 'board-a', 'BOARD_CONNECTION_EXPIRED');
  expect(getItem).not.toHaveBeenCalled();
  expect(setItem).not.toHaveBeenCalled();
  vi.resetModules();
  const reloaded = await import('../src/lib/board-notice');
  expect(reloaded.boardNotice.value).toBeNull();
  expect(data.get('unrelated-draft')).toBe('Preserved');
});

it('keeps literal named metadata in memory and isolates actor replacement and dismissal', async () => {
  const boardName = '<img src=x onerror="alert(1)"> „Ретро“ {boardName} 💬';
  const notice = await import('../src/lib/board-notice');
  notice.setBoardNotice(
    'actor-a',
    'board-a',
    'BOARD_CONNECTION_REPLACED',
    boardName,
  );
  expect(notice.boardNotice.value).toEqual({
    actorId: 'actor-a',
    boardId: 'board-a',
    code: 'BOARD_CONNECTION_REPLACED',
    boardName,
  });
  notice.dismissBoardNotice('actor-b');
  expect(notice.boardNotice.value?.actorId).toBe('actor-a');
  notice.setBoardNotice('actor-b', 'board-b', 'BOARD_CONNECTION_REPLACED');
  expect(notice.boardNotice.value).toEqual({
    actorId: 'actor-b',
    boardId: 'board-b',
    code: 'BOARD_CONNECTION_REPLACED',
  });
  notice.dismissBoardNotice('actor-a');
  expect(notice.boardNotice.value?.actorId).toBe('actor-b');
  notice.dismissBoardNotice('actor-b');
  expect(notice.boardNotice.value).toBeNull();
});

it.each([undefined, null, '', '   ', 42, { name: 'foreign' }])(
  'omits an unknown or invalid board name %j from the current flash',
  async (boardName) => {
    const notice = await import('../src/lib/board-notice');
    expect(notice.boardNotice.value).toBeNull();
    notice.setBoardNotice(
      'actor-a',
      'board-a',
      'BOARD_CONNECTION_REPLACED',
      boardName,
    );
    expect(notice.boardNotice.value).not.toHaveProperty('boardName');
  },
);

it('keeps exit and dismissal working when storage is unavailable', async () => {
  vi.stubGlobal('sessionStorage', {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('blocked');
    },
    removeItem: () => {
      throw new Error('blocked');
    },
  });
  const notice = await import('../src/lib/board-notice');
  expect(notice.boardNotice.value).toBeNull();
  notice.setBoardNotice('actor-a', 'board-a', 'BOARD_CONNECTION_EXPIRED');
  expect(notice.boardNotice.value?.code).toBe('BOARD_CONNECTION_EXPIRED');
  notice.setBoardNotice('actor-a', 'board-a', 'arbitrary-text');
  expect(notice.boardNotice.value?.code).toBe('BOARD_CONNECTION_EXPIRED');
  notice.dismissBoardNotice('actor-a');
  expect(notice.boardNotice.value).toBeNull();
});
