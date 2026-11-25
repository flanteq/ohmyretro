import { testConfig } from '../../test/config-fixture';
import { validateSql, verifyLedger } from '../../scripts/migrate.cjs';
import { BoundedClient, databaseConfig } from '../../scripts/pg-client.cjs';
import { Client, QueryResult } from 'pg';

describe('migration policy and driver timeout safety', () => {
  it('accepts applied prefixes or the complete four-file baseline followed by applied entries', () => {
    const files = Array.from({ length: 5 }, (_, i) => ({
      version: i + 1,
      name: `00${i + 1}_known.sql`,
      checksum: `hash${i}`,
    }));
    const row = (
      file: { version: number; name: string; checksum: string },
      kind = 'applied',
    ) => ({
      ...file,
      kind,
      applied_at: new Date(),
    });
    expect(() =>
      verifyLedger(
        files.slice(0, 2).map((file) => row(file)),
        files,
      ),
    ).not.toThrow();
    expect(() =>
      verifyLedger(
        files.map((file, i) => row(file, i < 4 ? 'baseline' : 'applied')),
        files,
      ),
    ).not.toThrow();
    expect(() =>
      verifyLedger(
        files.slice(0, 2).map((file) => row(file, 'baseline')),
        files,
      ),
    ).toThrow('MIGRATION_LEDGER_INVALID');
    expect(() =>
      verifyLedger(
        files.map((file) => row(file, 'baseline')),
        files,
      ),
    ).toThrow('MIGRATION_LEDGER_INVALID');
    expect(() =>
      verifyLedger(
        files.map((file, i) => row(file, i === 2 ? 'baseline' : 'applied')),
        files,
      ),
    ).toThrow('MIGRATION_LEDGER_INVALID');
  });
  it.each(['\r', '\r\n', '\n'])(
    'ends line comments at the PostgreSQL newline %j',
    (newline) => {
      expect(() =>
        validateSql(
          `CREATE TABLE scanner_cr(id integer); -- note${newline}COMMIT;${newline}SELECT 1/0;`,
        ),
      ).toThrow('MIGRATION_TRANSACTION_CONTROL_UNSUPPORTED');
    },
  );
  it.each([
    'BEGIN',
    'START TRANSACTION',
    'COMMIT',
    'END',
    'ROLLBACK',
    'ABORT',
    "PREPARE TRANSACTION 'x'",
    'SAVEPOINT x',
    'RELEASE x',
    'SET standard_conforming_strings=off',
    'RESET ALL',
  ])('rejects top-level %s', (sql) => {
    expect(() => validateSql(`SELECT 1; /* comment */ ${sql};`)).toThrow(
      'MIGRATION_TRANSACTION_CONTROL_UNSUPPORTED',
    );
  });

  it('does not confuse DO bodies, identifiers, strings, or nested comments with transaction controls', () => {
    expect(() =>
      validateSql(`DO $body$ BEGIN RAISE NOTICE 'COMMIT'; END $body$;
      SELECT 'COMMIT; ''ROLLBACK''', E'escaped\\' quote; COMMIT';
      SELECT "COMMIT", foo$tag$ FROM example;
      /* outer /* COMMIT; */ END; */ SELECT 1;`),
    ).not.toThrow();
  });

  it('does not treat backslash as an escape in an ordinary string', () => {
    expect(() =>
      validateSql(
        "CREATE TABLE scanner_partial(id integer); SELECT '\\'; COMMIT; -- '\nSELECT 1/0;",
      ),
    ).toThrow('MIGRATION_TRANSACTION_CONTROL_UNSUPPORTED');
  });

  it('rejects a drifted or gapped ledger before a pending migration', () => {
    const files = [
      { version: 1, name: '001_a.sql', checksum: 'abc' },
      { version: 2, name: '002_b.sql', checksum: 'def' },
    ];
    expect(() =>
      verifyLedger(
        [{ ...files[0], kind: 'applied', applied_at: new Date() }],
        files,
      ),
    ).not.toThrow();
    expect(() =>
      verifyLedger(
        [
          {
            ...files[0],
            checksum: 'wrong',
            kind: 'applied',
            applied_at: new Date(),
          },
        ],
        files,
      ),
    ).toThrow('MIGRATION_CHECKSUM_MISMATCH');
    expect(() =>
      verifyLedger(
        [{ ...files[1], kind: 'applied', applied_at: new Date() }],
        files,
      ),
    ).toThrow('MIGRATION_LEDGER_HISTORY_MISMATCH');
  });

  it('uses structured database settings and pins UTC and timeout policy', () => {
    const options = databaseConfig(testConfig().database, {
      statement_timeout: 5000,
      options: '-c TimeZone=Europe/Moscow',
    });
    expect(options.statement_timeout).toBe(5000);
    expect(options.connectionString).toBeUndefined();
    expect(options.options).toBe(
      '-c search_path=public -c standard_conforming_strings=on -c TimeZone=UTC',
    );
    expect(options.password).toBeInstanceOf(Function);
  });

  it('retires a timed-out promise query before reporting the error', async () => {
    const client = new BoundedClient({});
    const promiseClient: { end: () => Promise<void> } = client;
    const promiseDriver: {
      query: (sql: string) => Promise<QueryResult<Record<string, unknown>>>;
    } = Client.prototype;
    const end = jest.spyOn(promiseClient, 'end').mockResolvedValue(undefined);
    const query = jest
      .spyOn(promiseDriver, 'query')
      .mockRejectedValueOnce(new Error('Query read timeout'));
    try {
      await expect(
        client.query<Record<string, unknown>>('SELECT 1'),
      ).rejects.toThrow('Query read timeout');
      expect(end).toHaveBeenCalledTimes(1);
    } finally {
      query.mockRestore();
    }
  });

  it('retires a timed-out callback query before invoking its callback', () => {
    const client = new BoundedClient({});
    const promiseClient: { end: () => Promise<void> } = client;
    const callbackDriver: {
      query: (sql: string, callback: (error: Error) => void) => void;
    } = Client.prototype;
    const end = jest.spyOn(promiseClient, 'end').mockResolvedValue(undefined);
    const query = jest
      .spyOn(callbackDriver, 'query')
      .mockImplementationOnce((_sql, callback) => {
        callback(new Error('Query read timeout'));
      });
    const callback = jest.fn(() => expect(end).toHaveBeenCalledTimes(1));
    try {
      client.query<Record<string, unknown>>('SELECT 1', callback);
      expect(callback).toHaveBeenCalledTimes(1);
    } finally {
      query.mockRestore();
    }
  });
});
