import { expect, it, vi } from 'vitest';
vi.mock('../src/lib/i18n', () => ({ t: (key) => key }));
import { createHttpActionItems } from '../src/lib/http-action-items';
import { createActionItemDeletion } from '../src/lib/action-item-deletion';
import { createBoardDeletion } from '../src/lib/board-delete';
const item = (generation, title = 'Source task') => ({
  id: 'task',
  boardId: 'source',
  board: { id: 'source', lifecycleGeneration: generation },
  version: '1',
  title,
  capabilities: { canDelete: true },
});
const list = (generation) => ({
  lifecycleGeneration: generation,
  board: { id: 'source', lifecycleGeneration: generation },
  items: [item(generation)],
});
it('uses the source board generation and fences a late action-item mutation after a newer authoritative read', async () => {
  let finish;
  const request = vi.fn(async () => list('2'));
  const mutation = vi.fn(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const scope = createHttpActionItems('source', {
    actorId: 'actor',
    isCurrent: () => true,
    request,
    mutation,
  });
  await scope.refresh();
  const pending = scope.command('action-item:status:set', {
    actionItemId: 'task',
    expectedVersion: '1',
    status: 'done',
  });
  expect(mutation.mock.calls[0][1].body.expectedLifecycleGeneration).toBe('2');
  request.mockResolvedValue(list('4'));
  await scope.refresh(true);
  finish({ ok: true, status: 'applied', value: item('2', 'Obsolete text') });
  expect((await pending).status).toBe('cancelled');
  expect(scope.state.board.lifecycleGeneration).toBe('4');
  expect(scope.state.actionItems[0].title).toBe('Source task');
  expect(
    (
      await scope.command('action-item:status:set', {
        actionItemId: 'task',
        expectedVersion: '1',
        status: 'done',
        expectedLifecycleGeneration: '2',
      })
    ).code,
  ).toBe('BOARD_LIFECYCLE_STALE');
  expect(mutation).toHaveBeenCalledTimes(1);
  scope.dispose();
});
it('does not delete a same-version task restored during confirmation', async () => {
  const command = vi.fn();
  const deletion = createActionItemDeletion({
    command,
    isCurrent: () => true,
    confirm: vi.fn(async () => true),
    readCurrent: vi.fn(async () => item('2')),
    forget: vi.fn(),
  });
  expect((await deletion.remove(item('0'))).code).toBe('BOARD_LIFECYCLE_STALE');
  expect(command).not.toHaveBeenCalled();
});
it('captures inherited task source generation rather than a separate anchor generation', async () => {
  const command = vi.fn(async () => ({ ok: true, status: 'applied' }));
  const deletion = createActionItemDeletion({
    command,
    isCurrent: () => true,
    confirm: vi.fn(async () => true),
    readCurrent: vi.fn(async () => item('2')),
    forget: vi.fn(),
  });
  await deletion.remove({ ...item('2'), anchor: { lifecycleGeneration: '0' } });
  expect(command.mock.calls[0][1].expectedLifecycleGeneration).toBe('2');
});
it('captures board deletion generation before awaiting confirmation and retains the snapshot body', async () => {
  const mutate = vi.fn(async () => ({ ok: true, status: 'applied' }));
  const request = vi.fn(async () => ({
    lifecycleGeneration: '0',
    commitRevision: '1',
    actionItemsTotal: 0,
    actionItemsOpen: 0,
  }));
  const remove = createBoardDeletion({
    mutate,
    request,
    confirm: vi.fn(async () => true),
    isCurrent: () => true,
  });
  await remove('board');
  expect(mutate.mock.calls[0][1].body.expectedLifecycleGeneration).toBe('0');
});
it('isolates simultaneous inherited task mutations by source board, including a restore during flight', async () => {
  const pending = new Map(),
    generations = new Map([
      ['source-a', '2'],
      ['source-b', '6'],
    ]);
  const request = vi.fn(async (path) => {
    const boardId = path.split('/')[3],
      generation = generations.get(boardId);
    return {
      lifecycleGeneration: generation,
      board: { id: boardId, lifecycleGeneration: generation },
      items: [
        {
          ...item(generation),
          boardId,
          board: { id: boardId, lifecycleGeneration: generation },
        },
      ],
    };
  });
  const mutation = vi.fn(
    (_path, options) =>
      new Promise((resolve) =>
        pending.set(options.boardId, { resolve, options }),
      ),
  );
  const scopes = ['source-a', 'source-b'].map((id) =>
    createHttpActionItems(id, {
      actorId: 'actor',
      isCurrent: () => true,
      request,
      mutation,
    }),
  );
  try {
    await Promise.all(scopes.map((scope) => scope.refresh()));
    const writes = scopes.map((scope) =>
      scope.command('action-item:status:set', {
        actionItemId: 'task',
        expectedVersion: '1',
        status: 'done',
      }),
    );
    expect(
      pending.get('source-a').options.body.expectedLifecycleGeneration,
    ).toBe('2');
    expect(
      pending.get('source-b').options.body.expectedLifecycleGeneration,
    ).toBe('6');
    generations.set('source-a', '4');
    await scopes[0].refresh(true);
    expect(pending.get('source-a').options.isCurrent()).toBe(false);
    expect(pending.get('source-b').options.isCurrent()).toBe(true);
    for (const { resolve } of pending.values())
      resolve({ ok: true, status: 'applied' });
    const outcomes = await Promise.all(writes);
    expect(outcomes[0].status).toBe('cancelled');
    expect(outcomes[1].status).toBe('applied');
    expect(scopes[0].state.board.lifecycleGeneration).toBe('4');
    expect(scopes[1].state.board.lifecycleGeneration).toBe('6');
  } finally {
    scopes.forEach((scope) => scope.dispose());
  }
});
it('retries the exact legacy board-deletion body even after a later bootstrap would publish generation zero', async () => {
  let generation;
  const request = vi.fn(async () => ({
    ...(generation === undefined ? {} : { lifecycleGeneration: generation }),
    commitRevision: '1',
    actionItemsTotal: 1,
    actionItemsOpen: 1,
  }));
  const confirm = vi.fn(async () => true);
  const mutate = vi
    .fn()
    .mockResolvedValueOnce({ status: 'unknown' })
    .mockResolvedValueOnce({ ok: true, status: 'applied' });
  const remove = createBoardDeletion({
    mutate,
    request,
    confirm,
    isCurrent: () => true,
  });
  await remove('board');
  generation = '0';
  await remove('board');
  expect(request).toHaveBeenCalledTimes(1);
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(mutate.mock.calls[1][1].body).toBe(mutate.mock.calls[0][1].body);
  expect(JSON.parse(JSON.stringify(mutate.mock.calls[1][1].body))).toEqual({
    expectedRevision: '1',
    confirmedActionItemsTotal: 1,
  });
});
