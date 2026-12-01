import { unitSessions } from '../../test/auth-fixture';
import { stub } from '../../test/test-types';
import { BoardsService } from './boards.service';
import { DEFAULT_COLUMN_COLORS } from '../columns/column-colors';
import * as bcrypt from 'bcrypt';

jest.mock('bcrypt', () => ({ hash: jest.fn() }));

describe('BoardsService', () => {
  function makeRepo() {
    return {
      getBoardById: jest.fn<Promise<unknown>, unknown[]>(),
      roleGet: jest.fn<Promise<unknown>, unknown[]>(),
      changePhase: jest.fn<Promise<unknown>, unknown[]>(),
    };
  }
  let repo: ReturnType<typeof makeRepo>;
  let service: BoardsService;
  beforeEach(() => {
    repo = makeRepo();
    service = new BoardsService(
      stub(repo),
      stub({}),
      stub({}),
      stub({}),
      stub({}),
      unitSessions(),
    );
  });
  it('does not expose a password hash in a board view', async () => {
    repo.getBoardById.mockResolvedValue({
      id: 'board',
      name: 'Retro',
      password_hash: 'private',
    });
    const board = await service.getBoardById('board');
    expect(board!.board_type).toBe('protected');
    expect(board).not.toHaveProperty('password_hash');
  });
  it('does not grant a default participant role on a protected board', async () => {
    repo.getBoardById.mockResolvedValue({
      id: 'board',
      password_hash: 'private',
    });
    repo.roleGet.mockResolvedValue(undefined);
    expect(await service.roleGet('board', 'stranger')).toBeNull();
  });
  it('does not reopen a closed board through a normal phase change', async () => {
    repo.getBoardById.mockResolvedValue({
      id: 'board',
      phase: 'closed',
      password_hash: null,
    });
    await expect(service.changePhase('board', 'brainstorm')).rejects.toThrow(
      'PHASE_BOARD_CLOSED',
    );
    expect(repo.changePhase).not.toHaveBeenCalled();
  });
  it('applies a manual transition only to the phase that was validated', async () => {
    repo.getBoardById.mockResolvedValue({ id: 'board', phase: 'discussion' });
    repo.changePhase.mockRejectedValue(new Error('PHASE_INVALID_TRANSITION'));
    await expect(service.changePhase('board', 'brainstorm')).rejects.toThrow(
      'PHASE_INVALID_TRANSITION',
    );
    expect(repo.changePhase).toHaveBeenCalledWith(
      'board',
      'brainstorm',
      'discussion',
      undefined,
    );
  });
});

