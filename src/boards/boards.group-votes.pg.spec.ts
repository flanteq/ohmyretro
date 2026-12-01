import type { PoolClient } from 'pg';
import type { AuthUserExtended } from '../auth/auth.context';
import type { RetroPhase } from './boards.policy';
import type { CardsService } from '../cards/cards.service';
import type { BoardsRepository } from './boards.repository';
import { ExportRepository } from './export/export.repository';
import { exportOptions } from './export/export.types';
import { gatewayInternals } from '../../test/test-types';
import {
  r3Describe,
  r3Fixture,
  commandIntent,
  gate,
} from '../../test/r3-fixture';

type Card = Awaited<ReturnType<CardsService['getCardById']>>;
type GroupEvent = {
  card: Card;
  affectedChildren: Card[];
  extraData: { fromParent: Card | null; toParent: Card };
};

r3Describe(
  'R7-G final-family votes, narrow placement rights and transactions',
  () => {
    let f: Awaited<ReturnType<typeof r3Fixture>>;
    beforeAll(async () => {
      f = await r3Fixture();
    });
    afterEach(() => {
      f.coordinator.edits.destroy();
      gatewayInternals(f.gateway).capacity.clear();
      jest.restoreAllMocks();
    });
    afterAll(async () => {
      await f?.close();
    });
    async function setup(phase: RetroPhase = 'discussion') {
      const owner = await f.user('google'),
        board = await f.board(owner, phase),
        socket = f.socket(owner, board.id);
      socket.disconnect = () => {
        socket.connected = false;
        return socket;
      };
      return { owner, board, socket };
    }
    type Setup = Awaited<ReturnType<typeof setup>>;
    const binding = (s: Setup, socket = s.socket) => ({
      boardId: s.board.id,
      joinRequestId: socket.data.boardBinding!.joinRequestId,
    });
    const card = async (
      s: Setup,
      text: string,
      column = s.board.columns[0],
    ) => {
      const created = await f.cards.createCard(s.owner, column, text);
      return f.cards.getCardById(s.board.id, created.id);
    };
    const get = (s: Setup, id: string) => f.cards.getCardById(s.board.id, id);
    const groupInput = (s: Setup, from: Card, to: Card, socket = s.socket) => ({
      ...commandIntent(),
      ...binding(s, socket),
      cardId: from.id,
      fromColumn: from.column,
      toColumn: to.column,
      toCard: to.id,
    });
    const group = (s: Setup, from: Card, to: Card, socket = s.socket) =>
      f.gateway.handleGroupCard(groupInput(s, from, to, socket), socket);
    const detach = (
      s: Setup,
      child: Card,
      toColumn = child.column,
      socket = s.socket,
    ) =>
      f.gateway.handleMoveCard(
        {
          ...commandIntent(),
          ...binding(s, socket),
          cardId: child.id,
          fromColumn: child.column,
          toColumn,
        },
        socket,
      );
    async function phase(
      s: Setup,
      targetPhase: Exclude<RetroPhase, 'created'>,
    ) {
      expect(
        await f.gateway.handlePhaseSet(
          { ...commandIntent(), ...binding(s), targetPhase },
          s.socket,
        ),
      ).toMatchObject({ ok: true });
    }
    async function attach(child: Card, root: Card) {
      await f.pool.query(
        'UPDATE column_cards SET parent_id=$2,column_id=$3 WHERE id=$1',
        [child.id, root.id, root.column],
      );
    }
    async function likes(c: Card, users: AuthUserExtended[]) {
      await f.pool.query(
        'INSERT INTO card_likes(card_id,author_id) SELECT $1,unnest($2::uuid[])',
        [c.id, users.map((u) => u.sub)],
      );
    }
    async function waitBlocked(pid: number) {
      const deadline = Date.now() + 5000;
      while (
        !(
          await f.observer.query(
            'SELECT pid FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))',
            [pid],
          )
        ).rowCount
      ) {
        if (Date.now() > deadline)
          throw new Error('Expected PostgreSQL lock wait');
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    }
    async function holdBoard(s: Setup) {
      const db = await f.observer.connect();
      await db.query('BEGIN');
      const pid = (
        await db.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      ).rows[0].pid;
      await db.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [
        s.board.id,
      ]);
      return { db, pid };
    }
    async function state(s: Setup) {
      return (
        await f.pool.query<{
          commit_revision: string;
          last_activity_at: string;
          cards: unknown;
          likes: unknown;
          receipts: unknown;
        }>(
          `SELECT b.commit_revision::text,b.last_activity_at::text,
      (SELECT json_agg(c ORDER BY c.id) FROM column_cards c JOIN board_columns col ON col.id=c.column_id WHERE col.board_id=b.id) AS cards,
      (SELECT json_agg(l ORDER BY l.card_id,l.author_id) FROM card_likes l JOIN column_cards c ON c.id=l.card_id JOIN board_columns col ON col.id=c.column_id WHERE col.board_id=b.id) AS likes,
      (SELECT json_agg(r ORDER BY command_id) FROM board_command_receipts r WHERE r.board_id=b.id) AS receipts FROM boards b WHERE b.id=$1`,
          [s.board.id],
        )
      ).rows;
    }

    it('moves the PO example through real voting→discussion, deduplicates UUIDs and frees the ordinary COUNT budget', async () => {
      const s = await setup('voting'),
        one = await card(s, 'One'),
        two = await card(s, 'Two'),
        three = await card(s, 'Three'),
        four = await card(s, 'Four');
      const petya = await f.user('github'),
        masha = await f.user('ldap');
      const ps = f.socket(petya, s.board.id),
        ms = f.socket(masha, s.board.id);
      await f.boards.setLikesLimit(s.board.id, 2);
      for (const [who, socket, target] of [
        [s.owner, s.socket, one],
        [s.owner, s.socket, two],
        [petya, ps, one],
        [masha, ms, two],
      ] as const) {
        expect(who.name).toBe(s.owner.name); // Different UUIDs with the same label stay distinct.
        expect(
          await f.gateway.handleToggleLike(
            {
              ...commandIntent(),
              ...binding(s, socket),
              cardId: target.id,
              liked: true,
            },
            socket,
          ),
        ).toMatchObject({ ok: true });
      }
      await phase(s, 'discussion');
      expect(await group(s, two, one)).toMatchObject({ ok: true });
      expect((await get(s, one.id)).likes).toEqual(
        [s.owner.sub, petya.sub, masha.sub].sort(),
      );
      expect((await get(s, two.id)).likes).toEqual([]);
      for (const user of [s.owner, petya, masha])
        expect((await f.boards.getUserLikesCount(s.board.id, user)).count).toBe(
          '1',
        );
      await phase(s, 'voting');
      expect(
        await f.gateway.handleToggleLike(
          { ...commandIntent(), ...binding(s), cardId: three.id, liked: true },
          s.socket,
        ),
      ).toMatchObject({ ok: true });
      expect(
        await f.gateway.handleToggleLike(
          { ...commandIntent(), ...binding(s), cardId: four.id, liked: true },
          s.socket,
        ),
      ).toMatchObject({ ok: false, code: 'LIKE_LIMIT_REACHED' });
      expect(
        await f.gateway.handleToggleLike(
          { ...commandIntent(), ...binding(s), cardId: two.id, liked: true },
          s.socket,
        ),
      ).toMatchObject({ ok: false, code: 'LIKE_CHILD_CARD' });
    });

    it('normalizes both complete final families and publishes every final child, without touching unrelated legacy groups', async () => {
      const s = await setup(),
        source = await card(s, 'Source'),
        sc = await card(s, 'Source child'),
        target = await card(s, 'Target', s.board.columns[1]),
        tc = await card(s, 'Target child', s.board.columns[1]),
        unrelated = await card(s, 'Other root'),
        uc = await card(s, 'Other legacy child');
      const a = await f.user('github'),
        b = await f.user('ldap');
      await attach(sc, source);
      await attach(tc, target);
      await attach(uc, unrelated);
      await likes(source, [s.owner, a]);
      await likes(sc, [a, b]);
      await likes(target, [s.owner]);
      await likes(tc, [s.owner, b]);
      await likes(uc, [a]);
      f.events.length = 0;
      expect(await group(s, source, target)).toMatchObject({
        ok: true,
        status: 'applied',
      });
      const payload = f.events.find((e) => e.event === 'event:card:group')!
        .payload as GroupEvent;
      expect(payload.card).toMatchObject({
        id: source.id,
        column: target.column,
        parent: target.id,
        likes: [],
      });
      expect(payload.affectedChildren.map((c) => c.id).sort()).toEqual(
        [sc.id, tc.id].sort(),
      );
      expect(
        payload.affectedChildren.every(
          (c) =>
            c.parent === target.id &&
            c.column === target.column &&
            c.likes.length === 0 &&
            c.text,
        ),
      ).toBe(true);
      expect(payload.extraData.toParent.likes).toEqual(
        [s.owner.sub, a.sub, b.sub].sort(),
      );
      expect(Number(payload.extraData.toParent.children)).toBe(3);
      expect((await get(s, uc.id)).likes).toEqual([a.sub]);
      const snapshot = await f.service.getBoardState(s.board.id);
      expect(
        snapshot.cards
          .filter((c) => c.parent === target.id)
          .every((c) => c.likes.length === 0),
      ).toBe(true);
      expect(snapshot.cards.find((c) => c.id === target.id)?.likes).toEqual(
        payload.extraData.toParent.likes,
      );
    });

    it('reparents only the selected child and never redistributes former-root votes on detach', async () => {
      const s = await setup(),
        old = await card(s, 'Old'),
        child = await card(s, 'Selected'),
        sibling = await card(s, 'Sibling'),
        target = await card(s, 'Target');
      const a = await f.user('github'),
        b = await f.user('ldap');
      await attach(child, old);
      await attach(sibling, old);
      await likes(old, [s.owner]);
      await likes(sibling, [a]);
      await likes(child, [b]);
      expect(await group(s, await get(s, child.id), target)).toMatchObject({
        ok: true,
      });
      expect((await get(s, old.id)).likes).toEqual([s.owner.sub]);
      expect((await get(s, sibling.id)).likes).toEqual([a.sub]);
      expect((await get(s, target.id)).likes).toEqual([b.sub]);
      expect(await detach(s, await get(s, child.id))).toMatchObject({
        ok: true,
      });
      expect(await get(s, child.id)).toMatchObject({ parent: null, likes: [] });
      expect((await get(s, target.id)).likes).toEqual([b.sub]);
    });

    it.each(
      (
        ['created', 'brainstorm', 'voting', 'discussion', 'closed'] as const
      ).flatMap((currentPhase) =>
        (['owner', 'moderator', 'participant', 'readonly'] as const).map(
          (role) => ({ currentPhase, role }),
        ),
      ),
    )(
      'checks source-author/leader placement in $currentPhase for $role',
      async ({ currentPhase, role }) => {
        const s = await setup(currentPhase),
          root = await card(s, 'Root'),
          source = await card(s, 'Source');
        const actor = role === 'owner' ? s.owner : await f.user('github');
        if (role !== 'owner')
          await f.boards.roleSet(s.board.id, actor.sub, role, 'public');
        const socket =
          role === 'owner' ? s.socket : f.socket(actor, s.board.id);
        await f.pool.query('UPDATE column_cards SET author_id=$2 WHERE id=$1', [
          source.id,
          actor.sub,
        ]);
        const allowed =
          currentPhase !== 'closed' &&
          (role === 'owner' ||
            role === 'moderator' ||
            (role === 'participant' && currentPhase === 'brainstorm'));
        const grouped = await group(s, source, root, socket);
        expect(grouped.ok).toBe(allowed);
        const hint = await f.gateway.handleGrabCard(
          { ...binding(s, socket), cardId: source.id },
          socket,
        );
        expect(hint.ok).toBe(allowed);
        if (!allowed) return;
        expect(
          await f.gateway.handleReleaseCard(
            { ...binding(s, socket), cardId: source.id },
            socket,
          ),
        ).toMatchObject({ ok: true });
        expect(
          await detach(s, await get(s, source.id), source.column, socket),
        ).toMatchObject({ ok: true });
        expect(
          await detach(s, await get(s, source.id), s.board.columns[1], socket),
        ).toMatchObject({ ok: true });
      },
    );

    it('keeps same-parent legacy votes unchanged on noop and replay, with existing receipt-marker semantics', async () => {
      const s = await setup(),
        root = await card(s, 'Root'),
        child = await card(s, 'Legacy child');
      await attach(child, root);
      await likes(child, [s.owner]);
      const input = groupInput(s, await get(s, child.id), root);
      const before = (await f.boards.getBoardById(s.board.id))!;
      f.events.length = 0;
      expect(await f.gateway.handleGroupCard(input, s.socket)).toMatchObject({
        ok: true,
        status: 'noop',
        replayed: false,
      });
      expect((await get(s, child.id)).likes).toEqual([s.owner.sub]);
      expect((await get(s, root.id)).likes).toEqual([]);
      const after = (await f.boards.getBoardById(s.board.id))!;
      expect(BigInt(after.commit_revision)).toBe(
        BigInt(before.commit_revision) + 1n,
      );
      expect(after.last_activity_at).toEqual(before.last_activity_at);
      expect(f.events.some((e) => e.event === 'event:card:group')).toBe(false);
      const committed = await state(s);
      expect(await f.gateway.handleGroupCard(input, s.socket)).toMatchObject({
        ok: true,
        status: 'noop',
        replayed: true,
      });
      expect(await state(s)).toEqual(committed);
    });

    it('serializes comment/group in both real board-lock orders and preserves comment/ActionItem card identities', async () => {
      for (const first of ['comment', 'group'] as const) {
        const s = await setup(),
          source = await card(s, 'Source'),
          target = await card(s, 'Target');
        const item = await f.sessions.read(s.owner, (db) =>
          f.actionItems.repo.create(
            s.board.id,
            source.id,
            {
              title: 'Decision',
              description: '',
              assigneeId: null,
              dueDate: null,
            },
            db,
          ),
        );
        const held = await holdBoard(s);
        try {
          const comment = () =>
            f.gateway.addComment(
              {
                ...commandIntent(),
                ...binding(s),
                cardId: source.id,
                text: 'Comment remains here',
              },
              s.socket,
            );
          const one =
            first === 'comment' ? comment() : group(s, source, target);
          await waitBlocked(held.pid);
          const two =
            first === 'comment' ? group(s, source, target) : comment();
          await held.db.query('COMMIT');
          const results = await Promise.all([one, two]);
          expect(results[0]).toMatchObject({ ok: true });
          expect(results[1]).toMatchObject(
            first === 'comment'
              ? { ok: true }
              : { ok: false, code: 'COMMENT_CHILD_CARD' },
          );
          expect(Number((await get(s, source.id)).comments)).toBe(
            first === 'comment' ? 1 : 0,
          );
          expect(
            (await f.actionItems.detail(s.board.id, item.id, s.owner))
              .actionItem,
          ).toMatchObject({
            sourceCardId: source.id,
            version: '1',
            sourceCard: { id: source.id, text: 'Source' },
          });
        } finally {
          await held.db.query('ROLLBACK');
          held.db.release();
        }
      }
    });

    it.each(['before-delete', 'after-delete', 'commit'] as const)(
      'rolls back placement, vote insertion/deletion, receipt and publication on actual %s SQL failure',
      async (fault) => {
        const s = await setup(),
          source = await card(s, 'Source'),
          target = await card(s, 'Target');
        await likes(source, [s.owner]);
        const before = await state(s);
        await f.pool.query(
          "CREATE FUNCTION g_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Isolated grouping SQL fault'; END $$",
        );
        await f.pool.query(
          fault === 'commit'
            ? 'CREATE CONSTRAINT TRIGGER g_failure AFTER DELETE ON card_likes DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION g_fail()'
            : `CREATE TRIGGER g_failure ${fault === 'before-delete' ? 'BEFORE' : 'AFTER'} DELETE ON card_likes FOR EACH ROW EXECUTE FUNCTION g_fail()`,
        );
        f.events.length = 0;
        try {
          expect(await group(s, source, target)).toMatchObject({
            ok: false,
            code: 'SERVER_ERROR',
          });
          expect(await state(s)).toEqual(before);
          expect(f.events.some((e) => e.event === 'event:card:group')).toBe(
            false,
          );
        } finally {
          await f.pool.query(
            'DROP TRIGGER g_failure ON card_likes; DROP FUNCTION g_fail()',
          );
        }
      },
    );

    it('retains successful COMMIT state/receipt on lost confirmation and resolves immutable retry without another transfer', async () => {
      const s = await setup(),
        source = await card(s, 'Source'),
        target = await card(s, 'Target');
      await likes(source, [s.owner]);
      await likes(target, [s.owner]);
      const input = groupInput(s, source, target);
      const original = f.boards.transaction.bind(
        f.boards,
      ) as BoardsRepository['transaction'];
      let once = true;
      const failure = jest
        .spyOn(f.boards, 'transaction')
        .mockImplementation(
          async <T>(operation: (db: PoolClient) => Promise<T>) => {
            const result = await original(operation);
            if (once) {
              once = false;
              throw Object.assign(
                new Error('Isolated successful COMMIT lost confirmation'),
                { commitUnknown: true },
              );
            }
            return result;
          },
        );
      f.events.length = 0;
      try {
        expect(await f.gateway.handleGroupCard(input, s.socket)).toMatchObject({
          ok: false,
          code: 'COMMIT_UNKNOWN',
        });
      } finally {
        failure.mockRestore();
      }
      expect(f.events.some((e) => e.event === 'event:card:group')).toBe(false);
      expect((await get(s, target.id)).likes).toEqual([s.owner.sub]);
      expect((await get(s, source.id)).likes).toEqual([]);
      const committed = await state(s);
      expect(await f.gateway.handleGroupCard(input, s.socket)).toMatchObject({
        ok: true,
        replayed: true,
        needsSync: true,
      });
      expect(await state(s)).toEqual(committed);
      expect(
        (await f.service.getBoardState(s.board.id)).cards.find(
          (c) => c.id === target.id,
        )?.likes,
      ).toEqual([s.owner.sub]);
    });

    it.each(['phase', 'role'] as const)(
      'denies stale group after a real %s writer wins the board lock',
      async (change) => {
        const s = await setup(),
          source = await card(s, 'Source'),
          target = await card(s, 'Target'),
          mod = await f.user('github');
        await f.boards.roleSet(s.board.id, mod.sub, 'moderator', 'public');
        const socket = f.socket(mod, s.board.id),
          held = await holdBoard(s);
        try {
          const pending = group(s, source, target, socket);
          await waitBlocked(held.pid);
          if (change === 'phase')
            await held.db.query(
              "UPDATE boards SET phase='voting' WHERE id=$1",
              [s.board.id],
            );
          else
            await held.db.query(
              "UPDATE board_members SET role='participant' WHERE board_id=$1 AND user_id=$2",
              [s.board.id, mod.sub],
            );
          await held.db.query('COMMIT');
          expect(await pending).toMatchObject(
            change === 'phase'
              ? { ok: true }
              : { ok: false, code: 'CARD_MOVE_FORBIDDEN' },
          );
          if (change === 'role')
            expect((await get(s, source.id)).parent).toBeNull();
        } finally {
          await held.db.query('ROLLBACK');
          held.db.release();
        }
      },
    );

    it('allows an authorized group which wins before demotion, then denies further discussion placement without changing leases', async () => {
      const s = await setup(),
        source = await card(s, 'Source'),
        target = await card(s, 'Target'),
        mod = await f.user('github');
      await f.boards.roleSet(s.board.id, mod.sub, 'moderator', 'public');
      const socket = f.socket(mod, s.board.id),
        entered = gate(),
        resume = gate();
      const merge = f.cardsRepo.consolidateFamilyLikes.bind(
        f.cardsRepo,
      ) as typeof f.cardsRepo.consolidateFamilyLikes;
      let actorPid = 0;
      const hold = jest
        .spyOn(f.cardsRepo, 'consolidateFamilyLikes')
        .mockImplementation(async (boardId, rootId, db) => {
          actorPid = (
            await db.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
          ).rows[0].pid;
          entered.release();
          await resume.wait;
          return merge(boardId, rootId, db);
        });
      const update = await f.observer.connect();
      try {
        const pending = group(s, source, target, socket);
        await entered.wait;
        const demotion = (async () => {
          await update.query('BEGIN');
          await update.query('SELECT id FROM boards WHERE id=$1 FOR UPDATE', [
            s.board.id,
          ]);
          await update.query(
            "UPDATE board_members SET role='participant' WHERE board_id=$1 AND user_id=$2",
            [s.board.id, mod.sub],
          );
          await update.query('COMMIT');
        })();
        await waitBlocked(actorPid);
        resume.release();
        expect(await pending).toMatchObject({ ok: true });
        await demotion;
        expect(
          await detach(s, await get(s, source.id), source.column, socket),
        ).toMatchObject({ ok: false, code: 'CARD_MOVE_FORBIDDEN' });
      } finally {
        resume.release();
        hold.mockRestore();
        await update.query('ROLLBACK');
        update.release();
      }
    });

    it('uses canonical UUID identity for final payloads and uppercase same-parent noop without changing receipt input', async () => {
      const s = await setup(),
        source = await card(s, 'Source'),
        target = await card(s, 'Target'),
        child = await card(s, 'Target legacy child');
      await attach(child, target);
      await likes(source, [s.owner]);
      await likes(child, [s.owner]);
      const input = {
        ...groupInput(s, source, target),
        cardId: source.id.toUpperCase(),
        toCard: target.id.toUpperCase(),
      };
      f.events.length = 0;
      expect(
        await f.gateway.handleGroupCard(
          { ...groupInput(s, source, source), toCard: source.id.toUpperCase() },
          s.socket,
        ),
      ).toMatchObject({ ok: false, code: 'ACCESS_DENIED' });
      expect(await f.gateway.handleGroupCard(input, s.socket)).toMatchObject({
        ok: true,
      });
      const payload = f.events.find((e) => e.event === 'event:card:group')!
        .payload as GroupEvent;
      expect(payload.card).toMatchObject({ id: source.id, likes: [] });
      expect(payload.extraData.toParent).toMatchObject({
        id: target.id,
        likes: [s.owner.sub],
      });
      expect(payload.affectedChildren).toMatchObject([
        { id: child.id, likes: [] },
      ]);
      await likes(source, [s.owner]); // Legacy child vote must survive even an uppercase same-parent noop.
      expect(
        await f.gateway.handleGroupCard(
          { ...input, ...commandIntent() },
          s.socket,
        ),
      ).toMatchObject({ ok: true, status: 'noop' });
      expect((await get(s, source.id)).likes).toEqual([s.owner.sub]);
    });

    it('serializes session revocation with group and rejects the losing or subsequent authenticated command', async () => {
      const revoked = await setup(),
        a = await card(revoked, 'A'),
        b = await card(revoked, 'B');
      const revokeFirst = await f.observer.connect();
      await revokeFirst.query('BEGIN');
      try {
        const pid = (
          await revokeFirst.query<{ pid: number }>(
            'SELECT pg_backend_pid() AS pid',
          )
        ).rows[0].pid;
        await revokeFirst.query(
          'UPDATE auth_sessions SET revoked_at=clock_timestamp() WHERE id=$1',
          [revoked.owner.session!.id],
        );
        const pending = group(revoked, a, b);
        await waitBlocked(pid);
        await revokeFirst.query('COMMIT');
        expect(await pending).toMatchObject({
          ok: false,
          code: 'AUTH_UNAUTHORIZED',
        });
        expect((await get(revoked, a.id)).parent).toBeNull();
      } finally {
        await revokeFirst.query('ROLLBACK');
        revokeFirst.release();
      }

      const s = await setup(),
        source = await card(s, 'Source'),
        target = await card(s, 'Target');
      await likes(source, [s.owner]);
      const entered = gate(),
        resume = gate();
      const merge = f.cardsRepo.consolidateFamilyLikes.bind(
        f.cardsRepo,
      ) as typeof f.cardsRepo.consolidateFamilyLikes;
      let actorPid = 0;
      const hold = jest
        .spyOn(f.cardsRepo, 'consolidateFamilyLikes')
        .mockImplementation(async (boardId, rootId, db) => {
          actorPid = (
            await db.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
          ).rows[0].pid;
          entered.release();
          await resume.wait;
          return merge(boardId, rootId, db);
        });
      try {
        const originalInput = groupInput(s, source, target);
        const pending = f.gateway.handleGroupCard(originalInput, s.socket);
        await entered.wait;
        const revoke = f.sessions.revoke(s.owner.session!);
        await waitBlocked(actorPid);
        resume.release();
        expect(await pending).toMatchObject({ ok: true });
        await revoke;
        expect((await get(s, target.id)).likes).toEqual([s.owner.sub]);
        expect((await get(s, source.id)).parent).toBe(target.id);
        expect(
          await f.gateway.handleGroupCard(
            { ...originalInput, ...commandIntent() },
            s.socket,
          ),
        ).toMatchObject({ ok: false, code: 'AUTH_UNAUTHORIZED' });
      } finally {
        resume.release();
        hold.mockRestore();
      }
    });

    it.each(['own', 'foreign'] as const)(
      'preserves a %s lease on former-family sibling and allows the same editor to save after grouping is denied',
      async (mode) => {
        const s = await setup('brainstorm'),
          old = await card(s, 'Old'),
          child = await card(s, 'Child'),
          sibling = await card(s, 'Sibling'),
          target = await card(s, 'Target');
        await attach(child, old);
        await attach(sibling, old);
        const mod = await f.user('github');
        await f.boards.roleSet(s.board.id, mod.sub, 'moderator', 'public');
        const actor = mode === 'own' ? s.socket : f.socket(mod, s.board.id);
        const start = await f.gateway.handleEditStart(
          { ...commandIntent(), ...binding(s), cardId: sibling.id },
          s.socket,
        );
        if (!start.ok || !start.edit) throw new Error('Expected editor lease');
        const lease = f.coordinator.edits.assertOwner(
            s.board.id,
            sibling.id,
            start.edit.editId,
            s.socket.id,
          ),
          expiresAt = lease.expiresAt;
        expect(
          await group(s, await get(s, child.id), target, actor),
        ).toMatchObject({ ok: false, code: 'CARD_EDIT_LOCKED' });
        expect(
          f.coordinator.edits.assertOwner(
            s.board.id,
            sibling.id,
            start.edit.editId,
            s.socket.id,
          ).expiresAt,
        ).toBe(expiresAt);
        expect(
          await f.gateway.handleEditSave(
            {
              ...commandIntent(),
              ...binding(s),
              cardId: sibling.id,
              editId: start.edit.editId,
              text: 'Same editor saved',
            },
            s.socket,
          ),
        ).toMatchObject({ ok: true });
        expect((await get(s, sibling.id)).text).toBe('Same editor saved');
        expect((await get(s, child.id)).parent).toBe(old.id);
      },
    );

    it('serializes vote/group and target unlike/group in both orders while both commands are allowed in voting', async () => {
      for (const first of ['vote', 'group'] as const) {
        const s = await setup('voting'),
          source = await card(s, 'Source'),
          target = await card(s, 'Target'),
          held = await holdBoard(s);
        const vote = () =>
          f.gateway.handleToggleLike(
            {
              ...commandIntent(),
              ...binding(s),
              cardId: source.id,
              liked: true,
            },
            s.socket,
          );
        try {
          const one = first === 'vote' ? vote() : group(s, source, target);
          await waitBlocked(held.pid);
          const two = first === 'vote' ? group(s, source, target) : vote();
          await held.db.query('COMMIT');
          expect(await one).toMatchObject({ ok: true });
          expect(await two).toMatchObject(
            first === 'vote'
              ? { ok: true }
              : { ok: false, code: 'LIKE_CHILD_CARD' },
          );
          expect((await get(s, source.id)).likes).toEqual([]);
          expect((await get(s, target.id)).likes).toEqual(
            first === 'vote' ? [s.owner.sub] : [],
          );
        } finally {
          await held.db.query('ROLLBACK');
          held.db.release();
        }
      }
      for (const first of ['unlike', 'group'] as const) {
        const s = await setup('voting'),
          source = await card(s, 'Source'),
          target = await card(s, 'Target');
        await likes(source, [s.owner]);
        await likes(target, [s.owner]);
        const held = await holdBoard(s);
        const unlike = () =>
          f.gateway.handleToggleLike(
            {
              ...commandIntent(),
              ...binding(s),
              cardId: target.id,
              liked: false,
            },
            s.socket,
          );
        try {
          const one = first === 'unlike' ? unlike() : group(s, source, target);
          await waitBlocked(held.pid);
          const two = first === 'unlike' ? group(s, source, target) : unlike();
          await held.db.query('COMMIT');
          expect(await one).toMatchObject({ ok: true });
          expect(await two).toMatchObject({ ok: true });
          expect((await get(s, target.id)).likes).toEqual(
            first === 'unlike' ? [s.owner.sub] : [],
          );
          expect((await get(s, source.id)).likes).toEqual([]);
        } finally {
          await held.db.query('ROLLBACK');
          held.db.release();
        }
      }
    });

    it('checks only actual source authorship, allowing own root with foreign children and denying stale or foreign sources', async () => {
      const s = await setup('brainstorm'),
        source = await card(s, 'Own root'),
        child = await card(s, 'Foreign child'),
        target = await card(s, 'Foreign root'),
        participant = await f.user('github');
      await f.pool.query('UPDATE column_cards SET author_id=$2 WHERE id=$1', [
        source.id,
        participant.sub,
      ]);
      await attach(child, source);
      const socket = f.socket(participant, s.board.id);
      expect(await group(s, source, target, socket)).toMatchObject({
        ok: true,
      });
      expect((await get(s, child.id)).parent).toBe(target.id);
      expect(
        await detach(s, await get(s, source.id), source.column, socket),
      ).toMatchObject({ ok: true });
      expect(
        await group(s, await get(s, child.id), await get(s, source.id), socket),
      ).toMatchObject({ ok: false, code: 'CARD_MOVE_FORBIDDEN' });
      const held = await holdBoard(s);
      try {
        const pending = group(
          s,
          await get(s, source.id),
          await get(s, target.id),
          socket,
        );
        await waitBlocked(held.pid);
        await held.db.query(
          'UPDATE column_cards SET author_id=$2 WHERE id=$1',
          [source.id, s.owner.sub],
        );
        await held.db.query('COMMIT');
        expect(await pending).toMatchObject({
          ok: false,
          code: 'CARD_MOVE_FORBIDDEN',
        });
      } finally {
        await held.db.query('ROLLBACK');
        held.db.release();
      }
    });

    it('rejects closed leader moves, permits them after reopen and fences a closed export after reopen, move and close', async () => {
      const s = await setup('closed'),
        source = await card(s, 'Closed source'),
        child = await card(s, 'Child');
      await attach(child, source);
      const item = await f.sessions.read(s.owner, (db) =>
        f.actionItems.repo.create(
          s.board.id,
          source.id,
          {
            title: 'Decision',
            description: '',
            assigneeId: null,
            dueDate: null,
          },
          db,
        ),
      );
      expect(await detach(s, source, s.board.columns[1])).toMatchObject({
        ok: false,
        code: 'ACTION_NOT_ALLOWED_IN_PHASE',
      });
      const exp = new ExportRepository(f.pool, f.sessions, f.service),
        signal = new AbortController().signal;
      const capture = await exp.capture(
        s.board.id,
        s.owner,
        exportOptions({ format: 'markdown', includeAuthors: false }),
        signal,
      );
      expect(
        await f.gateway.httpPhase(
          s.board.id,
          s.owner,
          'created',
          'board:state:reopen',
          commandIntent(),
        ),
      ).toMatchObject({ ok: true });
      await phase(s, 'brainstorm');
      await phase(s, 'discussion');
      expect(await detach(s, source, s.board.columns[1])).toMatchObject({
        ok: true,
      });
      expect((await get(s, child.id)).column).toBe(s.board.columns[1]);
      expect(
        (await f.actionItems.detail(s.board.id, item.id, s.owner)).actionItem,
      ).toMatchObject({ sourceCardId: source.id, version: '1' });
      await phase(s, 'closed');
      await expect(
        exp.handoff(s.board.id, s.owner, capture, signal, () => {
          throw new Error('Must not deliver stale export');
        }),
      ).rejects.toThrow('EXPORT_STATE_CHANGED');
    });

    it('keeps group-first voting and automatic phase transitions under the existing phase policy', async () => {
      const s = await setup('brainstorm'),
        source = await card(s, 'Source'),
        target = await card(s, 'Target');
      expect(await group(s, source, target)).toMatchObject({ ok: true });
      await phase(s, 'voting');
      expect(
        await f.gateway.handleToggleLike(
          { ...commandIntent(), ...binding(s), cardId: source.id, liked: true },
          s.socket,
        ),
      ).toMatchObject({ ok: false, code: 'LIKE_CHILD_CARD' });
      expect(
        await f.gateway.handleToggleLike(
          { ...commandIntent(), ...binding(s), cardId: target.id, liked: true },
          s.socket,
        ),
      ).toMatchObject({ ok: true });
      await f.timers.start(s.board.id, 1);
      await f.pool.query(
        "UPDATE board_timer SET started_at=clock_timestamp()-interval '2 minutes' WHERE board_id=$1",
        [s.board.id],
      );
      expect((await f.boards.advanceExpiredTimers(s.board.id))[0].phase).toBe(
        'discussion',
      );
      expect(await detach(s, await get(s, source.id))).toMatchObject({
        ok: true,
      });
      expect((await get(s, target.id)).likes).toEqual([s.owner.sub]);
      await f.timers.start(s.board.id, 1);
      await f.pool.query(
        "UPDATE board_timer SET started_at=clock_timestamp()-interval '2 minutes' WHERE board_id=$1",
        [s.board.id],
      );
      expect((await f.boards.advanceExpiredTimers(s.board.id))[0].phase).toBe(
        'closed',
      );
      expect(
        await group(s, await get(s, source.id), await get(s, target.id)),
      ).toMatchObject({ ok: false, code: 'ACTION_NOT_ALLOWED_IN_PHASE' });
      expect(
        await f.gateway.httpPhase(
          s.board.id,
          s.owner,
          'created',
          'board:state:reopen',
          commandIntent(),
        ),
      ).toMatchObject({ ok: true });
      await phase(s, 'brainstorm');
      await phase(s, 'discussion');
      expect(
        await group(s, await get(s, source.id), await get(s, target.id)),
      ).toMatchObject({ ok: true });
    });
  },
);
