import { stub } from '../../test/test-types';
import { BoardsRepository } from './boards.repository';

describe('R3 COMMIT outcome classification', () => {
  it('keeps a confirmed commit successful when a hook fails and continues later hooks', async () => {
    const statements: string[] = [];
    const client = {
      query: jest.fn((sql: string) => {
        statements.push(sql);
        return Promise.resolve({ rows: [] });
      }),
      release: jest.fn(),
    };
    const repository = new BoardsRepository(
      stub({ connect: () => Promise.resolve(client) }),
    );
    const fault = new Error('isolated post-commit callback fault'),
      failed = jest.fn(),
      later = jest.fn();
    await expect(
      repository.transaction((db) => {
        repository.afterCommit(
          db,
          'fault',
          () => {
            throw fault;
          },
          failed,
        );
        repository.afterCommit(db, 'later', later, failed);
        return Promise.resolve(42);
      }),
    ).resolves.toBe(42);
    expect(failed).toHaveBeenCalledWith(fault);
    expect(later).toHaveBeenCalledTimes(1);
    expect(statements).not.toContain('ROLLBACK');
    await repository.transaction(() => Promise.resolve(43));
    expect(later).toHaveBeenCalledTimes(1);
  });
  it.each(['rollback', 'unknown'] as const)(
    'discards pending hooks on %s and clears them before reusing a SQL client',
    async (mode) => {
      const fault = Object.assign(new Error('isolated transaction fault'), {
        code: 'EPIPE',
      });
      let rejectCommit = mode === 'unknown';
      const client = {
        query: jest.fn((sql: string) => {
          if (sql === 'COMMIT' && rejectCommit) {
            rejectCommit = false;
            throw fault;
          }
          return Promise.resolve({ rows: [] });
        }),
        release: jest.fn(),
      };
      const repository = new BoardsRepository(
        stub({ connect: () => Promise.resolve(client) }),
      );
      const ran = jest.fn(),
        failed = jest.fn();
      await expect(
        repository.transaction((db) => {
          repository.afterCommit(db, 'discard', ran, failed);
          if (mode === 'rollback') throw fault;
          return Promise.resolve(42);
        }),
      ).rejects.toBe(fault);
      await repository.transaction(() => Promise.resolve(43));
      expect(ran).not.toHaveBeenCalled();
      expect(failed).not.toHaveBeenCalled();
      if (mode === 'unknown')
        expect(fault).toMatchObject({ commitUnknown: true });
    },
  );
  it.each(['EPIPE', 'ECONNRESET', 'ETIMEDOUT', undefined])(
    'marks transport %s as unknown, including five-letter EPIPE',
    async (code) => {
      const error = Object.assign(new Error('private transport detail'), {
        code,
      });
      const client = {
        query: jest.fn((sql: string) => {
          if (sql === 'COMMIT') throw error;
          return Promise.resolve({ rows: [] });
        }),
        release: jest.fn(),
      };
      const repository = new BoardsRepository(
        stub({
          connect: () => Promise.resolve(client),
        }),
      );
      await expect(
        repository.transaction(() => Promise.resolve(42)),
      ).rejects.toMatchObject({ commitUnknown: true });
      expect(client.release).toHaveBeenCalledTimes(1);
      expect(client.query).toHaveBeenLastCalledWith('ROLLBACK');
    },
  );
  it('preserves a definitive PostgreSQL deferred-trigger ErrorResponse without claiming unknown commit', async () => {
    const error = Object.assign(new Error('synthetic trigger fault'), {
      code: 'P0001',
      severity: 'ERROR',
    });
    const client = {
      query: jest.fn((sql: string) => {
        if (sql === 'COMMIT') throw error;
        return Promise.resolve({ rows: [] });
      }),
      release: jest.fn(),
    };
    const repository = new BoardsRepository(
      stub({
        connect: () => Promise.resolve(client),
      }),
    );
    await expect(
      repository.transaction(() => Promise.resolve(42)),
    ).rejects.toBe(error);
    expect(
      (error as Error & { commitUnknown?: boolean }).commitUnknown,
    ).toBeUndefined();
    expect(client.release).toHaveBeenCalledTimes(1);
  });
});