describe('BoardsService.createBoard', () => {
  const user = { sub: 'creator', name: 'Creator', type: 'guest' as const };
  const createdAt = new Date('2026-11-13T10:00:00Z');
  const input = {
    name: 'Selected columns',
    columns: ['2', '0', '3'],
    column_names: ['First', 'Unused', 'Third', 'Fourth'],
    column_colors: ['blue', 'amber', 'violet', DEFAULT_COLUMN_COLORS[3]],
  };
  let client: import('pg').PoolClient;
  function makeRepo() {
    return {
      transaction: jest.fn(
        (operation: (db: import('pg').PoolClient) => Promise<unknown>) =>
          operation(client),
      ),
      createBoard: jest
        .fn()
        .mockResolvedValue({ id: 'created', created_at: createdAt }),
      addOwner: jest.fn<Promise<unknown>, unknown[]>().mockResolvedValue({}),
    };
  }
  let repo: ReturnType<typeof makeRepo>;
  let columns: { createColumn: jest.Mock<Promise<unknown>, unknown[]> };
  let service: BoardsService;
  let log: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    client = stub({ query: jest.fn() });
    repo = makeRepo();
    columns = {
      createColumn: jest
        .fn<Promise<unknown>, unknown[]>()
        .mockResolvedValue({}),
    };
    service = new BoardsService(
      stub(repo),
      stub(columns),
      stub({}),
      stub({}),
      stub({}),
      unitSessions(),
    );
    log = jest.spyOn(console, 'log').mockImplementation(() => {});
    (bcrypt.hash as jest.Mock).mockResolvedValue('hashed-password');
  });

  afterEach(() => jest.restoreAllMocks());

  it('hashes the unseen raw password inside the transaction and returns/logs success only after commit', async () => {
    const now = Date.now();
    jest.spyOn(Date, 'now').mockReturnValue(now);
    let reachCommit!: () => void;
    let finishCommit!: () => void;
    const atCommit = new Promise<void>((resolve) => {
      reachCommit = resolve;
    });
    const commit = new Promise<void>((resolve) => {
      finishCommit = resolve;
    });
    repo.transaction.mockImplementation(async (operation) => {
      expect(bcrypt.hash).not.toHaveBeenCalled();
      const result = await operation(client);
      expect(bcrypt.hash).toHaveBeenCalledWith(' password ', 10);
      reachCommit();
      await commit;
      return result;
    });
    let settled = false;
    const pending = service.createBoard(user, {
      ...input,
      password: ' password ',
    });
    void pending.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await Promise.race([atCommit, pending]);

    expect(repo.createBoard).toHaveBeenCalledWith(
      input.name,
      true,
      new Date(now + 7 * 24 * 60 * 60 * 1000),
      'hashed-password',
      client,
      { hide_ideas: undefined, hide_votes: undefined },
    );
    expect(columns.createColumn.mock.calls).toEqual([
      ['created', 'Third', 'violet', 0, client],
      ['created', 'First', 'blue', 1, client],
      ['created', 'Fourth', DEFAULT_COLUMN_COLORS[3], 2, client],
    ]);
    expect(repo.addOwner).toHaveBeenCalledWith('created', user, client);
    expect(log).not.toHaveBeenCalled();
    expect(settled).toBe(false);

    finishCommit();
    await expect(pending).resolves.toEqual({
      anonymous: false,
      lifecycleGeneration: '0',
      boardId: 'created',
      url: '/board/created',
      createdAt,
    });
    expect(log).toHaveBeenCalledTimes(1);
  });

  it('preserves permanent boards, empty passwords and default colors', async () => {
    const registered = { ...user, type: 'google' as const };
    await service.createBoard(registered, {
      name: 'Permanent',
      columns: ['1', '0'],
      column_names: ['First', 'Second'],
      password: '',
    });
    expect(bcrypt.hash).not.toHaveBeenCalled();
    expect(repo.createBoard).toHaveBeenCalledWith(
      'Permanent',
      false,
      null,
      null,
      client,
      { hide_ideas: undefined, hide_votes: undefined },
    );
    expect(columns.createColumn.mock.calls).toEqual([
      ['created', 'Second', DEFAULT_COLUMN_COLORS[1], 0, client],
      ['created', 'First', DEFAULT_COLUMN_COLORS[0], 1, client],
    ]);
    expect(repo.addOwner).toHaveBeenCalledWith('created', registered, client);
  });

  it('does not write a board or columns when password hashing fails', async () => {
    (bcrypt.hash as jest.Mock).mockRejectedValueOnce(new Error('hash failed'));
    await expect(
      service.createBoard(user, { ...input, password: 'password' }),
    ).rejects.toThrow('hash failed');
    expect(repo.transaction).toHaveBeenCalledTimes(1);
    expect(repo.createBoard).not.toHaveBeenCalled();
    expect(columns.createColumn).not.toHaveBeenCalled();
    expect(repo.addOwner).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it.each([
    { colors: ['blue'] },
    { colors: ['blue', 'coral', 'custom'] },
    { colors: 'blue' },
    { colors: null },
  ])(
    'rejects incomplete or unknown color presets before writes: $colors',
    async ({ colors }) => {
      await expect(
        service.createBoard(
          user,
          stub({
            name: 'Retro',
            columns: ['0', '2'],
            column_names: ['Good', '', 'Next'],
            column_colors: colors,
          }),
        ),
      ).rejects.toMatchObject({ message: 'BOARD_INVALID_COLUMN_COLOR' });
      expect(repo.createBoard).not.toHaveBeenCalled();
      expect(columns.createColumn).not.toHaveBeenCalled();
      expect(repo.addOwner).not.toHaveBeenCalled();
      expect(log).not.toHaveBeenCalled();
    },
  );

  it('rejects a new whitespace-only password without hashing or writing', async () => {
    await expect(
      service.createBoard(user, { ...input, password: '   ' }),
    ).rejects.toMatchObject({ message: 'VALIDATION_ERROR' });
    expect(bcrypt.hash).not.toHaveBeenCalled();
    expect(repo.createBoard).not.toHaveBeenCalled();
    expect(columns.createColumn).not.toHaveBeenCalled();
    expect(repo.addOwner).not.toHaveBeenCalled();
  });

  it.each(['column', 'owner', 'commit'])(
    'does not log success after a %s failure',
    async (stage) => {
      const failure = new Error(`${stage} failed`);
      if (stage === 'column')
        columns.createColumn.mockRejectedValueOnce(failure);
      if (stage === 'owner') repo.addOwner.mockRejectedValueOnce(failure);
      if (stage === 'commit') {
        repo.transaction.mockImplementation(async (operation) => {
          await operation(client);
          throw failure;
        });
      }
      await expect(service.createBoard(user, input)).rejects.toBe(failure);
      expect(log).not.toHaveBeenCalled();
      if (stage === 'column') expect(repo.addOwner).not.toHaveBeenCalled();
    },
  );
});
