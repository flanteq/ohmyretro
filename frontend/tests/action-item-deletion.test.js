import { describe, it, expect, vi } from 'vitest';
vi.mock('../src/lib/i18n', () => ({
  t: (key) => (key.endsWith('deleteItemMessage') ? 'Delete {title}' : key),
}));
import { createActionItemDeletion } from '../src/lib/action-item-deletion';
import { createBoardApiScope } from '../src/lib/api';
import { BOARD_RETRY_WINDOW } from '../src/lib/board-command';
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
};
const item = (version = '1') => ({
  id: 'A',
  boardId: 'board',
  version,
  title: `Version ${version}`,
  capabilities: { canDelete: true },
});
const applied = {
  ok: true,
  status: 'applied',
  result: { refs: { boardId: 'board', actionItemId: 'A' }, resourceGone: true },
};
function setup(options = {}) {
  const dependencies = {
    command: vi.fn().mockResolvedValue(applied),
    readCurrent: vi.fn().mockResolvedValue(item()),
    forget: vi.fn(),
    isCurrent: () => true,
    report: vi.fn(),
    confirm: vi.fn().mockResolvedValue(true),
    ...options,
  };
  return { ...dependencies, scope: createActionItemDeletion(dependencies) };
}
describe('confirmed deletion', () => {
  it('keeps an expired unknown immutable without another network request or fabricated terminal outcome', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-18T12:00:00Z'));
    const fetch = vi.fn(
      async (_path, options) =>
        new Response(
          JSON.stringify({
            ok: false,
            status: 'unknown',
            code: 'COMMIT_UNKNOWN',
            commandId: JSON.parse(options.body).commandId,
          }),
          { status: 503 },
        ),
    );
    vi.stubGlobal('fetch', fetch);
    const mutate = createBoardApiScope('actor', () => true);
    const s = setup({
      command: (_op, payload) =>
        mutate('/api/boards/board/action-items/A', {
          boardId: 'board',
          operation: 'action-item:delete',
          method: 'DELETE',
          body: { expectedVersion: payload.expectedVersion, confirmed: true },
        }),
    });
    try {
      await s.scope.remove(item());
      const original = s.scope.pending.value;
      expect(fetch).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(BOARD_RETRY_WINDOW + 1);
      await s.scope.retry();
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(s.scope.pending.value).toBe(original);
      expect(s.scope.unknown.value).toBe(true);
      expect(s.scope.expired.value).toBe(true);
      s.scope.noticeDeleted('A');
      await s.scope.retry();
      expect(s.scope.pending.value).toBe(original);
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally {
      s.scope.clear();
      mutate.dispose();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
  it('does not read/write before explicit confirmation and cancellation sends nothing', async () => {
    const gate = deferred(),
      s = setup({ confirm: vi.fn(() => gate.promise) });
    const running = s.scope.remove(item());
    expect(s.command).not.toHaveBeenCalled();
    expect(s.readCurrent).not.toHaveBeenCalled();
    gate.resolve(false);
    await running;
    expect(s.command).not.toHaveBeenCalled();
    expect(s.scope.pending.value).toBeNull();
  });
  it('captures A independently of selection and explicitly reconfirms a newer version', async () => {
    const gates = [deferred(), deferred()],
      s = setup({
        confirm: vi
          .fn()
          .mockImplementationOnce(() => gates[0].promise)
          .mockImplementationOnce(() => gates[1].promise),
        readCurrent: vi.fn().mockResolvedValue(item('2')),
      });
    const first = item(),
      running = s.scope.remove(first);
    first.id = 'B';
    first.title = 'Other selection';
    gates[0].resolve(true);
    await vi.waitFor(() => expect(s.confirm).toHaveBeenCalledTimes(2));
    expect(s.command).not.toHaveBeenCalled();
    expect(s.confirm.mock.calls[1][1].message).toContain('Version 2');
    gates[1].resolve(true);
    await running;
    expect(s.command).toHaveBeenCalledExactlyOnceWith('action-item:delete', {
      boardId: 'board',
      actionItemId: 'A',
      expectedVersion: '2',
      confirmed: true,
    });
  });
  it('CAS failure requires another confirmation rather than silently lifting the expected version', async () => {
    const s = setup({
      command: vi
        .fn()
        .mockResolvedValueOnce({
          ok: false,
          status: 'rejected',
          code: 'ACTION_ITEM_VERSION_CONFLICT',
        })
        .mockResolvedValue(applied),
      readCurrent: vi
        .fn()
        .mockResolvedValueOnce(item())
        .mockResolvedValue(item('2')),
    });
    await s.scope.remove(item());
    expect(s.confirm).toHaveBeenCalledTimes(2);
    expect(s.command.mock.calls.map((call) => call[1].expectedVersion)).toEqual(
      ['1', '2'],
    );
  });
  it('retains exact refs-only unknown A through noticed A/B deletion and refuses a replacement target', async () => {
    const s = setup({
      command: vi
        .fn()
        .mockResolvedValueOnce({
          ok: false,
          status: 'unknown',
          code: 'COMMIT_UNKNOWN',
        })
        .mockResolvedValue(applied),
    });
    await s.scope.remove(item());
    const original = s.scope.pending.value;
    expect(Object.isFrozen(original)).toBe(true);
    expect(original).not.toHaveProperty('title');
    s.scope.noticeDeleted('A');
    s.scope.noticeDeleted('B');
    await s.scope.remove({ ...item(), id: 'B' });
    expect(s.command).toHaveBeenCalledTimes(1);
    expect(s.scope.pending.value).toBe(original);
    await s.scope.retry();
    expect(s.command.mock.calls[1][1]).toBe(original);
    expect(s.confirm).toHaveBeenCalledTimes(1);
    expect(s.scope.pending.value).toBeNull();
    expect(s.forget).toHaveBeenCalledWith('A');
  });
  it('fresh policy denial keeps read data and sends no write', async () => {
    const s = setup({
      readCurrent: vi
        .fn()
        .mockResolvedValue({ ...item(), capabilities: { canDelete: false } }),
    });
    await s.scope.remove(item());
    expect(s.command).not.toHaveBeenCalled();
    expect(s.forget).not.toHaveBeenCalled();
    expect(s.report).toHaveBeenCalled();
  });
  it('identity clear fences a held confirmation and all previous pending state', async () => {
    const gate = deferred(),
      s = setup({ confirm: () => gate.promise });
    const running = s.scope.remove(item());
    s.scope.clear();
    gate.resolve(true);
    await running;
    expect(s.command).not.toHaveBeenCalled();
    expect(s.scope.pending.value).toBeNull();
    expect(s.scope.confirming.value).toBe(false);
  });
  it('canonical command NOT_FOUND settles unknown; a read failure alone never fabricates success', async () => {
    const s = setup({
      command: vi
        .fn()
        .mockResolvedValueOnce({ ok: false, status: 'unknown' })
        .mockResolvedValue({
          ok: false,
          status: 'rejected',
          code: 'ACTION_ITEM_NOT_FOUND',
        }),
    });
    await s.scope.remove(item());
    s.scope.noticeDeleted('A');
    expect(s.scope.unknown.value).toBe(true);
    await s.scope.retry();
    expect(s.scope.pending.value).toBeNull();
    expect(s.forget).toHaveBeenCalledWith('A');
  });
});
