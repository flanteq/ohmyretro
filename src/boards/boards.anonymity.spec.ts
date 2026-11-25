import { testSettings } from '../../test/auth-fixture';
import { fixtureFingerprint } from '../../test/config-fixture';
import { randomUUID } from 'node:crypto';
import { stub } from '../../test/test-types';
import { BoardCoordinator } from './board-coordinator';
import { BoardSnapshotCache } from './board-snapshot-cache';
import {
  projectEvent,
  projectEventForViewer,
  projectSnapshot,
  projectOwnEdit,
} from './board-projections';
import { boardShape, boardCreate } from '../common/runtime-validation';
import { BOARD_PROTOCOL } from './board-protocol';
import { businessInput } from './board-command.types';

describe('R12 anonymous viewer boundary', () => {
  const author = randomUUID(),
    other = randomUUID(),
    boardId = randomUUID();
  const card = {
    id: randomUUID(),
    text: 'Idea',
    column: randomUUID(),
    author,
    created: new Date(0).toISOString(),
    likes: [author],
    comments: '1',
    children: '0',
    parent: null,
  };
  const comment = {
    id: randomUUID(),
    card: card.id,
    text: 'Comment',
    author,
    created: card.created,
  };
  const own = { anonymous: true, userId: author },
    foreign = { anonymous: true, userId: other };
  const snapshot = () => ({
    board: { id: boardId, anonymous: true, timers: [] },
    columns: [],
    cards: [card],
    comments: [comment],
    actionItems: [],
    users: [],
    userLikes: '1',
    ownEdit: null,
    edits: [],
    icebreakers: [],
  });

  it.each(['cold', 'warm', 'oversized'] as const)(
    'separates viewers on %s snapshot and leaves server authorship intact',
    (mode) => {
      const raw = snapshot();
      const cache = new BoardSnapshotCache(
        'epoch',
        16384,
        mode === 'oversized' ? 1 : 16384,
      );
      const producer = cache.tryProducer(boardId, '1')!;
      const candidate = cache.prepare(producer, stub(raw));
      if (mode === 'warm') expect(candidate).toBeDefined();
      if (candidate) cache.install(candidate);
      const core = mode === 'cold' ? raw : (cache.get(boardId, '1') ?? raw);
      const input = { ...raw, ...core };
      const a = projectSnapshot(input, own),
        b = projectSnapshot(input, foreign);
      expect(a.cards).toEqual([
        expect.objectContaining({
          isMine: true,
          likedByMe: true,
          likesCount: 1,
        }),
      ]);
      expect(b.cards).toEqual([
        expect.objectContaining({
          isMine: false,
          likedByMe: false,
          likesCount: 1,
        }),
      ]);
      expect(a.comments).toEqual([expect.objectContaining({ isMine: true })]);
      expect(b.comments).toEqual([expect.objectContaining({ isMine: false })]);
      for (const output of [a, b]) {
        expect(JSON.stringify(output)).not.toContain(author);
        expect(JSON.stringify(output)).not.toContain('"author"');
        expect(JSON.stringify(output)).not.toContain('"likes"');
      }
      expect(raw.cards[0].author).toBe(author);
      expect(raw.cards[0].likes).toEqual([author]);
      expect(JSON.stringify(core)).toContain(author);
      cache.release(producer);
    },
  );

  it.each([
    'event:card:group',
    'event:card:move',
    'event:card:delete',
    'event:comment:create',
    'event:comment:delete',
  ])('projects all nested entities in %s for each viewer', (event) => {
    const internal = projectEvent(event, {
      card,
      comment,
      affectedParent: card,
      affectedChildren: [card],
      extraData: { fromColumn: card.column, fromParent: card, toParent: card },
    });
    for (const viewer of [own, foreign]) {
      const output = projectEventForViewer(event, internal, viewer);
      expect(JSON.stringify(output)).not.toContain(author);
      expect(JSON.stringify(output)).not.toContain('"likes"');
      expect(JSON.stringify(output)).not.toContain('"author"');
    }
  });

  it('keeps anonymous likes personal and removes reaction actor but keeps named hands', () => {
    const like = projectEvent('event:card:like', card);
    expect(projectEventForViewer('event:card:like', like, foreign)).toEqual({
      id: card.id,
      column: card.column,
      likesCount: 1,
      likedByMe: false,
    });
    const reaction = projectEvent('event:presentation:reaction', {
      actorId: author,
      emoji: 'heart',
      eventId: 'reaction',
    });
    expect(
      projectEventForViewer('event:presentation:reaction', reaction, own),
    ).toEqual({ emoji: 'heart', eventId: 'reaction' });
    expect(
      projectEventForViewer('event:presentation:reaction', reaction, {
        ...own,
        anonymous: false,
      }),
    ).toEqual(reaction);
    const hand = projectEvent('state:presentation:hand', {
      userId: author,
      raised: true,
    });
    expect(
      projectEventForViewer('state:presentation:hand', hand, foreign),
    ).toEqual(hand);
  });

  it('scrubs editing identity and returns only socket-owned grant fields', () => {
    const lease = {
      cardId: card.id,
      editId: 'lease',
      userId: author,
      name: 'Person',
      socketId: 'socket',
    };
    const output = projectEventForViewer(
      'event:card:editing',
      projectEvent('event:card:editing', lease),
      foreign,
    );
    expect(output).toEqual({ cardId: card.id, editing: true });
    expect(
      projectEventForViewer(
        'event:card:editing',
        { cardId: card.id, editId: 'lease', released: true },
        own,
      ),
    ).toEqual({ cardId: card.id, editing: false });
    expect(projectOwnEdit(lease)).toEqual({ cardId: card.id, editId: 'lease' });
    expect(projectEvent('state:edit:own', null)).toBeNull();
  });

  it('preserves ordinary author/likes/editor shapes', () => {
    const raw = snapshot();
    const output = projectSnapshot(raw, { anonymous: false, userId: other });
    expect(output.cards).toEqual([card]);
    expect(output.comments).toEqual([comment]);
  });

  it('rejects anonymous changes and the old protocol without changing absent-field fingerprints', () => {
    const binding = {
      boardId,
      joinRequestId: randomUUID(),
      requestId: randomUUID(),
      admissionId: randomUUID(),
      admissionMode: 'enter',
    };
    expect(() =>
      boardShape('board:join', { ...binding, boardProtocol: 'visibility-v2' }),
    ).toThrow('PROTOCOL_MISMATCH');
    expect(() =>
      boardShape('board:join', { ...binding, boardProtocol: BOARD_PROTOCOL }),
    ).not.toThrow();
    expect(() =>
      boardShape('phase:set', { ...binding, anonymous: false }),
    ).toThrow('VALIDATION_ERROR');
    const create = {
      name: 'Retro',
      columns: ['0', '1'],
      column_names: ['A', 'B'],
    };
    expect(() => boardCreate({ ...create, anonymous: true })).not.toThrow();
    expect(() => boardCreate(stub({ ...create, anonymous: 'true' }))).toThrow();
    expect(fixtureFingerprint('create', businessInput(create))).toBe(
      fixtureFingerprint(
        'create',
        businessInput({ ...create, anonymous: undefined }),
      ),
    );
    expect(fixtureFingerprint('create', create)).not.toBe(
      fixtureFingerprint('create', { ...create, anonymous: false }),
    );
  });
});

