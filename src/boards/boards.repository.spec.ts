import { stub } from '../../test/test-types';
import { BoardsRepository } from './boards.repository';

describe('R3 COMMIT outcome classification', () => {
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
