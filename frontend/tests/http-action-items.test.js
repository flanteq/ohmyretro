import { describe, expect, it, vi } from 'vitest';
import { commitDisplayTime, prepareDisplayTime } from '../src/lib/display-time';
import {
  createHttpActionItems,
  boardActionItemsReadDenied,
} from '../src/lib/http-action-items';
const boardId = 'board',
  itemId = 'item';
const item = (edit = true) => ({
  id: itemId,
  boardId,
  title: 'Independent',
  version: '1',
  status: 'open',
  capabilities: { canEditMetadata: edit, allowedStatuses: ['open', 'done'] },
});
const list = (edit = true) => ({
  board: { id: boardId, name: 'Example', phase: 'closed' },
  items: [item(edit)],
});
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
describe('HTTP action item scope', () => {
  it('forces an authoritative midnight refresh, fences the older read and stops after disposal', async () => {
    vi.useFakeTimers();
    let scope;
    try {
      commitDisplayTime(
        prepareDisplayTime({
          displayTimeZone: 'America/Los_Angeles',
          serverTime: Date.parse('2026-11-19T07:59:59Z'),
        }),
      );
      const old = deferred(),
        fresh = deferred();
      const request = vi
        .fn()
        .mockReturnValueOnce(old.promise)
        .mockReturnValueOnce(fresh.promise);
      scope = createHttpActionItems(boardId, {
        actorId: 'actor',
        isCurrent: () => true,
        request,
        mutation: vi.fn(),
      });
      const pending = scope.refresh();
      await vi.advanceTimersByTimeAsync(1000);
      expect(request).toHaveBeenCalledTimes(2);
      fresh.resolve({
        ...list(),
        today: '2026-11-19',
        timeZone: 'America/Los_Angeles',
      });
      await scope.refresh();
      old.resolve({ ...list(), items: [], today: '2026-11-18' });
      await pending;
      expect(scope.state.today).toBe('2026-11-19');
      expect(scope.state.actionItems).toHaveLength(1);
      scope.dispose();
      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
      expect(request).toHaveBeenCalledTimes(2);
    } finally {
      scope?.dispose();
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
  it('sends a confirmed canonical DELETE and removes the item without denying the board', async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce(list())
      .mockResolvedValue({ ...list(), items: [], today: '2026-11-18' });
    const mutation = vi.fn().mockResolvedValue({
        ok: true,
        status: 'applied',
        result: { resourceGone: true },
        value: null,
      }),
      onDenied = vi.fn();
    const scope = createHttpActionItems(boardId, {
      actorId: 'actor',
      isCurrent: () => true,
      request,
      mutation,
      onDenied,
    });
    await scope.refresh();
    await scope.command('action-item:delete', {
      boardId,
      actionItemId: itemId,
      expectedVersion: '1',
      confirmed: true,
    });
    expect(mutation).toHaveBeenCalledExactlyOnceWith(
      '/api/boards/board/action-items/item',
      expect.objectContaining({
        operation: 'action-item:delete',
        method: 'DELETE',
        body: { expectedVersion: '1', confirmed: true },
      }),
    );
    expect(scope.state.actionItems).toEqual([]);
    expect(scope.ready.value).toBe(true);
    expect(onDenied).not.toHaveBeenCalled();
    expect(scope.state.today).toBe('2026-11-18');
    scope.dispose();
  });
  it('known item deletion fences older list200 and its finally cannot hide a new pending read', async () => {
    const old = deferred(),
      fresh = deferred(),
      request = vi
        .fn()
        .mockReturnValueOnce(old.promise)
        .mockReturnValueOnce(fresh.promise);
    const scope = createHttpActionItems(boardId, {
      actorId: 'actor',
      isCurrent: () => true,
      request,
      mutation: vi.fn(),
    });
    const first = scope.refresh();
    scope.forgetActionItem(itemId);
    old.resolve(list());
    await first;
    expect(scope.state.actionItems).toEqual([]);
    expect(scope.loading.value).toBe(true);
    const reused = scope.refresh();
    expect(request).toHaveBeenCalledTimes(2);
    fresh.resolve({ ...list(), items: [] });
    await reused;
    expect(scope.loading.value).toBe(false);
    expect(scope.ready.value).toBe(true);
    scope.dispose();
  });
  it.each(['ACTION_ITEM_UPDATE_FORBIDDEN', 'ACTION_NOT_ALLOWED_IN_PHASE'])(
    'retains read after %s and sends canonical PATCH metadata only',
    async (code) => {
      const request = vi
        .fn()
        .mockResolvedValueOnce(list())
        .mockResolvedValue(list(false));
      const mutation = vi
        .fn()
        .mockResolvedValue({ ok: false, status: 'rejected', code });
      const onDenied = vi.fn();
      const scope = createHttpActionItems(boardId, {
        actorId: 'actor',
        isCurrent: () => true,
        request,
        mutation,
        onDenied,
      });
      await scope.refresh();
      const outcome = await scope.command('action-item:update', {
        actionItemId: itemId,
        expectedVersion: '1',
        patch: { title: 'Own draft' },
      });
      expect(outcome.code).toBe(code);
      expect(mutation).toHaveBeenCalledWith(
        '/api/boards/board/action-items/item',
        expect.objectContaining({
          boardId,
          operation: 'action-item:update',
          method: 'PATCH',
          body: { expectedVersion: '1', patch: { title: 'Own draft' } },
        }),
      );
      expect(onDenied).not.toHaveBeenCalled();
      expect(scope.ready.value).toBe(true);
      expect(scope.state.actionItems[0].capabilities).toEqual({
        canEditMetadata: false,
        allowedStatuses: ['open', 'done'],
      });
      expect(request).toHaveBeenCalledTimes(2);
      scope.dispose();
    },
  );
  it('clears a denied board and never applies its older authorized list200', async () => {
    const old = deferred(),
      onDenied = vi.fn();
    const request = vi
      .fn()
      .mockReturnValueOnce(old.promise)
      .mockRejectedValueOnce(
        Object.assign(new Error('ACCESS_DENIED'), {
          code: 'ACCESS_DENIED',
          status: 403,
        }),
      );
    const scope = createHttpActionItems(boardId, {
      actorId: 'actor',
      isCurrent: () => true,
      request,
      onDenied,
      mutation: vi.fn(),
    });
    const first = scope.refresh();
    await scope.refresh(true);
    old.resolve(list());
    await first;
    expect(onDenied).toHaveBeenCalledExactlyOnceWith(boardId);
    expect(scope.state.actionItems).toEqual([]);
    expect(scope.ready.value).toBe(false);
    expect(scope.loading.value).toBe(false);
    scope.dispose();
  });
  it('never treats item/write/phase denial as proof of board read loss', () => {
    for (const code of [
      'ACTION_ITEM_NOT_FOUND',
      'ACTION_ITEM_UPDATE_FORBIDDEN',
      'ACTION_ITEM_STATUS_FORBIDDEN',
      'ACTION_NOT_ALLOWED_IN_PHASE',
    ])
      for (const status of [400, 403, 404])
        expect(boardActionItemsReadDenied({ code, status })).toBe(false);
    expect(
      boardActionItemsReadDenied({ code: 'ACCESS_DENIED', status: 403 }),
    ).toBe(true);
    expect(
      boardActionItemsReadDenied({ code: 'BOARD_NOT_FOUND', status: 404 }),
    ).toBe(true);
  });
  it('cannot create offboard or apply a late response after disposal/identity change', async () => {
    const pending = deferred(),
      request = vi.fn().mockReturnValue(pending.promise),
      mutation = vi.fn();
    let current = true;
    const scope = createHttpActionItems(boardId, {
      actorId: 'actor',
      isCurrent: () => current,
      request,
      mutation,
    });
    expect((await scope.command('action-item:create', {})).code).toBe(
      'ACTION_ITEM_CREATE_FORBIDDEN',
    );
    expect(mutation).not.toHaveBeenCalled();
    const read = scope.refresh();
    current = false;
    scope.dispose();
    pending.resolve(list());
    await read;
    expect(scope.state.actionItems).toEqual([]);
  });
});
