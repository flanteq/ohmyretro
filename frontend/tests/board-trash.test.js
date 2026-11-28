import { afterEach, expect, it, vi } from 'vitest';
vi.mock('../src/lib/i18n', () => ({ t: (key) => key }));
import { createBoardTrash } from '../src/lib/board-trash';
const row = (generation = '1', revision = '3') => ({
  id: 'board',
  name: 'Synthetic retrospective',
  phase: 'closed',
  lifecycleGeneration: generation,
  revision,
  canRestore: true,
  trashedAt: '2026-11-27T08:00:00.000Z',
  purgeAfter: '2026-12-11T08:00:00.000Z',
});
const list = (items = [row()], page = 1) => ({
  items,
  pagination: { total: items.length, page, pages: page },
});
const applied = (options, operation = 'restore') => ({
  ok: true,
  status: 'applied',
  commandId: options.intent.commandId,
  boardId: 'board',
  message: operation === 'restore' ? 'BOARD_RESTORED' : 'BOARD_PURGED',
  ...(operation === 'restore'
    ? {
        lifecycleGeneration: String(
          BigInt(options.intent.payload.expectedLifecycleGeneration) + 1n,
        ),
        lifecycle: {
          state: 'active',
          generation: String(
            BigInt(options.intent.payload.expectedLifecycleGeneration) + 1n,
          ),
        },
        result: { refs: { boardId: 'board' } },
      }
    : {
        lifecycle: { state: 'purged' },
        result: { refs: {}, resourceGone: true },
      }),
});
const resources = [];
afterEach(() => resources.splice(0).forEach((resource) => resource.dispose()));
async function setup(options = {}) {
  const request = vi.fn(async () => list()),
    mutate = vi.fn(async (_path, options) => applied(options)),
    confirm = vi.fn(async () => true),
    changed = vi.fn();
  const resource = createBoardTrash({
    actorId: 'actor',
    isCurrent: () => true,
    request,
    mutate,
    confirm,
    onChanged: changed,
    ...options,
  });
  resources.push(resource);
  await resource.read();
  return { resource, request, mutate, confirm, changed };
}
it.each(['restore', 'purge'])(
  'sends an owner-confirmed %s with frozen row CAS and no join/preview',
  async (operation) => {
    const fixture = await setup();
    fixture.mutate.mockImplementation(async (_path, options) =>
      applied(options, operation),
    );
    fixture.request.mockResolvedValue(list([]));
    expect(
      await fixture.resource.act(fixture.resource.state.items[0], operation),
    ).toBe(true);
    const [path, options] = fixture.mutate.mock.calls[0];
    expect(path).toBe(
      operation === 'restore'
        ? '/api/boards/board/restore'
        : '/api/boards/trash/board',
    );
    expect(options.method).toBe(operation === 'restore' ? 'POST' : 'DELETE');
    expect(options.intent.payload).toEqual({
      expectedRevision: '3',
      expectedLifecycleGeneration: '1',
      confirmed: true,
    });
    expect(Object.isFrozen(options.intent.payload)).toBe(true);
    expect(fixture.confirm.mock.calls[0][1].danger).toBe(operation === 'purge');
    expect(fixture.changed).toHaveBeenCalledTimes(1);
    expect(
      fixture.request.mock.calls.every(([path]) =>
        path.startsWith('/api/boards/trash?page='),
      ),
    ).toBe(true);
  },
);
it('retains the exact intent after a lost ACK without another confirmation or CAS refresh', async () => {
  const fixture = await setup();
  fixture.mutate
    .mockResolvedValueOnce({ status: 'unknown', autoAttempts: 2 })
    .mockImplementation(async (_path, options) => applied(options));
  await fixture.resource.act(fixture.resource.state.items[0], 'restore');
  const original = fixture.mutate.mock.calls[0][1].intent;
  expect(fixture.resource.state.pending.intent).toBe(original);
  fixture.request.mockResolvedValue(list([]));
  await fixture.resource.retry();
  expect(fixture.mutate.mock.calls[1][1].intent).toBe(original);
  expect(fixture.mutate.mock.calls[1][1].autoAttempts).toBe(2);
  expect(fixture.confirm).toHaveBeenCalledTimes(1);
});
it('captures revision before confirmation and never silently substitutes a newer revision', async () => {
  let accept;
  const fixture = await setup({
    confirm: () =>
      new Promise((resolve) => {
        accept = resolve;
      }),
  });
  const pending = fixture.resource.act(
    fixture.resource.state.items[0],
    'restore',
  );
  fixture.request.mockResolvedValue(list([row('1', '5')]));
  await fixture.resource.read();
  accept(true);
  await pending;
  expect(fixture.mutate.mock.calls[0][1].intent.payload.expectedRevision).toBe(
    '3',
  );
});
it('cancels an old confirmation when the same UUID is trashed in a new cycle', async () => {
  let accept;
  const fixture = await setup({
    confirm: () =>
      new Promise((resolve) => {
        accept = resolve;
      }),
  });
  const pending = fixture.resource.act(
    fixture.resource.state.items[0],
    'purge',
  );
  fixture.request.mockResolvedValue(list([row('3', '7')]));
  await fixture.resource.read();
  accept(true);
  expect(await pending).toBe(false);
  expect(fixture.mutate).not.toHaveBeenCalled();
  expect(fixture.resource.state.error).toBe('BOARD_LIFECYCLE_STALE');
});
it('fences an in-flight old ACK after a new cycle read', async () => {
  let finish;
  const fixture = await setup();
  fixture.mutate.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = fixture.resource.act(
    fixture.resource.state.items[0],
    'restore',
  );
  await Promise.resolve();
  const options = fixture.mutate.mock.calls[0][1];
  fixture.request.mockResolvedValue(list([row('3', '7')]));
  await fixture.resource.read();
  expect(options.isCurrent()).toBe(false);
  finish(applied(options));
  expect(await pending).toBe(false);
  expect(fixture.changed).not.toHaveBeenCalled();
  expect(fixture.resource.state.items[0].lifecycleGeneration).toBe('3');
  expect(fixture.resource.state.pending).toBe(null);
});
it('does not retry an unknown receipt against a later trash cycle', async () => {
  const fixture = await setup();
  fixture.mutate.mockResolvedValue({ status: 'unknown', autoAttempts: 2 });
  await fixture.resource.act(fixture.resource.state.items[0], 'purge');
  expect(fixture.resource.state.pending).not.toBe(null);
  fixture.request.mockResolvedValue(list([row('3', '7')]));
  await fixture.resource.read();
  expect(await fixture.resource.retry()).toBe(false);
  expect(fixture.resource.state.error).toBe('BOARD_LIFECYCLE_STALE');
  expect(fixture.resource.state.pending).toBe(null);
  expect(fixture.mutate).toHaveBeenCalledTimes(1);
  expect(fixture.changed).not.toHaveBeenCalled();
});
it.each([
  'BOARD_TRASH_EXPIRED',
  'BOARD_TRASH_NOT_FOUND',
  'BOARD_LIFECYCLE_STALE',
  'ACCESS_DENIED',
])(
  'refreshes after %s without auto-confirming or retargeting the command',
  async (code) => {
    const fixture = await setup();
    fixture.mutate.mockResolvedValue({ status: 'rejected', code });
    await fixture.resource.act(fixture.resource.state.items[0], 'restore');
    expect(fixture.resource.state.pending).toBe(null);
    expect(fixture.resource.state.error).toBe(code);
    expect(fixture.mutate).toHaveBeenCalledTimes(1);
    expect(fixture.confirm).toHaveBeenCalledTimes(1);
    expect(fixture.changed).not.toHaveBeenCalled();
  },
);
it('requires explicit current-state refresh after retry expiration and never auto-retries', async () => {
  const fixture = await setup();
  fixture.mutate.mockResolvedValue({
    status: 'rejected',
    code: 'COMMAND_EXPIRED',
  });
  await fixture.resource.act(fixture.resource.state.items[0], 'restore');
  expect(fixture.resource.state.expired).toBe(true);
  await fixture.resource.retry();
  expect(fixture.mutate).toHaveBeenCalledTimes(1);
  await fixture.resource.showCurrent();
  expect(fixture.resource.state.pending).toBe(null);
  expect(fixture.resource.state.expired).toBe(false);
});
it('blocks restore after its deadline while preserving explicit purge', async () => {
  const fixture = await setup({
    request: vi.fn(async () => list([{ ...row(), canRestore: false }])),
  });
  expect(
    await fixture.resource.act(fixture.resource.state.items[0], 'restore'),
  ).toBe(false);
  expect(fixture.confirm).not.toHaveBeenCalled();
  fixture.mutate.mockImplementation(async (_path, options) =>
    applied(options, 'purge'),
  );
  expect(
    await fixture.resource.act(fixture.resource.state.items[0], 'purge'),
  ).toBe(true);
});
it('does not mutate after actor change during confirmation', async () => {
  let current = true;
  const fixture = await setup({
    isCurrent: () => current,
    confirm: vi.fn(async () => {
      current = false;
      return true;
    }),
  });
  await fixture.resource.act(fixture.resource.state.items[0], 'purge');
  expect(fixture.mutate).not.toHaveBeenCalled();
});
it('does not republish a late list or keep owner data after denied read', async () => {
  const fixture = await setup();
  let finish;
  fixture.request
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockRejectedValueOnce({ status: 403, code: 'BOARD_TRASH_FORBIDDEN' });
  const old = fixture.resource.read();
  await fixture.resource.read();
  finish(list());
  await old;
  expect(fixture.resource.state.items).toEqual([]);
  expect(fixture.resource.state.fresh).toBe(false);
  expect(fixture.resource.state.error).toBe('BOARD_TRASH_FORBIDDEN');
});
it.each([undefined, '01'])(
  'treats missing or malformed trash generation %s as protocol error',
  async (generation) => {
    const { resource } = await setup({
      request: vi.fn(async () =>
        list([{ ...row(), lifecycleGeneration: generation }]),
      ),
    });
    expect(resource.state.error).toBe('PROTOCOL_MISMATCH');
    expect(resource.state.items).toEqual([]);
  },
);
