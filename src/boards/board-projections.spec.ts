import {
  projectBoard,
  projectEvent,
  projectRefs,
  projectSnapshot,
  prepareSnapshotCommon,
} from './board-projections';
import { randomUUID } from 'node:crypto';
const privateFields = {
  password_hash: 'SENTINEL',
  commit_revision: 'SENTINEL',
  last_activity_at: 'SENTINEL',
  socketId: 'SENTINEL',
  session: 'SENTINEL',
};
const card = {
  id: randomUUID(),
  text: 'Hello',
  author: randomUUID(),
  column: randomUUID(),
  parent: null,
  likes: [],
  comments: '0',
  children: '0',
  created: 'now',
  ...privateFields,
};
describe('R5 public allowlists', () => {
  const envelope = () => ({
    board: { id: 'board', timers: [] },
    columns: [],
    cards: [],
    comments: [],
    users: [],
    edits: [],
    ownEdit: null,
    icebreakers: [],
    userLikes: '0',
  });

  it('reuses only prepared immutable common arrays and keeps recipient fields fresh', () => {
    const raw = {
      columns: [{ id: 'column', created_at: new Date(0), ...privateFields }],
      cards: [{ ...card, likes: ['actor'] }],
      comments: [{ id: 'comment', text: 'text', ...privateFields }],
    };
    const common = prepareSnapshotCommon(raw);
    const first = projectSnapshot({
      ...envelope(),
      ...common,
      users: [{ id: 'a', name: 'First' }],
      userLikes: '1',
    });
    const second = projectSnapshot({
      ...envelope(),
      ...common,
      users: [{ id: 'b', name: 'Second' }],
      userLikes: '0',
    });
    expect(first.columns).toBe(common.columns);
    expect(first.cards).toBe(common.cards);
    expect(second.comments).toBe(common.comments);
    expect(first.users).not.toEqual(second.users);
    expect(first.userLikes).toBe('1');
    expect(second.userLikes).toBe('0');
    expect(JSON.stringify(first)).not.toContain('SENTINEL');
    expect(common.columns[0]).toMatchObject({
      created_at: '1970-01-01T00:00:00.000Z',
    });
    expect(() => (common.cards as unknown[]).push(card)).toThrow();
    raw.cards[0].likes.push('poison');
    expect((common.cards[0] as { likes: string[] }).likes).toEqual(['actor']);
    expect(() =>
      (common.cards[0] as { likes: string[] }).likes.push('poison'),
    ).toThrow();
  });

  it.each(['columns', 'cards', 'comments'] as const)(
    'sanitizes a forged or swapped %s identity instead of trusting other prepared arrays',
    (field) => {
      const common = prepareSnapshotCommon({
        columns: [{ id: 'column' }],
        cards: [card],
        comments: [{ id: 'comment' }],
      });
      const forged = {
        ...common,
        [field]: [{ ...privateFields, id: 'forged' }],
      };
      const out = projectSnapshot({ ...envelope(), ...forged });
      expect(out.columns).not.toBe(common.columns);
      expect(out.cards).not.toBe(common.cards);
      expect(out.comments).not.toBe(common.comments);
      expect(JSON.stringify(out)).not.toContain('SENTINEL');
      const other = prepareSnapshotCommon({
        columns: [],
        cards: [],
        comments: [],
      });
      const swapped = projectSnapshot({
        ...envelope(),
        ...common,
        [field]: other[field],
      });
      expect(swapped.cards).not.toBe(common.cards);
      expect(swapped.columns).not.toBe(common.columns);
    },
  );

  it('projects board, timer, refs and full snapshot without internal additions', () => {
    const board = {
      id: randomUUID(),
      name: 'Retro',
      members_count: '5',
      timers: {
        duration_minutes: null,
        started_at: null,
        is_running: null,
        ...privateFields,
      },
      ...privateFields,
    };
    const out = projectSnapshot({
      board,
      cards: [card],
      columns: [{ id: 'column', name: 'Column', ...privateFields }],
      comments: [
        { id: 'comment', text: 'text', author: 'actor', ...privateFields },
      ],
      users: [{ id: 'actor', name: 'Actor', ...privateFields }],
      edits: [
        {
          cardId: card.id,
          editId: 'lease',
          userId: 'actor',
          name: 'Actor',
          ...privateFields,
        },
      ],
      ownEdit: { cardId: card.id, editId: 'lease', ...privateFields },
      icebreakers: [],
      userLikes: '0',
      ...privateFields,
    });
    expect(JSON.stringify(out)).not.toContain('SENTINEL');
    expect(out.cards).toEqual([
      expect.objectContaining({ author: card.author, comments: '0' }),
    ]);
    expect(projectRefs({ boardId: board.id, ...privateFields })).toEqual({
      boardId: board.id,
    });
    expect(projectBoard({ ...board, timers: [] })).toMatchObject({
      timers: [],
      members_count: '5',
    });
  });
  it.each([
    'event:card:delete',
    'event:card:move',
    'event:card:group',
    'event:comment:create',
    'event:comment:delete',
  ])('projects nested %s', (event) => {
    const result = projectEvent(event, {
      card,
      comment: { id: 'comment', author: 'actor', ...privateFields },
      affectedParent: card,
      affectedChildren: [card],
      extraData: {
        fromColumn: card.column,
        fromParent: card,
        toParent: card,
        ...privateFields,
      },
      ...privateFields,
    });
    expect(JSON.stringify(result)).not.toContain('SENTINEL');
  });
  it('rejects objects in scalar signals and preserves counter types', () => {
    expect(() => projectEvent('state:likes:count', privateFields)).toThrow();
    expect(() => projectEvent('event:card:grab', privateFields)).toThrow();
    expect(projectEvent('state:likes:count', '12')).toBe('12');
    expect(projectEvent('state:likes:count', 12)).toBe(12);
    expect(projectEvent('state:timer', null)).toBeNull();
  });
});
