import { beforeEach, describe, it, expect, vi } from 'vitest';
vi.mock('../src/lib/api', () => ({ api: vi.fn() }));
vi.mock('../src/lib/i18n', () => ({
  t: (key) =>
    key === 'app.actionItems.deleteMessage'
      ? 'total {total}, open {open}'
      : key === 'app.trash.deleteMessage'
        ? 'total {total}, retention deadline'
        : key,
}));
import { createBoardDeletion } from '../src/lib/board-delete';
let request, mutate, confirm;
beforeEach(() => {
  request = vi.fn();
  mutate = vi.fn();
  confirm = vi.fn().mockResolvedValue(true);
});
const preview = (revision, total) => ({
  commitRevision: revision,
  actionItemsTotal: total,
  actionItemsOpen: total,
});
const applied = { ok: true, status: 'applied' };
describe('board deletion confirmation', () => {
  it('explains trash for a registered owner while keeping guest deletion physical', async () => {
    request.mockResolvedValue(preview('1', 0));
    mutate.mockResolvedValue(applied);
    let guest = false;
    const remove = createBoardDeletion({
      request,
      mutate,
      confirm,
      isCurrent: () => true,
      isGuest: () => guest,
    });
    await remove('ordinary');
    expect(confirm.mock.calls[0][0]).toBe('app.trash.deleteTitle');
    expect(confirm.mock.calls[0][1].message).toBe(
      'total 0, retention deadline',
    );
    expect(confirm.mock.calls[0][1].confirmLabel).toBe('app.trash.move');
    guest = true;
    await remove('guest');
    expect(confirm.mock.calls[1][0]).toBe('app.confirmDelete');
    expect(confirm.mock.calls[1][1].message).toBe('total 0, open 0');
  });
  it('reconfirms fresh counts after a concurrent mutation rather than silently deleting', async () => {
    request
      .mockResolvedValueOnce(preview('9007199254740993', 1))
      .mockResolvedValueOnce(preview('9007199254740994', 2));
    mutate
      .mockResolvedValueOnce({
        status: 'rejected',
        code: 'BOARD_DELETE_CONFIRMATION_CHANGED',
      })
      .mockResolvedValueOnce(applied);
    const remove = createBoardDeletion({
      request,
      mutate,
      confirm,
      isCurrent: () => true,
    });
    expect(await remove('b')).toBe(applied);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(confirm.mock.calls[1][1].message).toBe('total 2, open 2');
    expect(mutate.mock.calls[1][1].body).toEqual({
      expectedRevision: '9007199254740994',
      confirmedActionItemsTotal: 2,
    });
  });
  it('retries unknown outcome with the original confirmation instead of a new destructive intent', async () => {
    request.mockResolvedValue(preview('1', 3));
    mutate
      .mockResolvedValueOnce({ status: 'unknown' })
      .mockResolvedValueOnce(applied);
    const remove = createBoardDeletion({
      request,
      mutate,
      confirm,
      isCurrent: () => true,
    });
    await remove('b');
    await remove('b');
    expect(request).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(mutate.mock.calls[1][1].body).toEqual(mutate.mock.calls[0][1].body);
  });
  it('does not delete after cancellation or a session change during preview', async () => {
    request.mockResolvedValue(preview('1', 0));
    confirm.mockResolvedValue(false);
    const remove = createBoardDeletion({
      request,
      mutate,
      confirm,
      isCurrent: () => true,
    });
    expect(await remove('b')).toBeNull();
    expect(mutate).not.toHaveBeenCalled();
    let current = true;
    request.mockImplementation(async () => {
      current = false;
      return preview('2', 1);
    });
    const replacement = createBoardDeletion({
      request,
      mutate,
      confirm,
      isCurrent: () => current,
    });
    await replacement('b');
    expect(mutate).not.toHaveBeenCalled();
  });
});