describe('R12 reliable lease ownership publication', () => {
  it('orders release A before acquire B in the same batch without sharing either private grant', async () => {
    const coordinator = new BoardCoordinator(testSettings()),
      boardId = randomUUID(),
      cardId = randomUUID();
    const frames = new Map<string, { event: string; payload: unknown }[]>();
    coordinator.rememberBoard({ id: boardId, anonymous: true });
    coordinator.subscribe('A', boardId, randomUUID());
    coordinator.subscribe('B', boardId, randomUUID());
    coordinator.setStreamPublisher((socket, _event, payload) =>
      frames.set(
        socket,
        (payload as { changes: { event: string; payload: unknown }[] }).changes,
      ),
    );
    const old = coordinator.edits.acquire(
      boardId,
      cardId,
      'A',
      randomUUID(),
      'A',
    );
    let next = '';
    await coordinator.run(boardId, () => {
      coordinator.edits.cancel(boardId, cardId, old.editId, 'A');
      next = coordinator.edits.acquire(
        boardId,
        cardId,
        'B',
        randomUUID(),
        'B',
      ).editId;
      return Promise.resolve();
    });
    expect(frames.get('A')!.map((change) => change.event)).toEqual([
      'event:card:editing',
      'state:edit:own',
      'event:card:editing',
    ]);
    expect(frames.get('A')![1].payload).toBeNull();
    expect(frames.get('B')!.map((change) => change.event)).toEqual([
      'event:card:editing',
      'event:card:editing',
      'state:edit:own',
    ]);
    expect(frames.get('B')![2].payload).toEqual({ cardId, editId: next });
    expect(coordinator.edits.own(boardId, 'A')).toBeNull();
    expect(coordinator.edits.own(boardId, 'B')).toEqual({
      cardId,
      editId: next,
    });
    coordinator.edits.destroy();
  });
  it.each([false, true])(
    'publishes atomic private lease state only when anonymous=%s',
    async (anonymous) => {
      const coordinator = new BoardCoordinator(testSettings()),
        boardId = randomUUID(),
        cardId = randomUUID();
      const frames: {
        socket: string;
        changes: { event: string; payload: unknown }[];
      }[] = [];
      coordinator.rememberBoard({ id: boardId, anonymous });
      coordinator.subscribe('owner-socket', boardId, randomUUID());
      coordinator.subscribe('other-socket', boardId, randomUUID());
      coordinator.setStreamPublisher((socket, _event, payload) =>
        frames.push({
          socket,
          changes: (
            payload as { changes: { event: string; payload: unknown }[] }
          ).changes,
        }),
      );
      let editId = '';
      await coordinator.run(boardId, () => {
        editId = coordinator.edits.acquire(
          boardId,
          cardId,
          'owner-socket',
          randomUUID(),
          'Name',
        ).editId;
        return Promise.resolve();
      });
      expect(frames).toHaveLength(2);
      expect(
        frames
          .find((f) => f.socket === 'owner-socket')!
          .changes.map((c) => c.event),
      ).toEqual(
        anonymous
          ? ['event:card:editing', 'state:edit:own']
          : ['event:card:editing'],
      );
      expect(
        frames
          .find((f) => f.socket === 'other-socket')!
          .changes.map((c) => c.event),
      ).toEqual(['event:card:editing']);
      expect(() =>
        coordinator.edits.acquire(
          boardId,
          randomUUID(),
          'owner-socket',
          randomUUID(),
          'Name',
        ),
      ).toThrow('CARD_EDIT_ALREADY_ACTIVE');
      frames.length = 0;
      coordinator.edits.cancel(boardId, cardId, editId, 'owner-socket');
      expect(frames).toHaveLength(2);
      const ownerChanges = frames.find(
        (f) => f.socket === 'owner-socket',
      )!.changes;
      if (anonymous)
        expect(ownerChanges[1]).toEqual({
          event: 'state:edit:own',
          payload: null,
        });
      else expect(ownerChanges).toHaveLength(1);
      coordinator.edits.destroy();
    },
  );
});
