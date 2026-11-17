import { BoardSnapshotCache, isSnapshotRevision } from './board-snapshot-cache';
import { prepareSnapshotCore, snapshotCoreBytes } from './board-snapshot-core';
import {
  PREPARED_COMMON_OVERHEAD_BYTES,
  projectSnapshot,
} from './board-projections';
import type { BoardsService } from './boards.service';

type State = Awaited<ReturnType<BoardsService['getBoardState']>>;
const state = () =>
  ({
    board: {
      id: 'b',
      name: 'board',
      created_at: new Date(0),
      phase: 'brainstorm',
      max_likes: 3,
      is_guest: false,
      expires_at: new Date(100),
      board_type: 'public',
      timers: {
        duration_minutes: 1,
        started_at: new Date(0),
        is_running: true,
      },
      password_hash: 'never-retain',
      owner_name: 'dynamic',
    },
    columns: [
      {
        id: 'col',
        board_id: 'b',
        name: 'col',
        style: '',
        position: 0,
        created_at: new Date(0),
      },
    ],
    cards: [
      {
        id: 'c',
        text: 'text',
        column: 'col',
        author: 'author',
        created: new Date(0),
        likes: ['liker'],
        comments: 1,
        children: 0,
        parent: null,
        author_name: 'dynamic',
      },
    ],
    comments: [
      {
        id: 'm',
        text: 'text',
        card: 'c',
        author: 'author',
        created: new Date(0),
      },
    ],
  }) as unknown as State;

describe('BoardSnapshotCache', () => {
  it.each([
    undefined,
    null,
    0,
    '',
    'undefined',
    '-1',
    '01',
    '1.0',
    '9223372036854775808',
  ])('bypasses unknown/noncanonical SQL revision %p', (revision) => {
    expect(isSnapshotRevision(revision)).toBe(false);
    const cache = new BoardSnapshotCache('epoch');
    expect(cache.get('b', revision as string)).toBeUndefined();
    expect(cache.tryProducer('b', revision as string)).toBeUndefined();
    expect(cache.usage).toEqual({ entries: 0, bytes: 0, producers: 0 });
  });
  it('retains an immutable allowlisted core with ISO date parity and UUID likes', () => {
    const original = state();
    const core = prepareSnapshotCore(original);
    expect(core.board.created_at).toBe('1970-01-01T00:00:00.000Z');
    expect(core.board.timers).toMatchObject({
      started_at: '1970-01-01T00:00:00.000Z',
    });
    expect(core.cards[0]).toMatchObject({ author: 'author', likes: ['liker'] });
    expect(JSON.stringify(core)).not.toMatch(
      /never-retain|dynamic|password_hash|owner_name|author_name/,
    );
    expect(() => (core.cards[0].likes as string[]).push('poison')).toThrow();
    original.board.created_at.setTime(999);
    original.cards[0].likes.push('other');
    expect(core.board.created_at).toBe('1970-01-01T00:00:00.000Z');
    expect(core.cards[0].likes).toEqual(['liker']);
  });

  it('does not expose staged data before install and requires exact SQL revision', () => {
    const cache = new BoardSnapshotCache('epoch');
    const token = cache.tryProducer('b', '0')!;
    const candidate = cache.prepare(token, state())!;
    expect(cache.get('b', '0')).toBeUndefined();
    cache.install(candidate);
    cache.release(token);
    expect(cache.get('b', '0')).toBe(candidate.core);
    expect(cache.get('b', '1')).toBeUndefined();
    expect(cache.usage.entries).toBe(0);
  });

  it('accounts for prepared registry retention before accepting an entry and reuses the same retained arrays', () => {
    const input = state();
    const bytes = snapshotCoreBytes(input, Number.MAX_SAFE_INTEGER);
    const undersized = new BoardSnapshotCache(
      'epoch',
      bytes,
      bytes - PREPARED_COMMON_OVERHEAD_BYTES,
    );
    const rejected = undersized.tryProducer('b', '0')!;
    expect(undersized.prepare(rejected, input)).toBeUndefined();
    expect(undersized.usage.bytes).toBe(0);
    undersized.release(rejected);
    const cache = new BoardSnapshotCache('epoch', bytes, bytes);
    const producer = cache.tryProducer('b', '0')!;
    const candidate = cache.prepare(producer, input)!;
    cache.install(candidate);
    cache.release(producer);
    const core = cache.get('b', '0')!;
    const projected = projectSnapshot({
      ...core,
      users: [],
      userLikes: '0',
      edits: [],
      ownEdit: null,
      icebreakers: [],
    });
    expect(projected.columns).toBe(core.columns);
    expect(projected.cards).toBe(core.cards);
    expect(projected.comments).toBe(core.comments);
    expect(cache.usage.bytes).toBe(bytes);
    cache.delete('b');
    expect(cache.usage).toEqual({ entries: 0, bytes: 0, producers: 0 });
  });

  it.each(['rollback', 'delete', 'restart'] as const)(
    'fences a late fill after %s',
    (kind) => {
      const cache = new BoardSnapshotCache('epoch');
      const token = cache.tryProducer('b', '0')!;
      const candidate = cache.prepare(token, state())!;
      if (kind === 'rollback') cache.release(token);
      if (kind === 'delete') cache.delete('b');
      if (kind === 'restart') cache.close();
      cache.install(candidate);
      expect(cache.get('b', '0')).toBeUndefined();
      expect(cache.usage).toEqual({ entries: 0, bytes: 0, producers: 0 });
    },
  );

  it('caps clone producers at two and rejects oversized retention without an extra core clone', () => {
    const cache = new BoardSnapshotCache('epoch', 1024, 100);
    const first = cache.tryProducer('b', '0')!;
    const second = cache.tryProducer('c', '0')!;
    expect(cache.tryProducer('d', '0')).toBeUndefined();
    expect(cache.prepare(first, state())).toBeUndefined();
    expect(cache.counters).toMatchObject({ producerSkipped: 1, oversized: 1 });
    cache.release(first);
    cache.release(second);
    expect(cache.usage.producers).toBe(0);
  });

  it('rejects an old fill after SQL has established a newer revision', () => {
    const cache = new BoardSnapshotCache('epoch');
    const old = cache.tryProducer('b', '0')!;
    const late = cache.prepare(old, state())!;
    expect(cache.get('b', '1')).toBeUndefined();
    const current = cache.tryProducer('b', '1')!;
    const fresh = cache.prepare(current, state())!;
    cache.install(fresh);
    cache.install(late);
    cache.release(old);
    expect(cache.get('b', '1')).toBe(fresh.core);
    cache.release(current);
  });

  it('evicts retained entries within the accounting budget and cannot reuse old epoch entries', () => {
    const sample = new BoardSnapshotCache('epoch');
    const token = sample.tryProducer('b', '0')!;
    const bytes = sample.prepare(token, state())!.bytes;
    const cache = new BoardSnapshotCache('epoch', bytes, bytes);
    for (const board of ['b', 'c']) {
      const producer = cache.tryProducer(board, '0')!;
      cache.install(cache.prepare(producer, state())!);
      cache.release(producer);
    }
    expect(cache.usage).toEqual({ entries: 1, bytes, producers: 0 });
    expect(cache.get('b', '0')).toBeUndefined();
    expect(cache.get('c', '0')).toBeDefined();
    expect(new BoardSnapshotCache('new-epoch').get('c', '0')).toBeUndefined();
  });
});
