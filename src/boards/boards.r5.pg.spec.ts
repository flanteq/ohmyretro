import { fixtureFingerprint } from '../../test/config-fixture';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { r3Describe, r3Fixture, commandIntent } from '../../test/r3-fixture';
import { businessInput } from './board-command.types';
import { CommandReceiptsRepository } from './command-receipts.repository';
import { CARD_DETAILS_SQL } from '../cards/cards.repository';

r3Describe(
  'R5 validation, legacy receipts and independent SQL aggregates',
  () => {
    let f: Awaited<ReturnType<typeof r3Fixture>>;
    beforeAll(async () => {
      f = await r3Fixture();
    });
    afterAll(async () => {
      await f?.close();
    });
    it('rejects unseen invalid messages before mutation and retains extra-sensitive WS fingerprint', async () => {
      const owner = await f.user(),
        board = await f.board(owner),
        socket = f.socket(owner, board.id);
      const body = {
        boardId: board.id,
        joinRequestId: socket.data.boardBinding!.joinRequestId,
      };
      for (const invalid of [null, [], undefined])
        expect(
          await f.gateway.handleNewCard(invalid as never, socket),
        ).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
      const read = jest.spyOn(f.cards, 'getCardById');
      const bad = {
        ...body,
        ...commandIntent(),
        columnId: board.columns[0],
        text: 'x'.repeat(8001),
      };
      expect(await f.gateway.handleNewCard(bad, socket)).toMatchObject({
        ok: false,
        code: 'CARD_TEXT_TOO_LONG',
      });
      expect(read).not.toHaveBeenCalled();
      read.mockRestore();
      const input = {
        ...body,
        ...commandIntent(),
        columnId: board.columns[0],
        text: 'valid',
        extra: 'one',
      };
      expect(await f.gateway.handleNewCard(input, socket)).toMatchObject({
        ok: true,
      });
      expect(
        await f.gateway.handleNewCard(
          Object.assign({}, input, { extra: 'two' }),
          socket,
        ),
      ).toMatchObject({ ok: false, code: 'COMMAND_ID_REUSED' });
      expect(
        f.events.filter((x) => x.event === 'event:card:create'),
      ).toHaveLength(1);
    });
    it('replays a retained old long-text receipt and rejects the same unseen input', async () => {
      const owner = await f.user(),
        board = await f.board(owner),
        socket = f.socket(owner, board.id);
      const input = {
        boardId: board.id,
        joinRequestId: socket.data.boardBinding!.joinRequestId,
        ...commandIntent(),
        columnId: board.columns[0],
        text: 'legacy'.repeat(1500),
      };
      const card = await f.cards.createCard(
        owner,
        board.columns[0],
        input.text,
      );
      const db = await f.pool.connect();
      try {
        await new CommandReceiptsRepository(f.boards).record(
          db,
          owner.sub,
          board.id,
          'card:create',
          input,
          fixtureFingerprint('card:create', businessInput(input)),
          board.id,
          true,
          { boardId: board.id, cardId: card.id },
          [],
          null,
        );
      } finally {
        db.release();
      }
      const events = f.events.length;
      expect(await f.gateway.handleNewCard(input, socket)).toMatchObject({
        ok: true,
        replayed: true,
      });
      expect(f.events).toHaveLength(events);
      expect(
        await f.gateway.handleNewCard({ ...input, ...commandIntent() }, socket),
      ).toMatchObject({ ok: false, code: 'CARD_TEXT_TOO_LONG' });
    });
    it.each(['gc', 'revoke'] as const)(
      'revalidates legacy-invalid preflight after %s while queued',
      async (mode) => {
        const owner = await f.user(),
          board = await f.board(owner),
          socket = f.socket(owner, board.id);
        const input = {
          boardId: board.id,
          joinRequestId: socket.data.boardBinding!.joinRequestId,
          ...commandIntent(),
          columnId: board.columns[0],
          text: 'x'.repeat(8001),
        };
        const card = await f.cards.createCard(
          owner,
          board.columns[0],
          input.text,
        );
        const db = await f.pool.connect();
        try {
          await new CommandReceiptsRepository(f.boards).record(
            db,
            owner.sub,
            board.id,
            'card:create',
            input,
            fixtureFingerprint('card:create', businessInput(input)),
            board.id,
            true,
            { boardId: board.id, cardId: card.id },
            [],
            null,
          );
        } finally {
          db.release();
        }
        let unblock!: () => void, validated!: () => void, started!: () => void;
        const held = new Promise<void>((r) => {
            unblock = r;
          }),
          ready = new Promise<void>((r) => {
            validated = r;
          }),
          start = new Promise<void>((r) => {
            started = r;
          });
        const lock = f.coordinator.run(board.id, async () => {
          started();
          await held;
        });
        await start;
        const original = f.gateway.validateInput.bind(
          f.gateway,
        ) as typeof f.gateway.validateInput;
        const validation = jest
          .spyOn(f.gateway, 'validateInput')
          .mockImplementation(async (...args) => {
            await original(...args);
            validated();
          });
        const read = jest.spyOn(f.cards, 'getCardById');
        const pending = f.gateway.handleNewCard(input, socket);
        await ready;
        if (mode === 'gc')
          await f.pool.query(
            'DELETE FROM board_command_receipts WHERE command_id=$1',
            [input.commandId],
          );
        else {
          socket.disconnect = () => socket;
          await f.sessions.revoke(owner.session!);
        }
        unblock();
        await lock;
        expect(await pending).toMatchObject({
          ok: false,
          code: mode === 'gc' ? 'CARD_TEXT_TOO_LONG' : 'AUTH_UNAUTHORIZED',
        });
        expect(read).not.toHaveBeenCalled();
        read.mockRestore();
        validation.mockRestore();
      },
    );
    it('keeps counts/order and measures an indexed independent hot-card plan', async () => {
      const owner = await f.user(),
        board = await f.board(owner);
      const hot = await f.cards.createCard(owner, board.columns[0], 'hot');
      const child = await f.cards.createCard(owner, board.columns[0], 'child');
      await f.pool.query('UPDATE column_cards SET parent_id=$1 WHERE id=$2', [
        hot.id,
        child.id,
      ]);
      await f.pool.query(
        `INSERT INTO users(id,name,type) SELECT uuid_generate_v4(),'synthetic','guest' FROM generate_series(1,100)`,
      );
      await f.pool.query(
        `INSERT INTO card_likes(card_id,author_id) SELECT $1,id FROM users WHERE name='synthetic' LIMIT 100`,
        [hot.id],
      );
      await f.pool.query(
        `INSERT INTO card_comments(id,card_id,author_id,text) SELECT uuid_generate_v4(),$1,$2,'synthetic' FROM generate_series(1,100)`,
        [hot.id, owner.sub],
      );
      const result = await f.cards.getCardById(board.id, hot.id);
      expect(result).toMatchObject({ comments: '100', children: '1' });
      expect(result.likes).toHaveLength(100);
      expect((await f.cards.getCardsByBoard(board.id))[0].id).toBe(hot.id);
      await f.pool.query('ANALYZE');
      const explain = await f.pool.query(
        `EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) ${CARD_DETAILS_SQL} WHERE col.board_id=$1 AND c.id=$2`,
        [board.id, hot.id],
      );
      const plan = explain.rows[0] as Record<string, unknown>;
      const nodes: Record<string, unknown>[] = [];
      function walk(value: unknown) {
        if (Array.isArray(value)) {
          for (const x of value as unknown[]) walk(x);
        } else if (value && typeof value === 'object') {
          const item = value as Record<string, unknown>;
          if ('Actual Rows' in item) nodes.push(item);
          for (const child of Object.values(item)) walk(child);
        }
      }
      walk(plan);
      const joins = nodes.filter((n) =>
        /Join|Nested Loop/.test(String(n['Node Type'])),
      );
      expect(
        Math.max(...joins.map((n) => Number(n['Actual Rows']))),
      ).toBeLessThanOrEqual(1);
      if (process.env.R5_EVIDENCE)
        await writeFile(
          process.env.R5_EVIDENCE + '/hot-card-plan.json',
          JSON.stringify(plan, null, 2),
        );
      expect((await f.boards.countBoardsByUser(owner)).owner).toBeGreaterThan(
        0,
      );
    });

    it('records a large near-limit snapshot baseline and keeps progress light', async () => {
      const owner = await f.user(),
        board = await f.board(owner),
        socket = f.socket(owner, board.id);
      await f.pool.query(
        `INSERT INTO column_cards(id,column_id,author_id,text)
        SELECT uuid_generate_v4(),$1,$2,repeat('я',8000) FROM generate_series(1,300)`,
        [board.columns[0], owner.sub],
      );
      await f.pool.query(
        `INSERT INTO card_comments(id,card_id,author_id,text)
        SELECT uuid_generate_v4(),c.id,$2,repeat('к',4000) FROM column_cards c CROSS JOIN generate_series(1,3) WHERE column_id=$1`,
        [board.columns[0], owner.sub],
      );
      const durations: number[] = [];
      let bytes = 0;
      for (let n = 0; n < 32; n++) {
        const start = performance.now();
        const state = await f.service.getBoardState(board.id);
        bytes = Buffer.byteLength(JSON.stringify(state));
        if (n >= 2) durations.push(performance.now() - start);
        expect(state.cards).toHaveLength(300);
        expect(state.comments).toHaveLength(900);
      }
      const all = jest.spyOn(f.service, 'getBoardState');
      const cursor = f.coordinator.cursor(socket.id)!;
      expect(
        await f.gateway.handleProgress(
          {
            ...cursor,
            requestId: randomUUID(),
            known: { epoch: cursor.epoch, revision: cursor.revision },
          },
          socket,
        ),
      ).toMatchObject({ ok: true });
      expect(all).not.toHaveBeenCalled();
      all.mockRestore();
      durations.sort((a, b) => a - b);
      if (process.env.R5_EVIDENCE)
        await writeFile(
          process.env.R5_EVIDENCE + '/snapshot-baseline.json',
          JSON.stringify(
            {
              cards: 300,
              cardUnits: 8000,
              comments: 900,
              commentUnits: 4000,
              warmed: 30,
              bytes,
              p50: durations[14],
              p95: durations[28],
              memory: process.memoryUsage(),
              scope:
                'same-process service read + JSON, synthetic baseline, not production SLA',
            },
            null,
            2,
          ),
        );
    }, 60000);
  },
);
