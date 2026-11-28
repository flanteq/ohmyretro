import {
  mkdtempSync,
  writeFileSync,
  mkdirSync,
  symlinkSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { rootCertificates } from 'node:tls';
import type { ConnectionOptions, PeerCertificate } from 'node:tls';
import {
  loadConfig,
  parseConfigArgs,
  validateConfig,
} from '../../scripts/app-config.cjs';
import { databaseConfig, BoundedClient } from '../../scripts/pg-client.cjs';
import { testConfig } from '../../test/config-fixture';
import { stub } from '../../test/test-types';
import { calendarAt } from './calendar';
import { formatReportDate } from '../boards/export/report-render';

const valid = () => ({
  version: 1,
  app: { publicOrigins: ['https://retro.example.invalid'] },
  database: { host: 'db', name: 'retro_test', user: 'postgres', password: '' },
  auth: { jwtSecret: 'synthetic-canary-never-print' },
});
describe('R14 full file configuration', () => {
  let directory: string;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'config-fixture-'));
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));
  const file = () => join(directory, 'config.yml');
  const write = (value: unknown) =>
    writeFileSync(file(), JSON.stringify(value));
  it('normalizes defaults, deep freezes and never consults app ENV', () => {
    write(valid());
    const previous = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'ambient-secret-must-not-win';
    try {
      const config = loadConfig(file());
      expect(config.auth.jwtSecret).toBe('synthetic-canary-never-print');
      expect(config.app.displayTimeZone).toBe('UTC');
      expect(config.boards).toEqual({
        trashRetentionDays: 14,
        maxConcurrent: 30,
        maxConnectionsPerBoard: 50,
      });
      expect(config.auth.google.enabled).toBe(false);
      expect(Object.isFrozen(config.app.publicOrigins)).toBe(true);
      expect(Object.isFrozen(config.auth.ldap.tls)).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = previous;
    }
  });
  it('defaults trash retention only when absent and bounds explicit days', () => {
    expect(validateConfig(valid()).boards.trashRetentionDays).toBe(14);
    expect(
      validateConfig({ ...valid(), boards: { trashRetentionDays: 7 } }).boards
        .trashRetentionDays,
    ).toBe(7);
    for (const value of [null, '', '14', false, 0, -1, 1.5, 3651])
      expect(() =>
        validateConfig({ ...valid(), boards: { trashRetentionDays: value } }),
      ).toThrow('boards.trashRetentionDays');
  });
  it.each([
    'version: 1\nversion: 1',
    'a: &value {}\nb: *value',
    'a: !!str hello',
    'a: !include certs/private',
    '---\n{}\n---\n{}',
    '__proto__: {}',
    'a: { <<: {} }',
    'a: [1,2',
  ])('rejects unsafe or malformed YAML without source excerpts', (source) => {
    writeFileSync(file(), source + '\n# synthetic-canary-never-print');
    expect(() => loadConfig(file())).toThrow('CONFIG_YAML_INVALID file');
  });
  it('bounds files, requires regular files and missing config never falls back', () => {
    expect(() => loadConfig(file())).toThrow('CONFIG_FILE_INVALID file');
    expect(() => loadConfig(directory)).toThrow('CONFIG_FILE_INVALID file');
    writeFileSync(file(), ' '.repeat(65537));
    expect(() => loadConfig(file())).toThrow('CONFIG_FILE_INVALID file');
  });
  it.each([
    (v: ReturnType<typeof valid>) => ({ ...v, app: { ...v.app, port: 4000 } }),
    (v: ReturnType<typeof valid>) => ({
      ...v,
      auth: { ...v.auth, jwtSecret: '' },
    }),
    (v: ReturnType<typeof valid>) => ({
      ...v,
      app: { ...v.app, publicOrigins: ['http://public.example.invalid'] },
    }),
    (v: ReturnType<typeof valid>) => ({
      ...v,
      app: { ...v.app, trustedProxyCidrs: ['0.0.0.0/0'] },
    }),
    (v: ReturnType<typeof valid>) => ({
      ...v,
      app: { ...v.app, displayTimeZone: '+03:00' },
    }),
    (v: ReturnType<typeof valid>) => ({
      ...v,
      boards: { maxConcurrent: '30' },
    }),
    (v: ReturnType<typeof valid>) => ({
      ...v,
      database: {
        host: v.database.host,
        name: v.database.name,
        user: v.database.user,
      },
    }),
    (v: ReturnType<typeof valid>) => ({
      ...v,
      auth: { ...v.auth, google: { enabled: true } },
    }),
  ])(
    'validates the entire schema strictly before consumers can start',
    (change) => {
      write(change(valid()));
      expect(() => loadConfig(file())).toThrow(/^CONFIG_/);
    },
  );
  it('does not require disabled LDAP credentials or referenced CA infrastructure', () => {
    const value = {
      ...valid(),
      auth: {
        ...valid().auth,
        ldap: { enabled: false, tls: { caFile: 'not-installed.pem' } },
      },
    };
    write(value);
    expect(loadConfig(file()).auth.ldap.tls.ca).toBeUndefined();
    value.auth.ldap.tls.caFile = '../escape.pem';
    write(value);
    expect(() => loadConfig(file())).toThrow(
      'CONFIG_INVALID auth.ldap.tls.caFile',
    );
  });
  it('preflights custom CA bytes once and rejects missing, non-PEM and symlink sources', () => {
    const value = {
      ...valid(),
      auth: {
        ...valid().auth,
        ldap: {
          enabled: true,
          url: 'ldaps://directory.example.invalid',
          bindDn: 'service',
          bindPassword: 'synthetic',
          searchBase: 'dc=example',
          searchFilter: '(uid={{username}})',
          tls: { caFile: 'directory.pem', rejectUnauthorized: true },
        },
      },
    };
    write(value);
    mkdirSync(join(directory, 'certs'));
    expect(() => loadConfig(file())).toThrow(
      'CONFIG_FILE_INVALID auth.ldap.tls.caFile',
    );
    const cert = join(directory, 'certs', 'directory.pem');
    writeFileSync(cert, rootCertificates[0]);
    const config = loadConfig(file());
    writeFileSync(cert, 'synthetic-invalid');
    expect(config.auth.ldap.tls.ca).toEqual([rootCertificates[0]]);
    expect(Object.isFrozen(config.auth.ldap.tls.ca)).toBe(true);
    expect(() => loadConfig(file())).toThrow(
      'CONFIG_FILE_INVALID auth.ldap.tls.caFile',
    );
    rmSync(cert);
    symlinkSync(file(), cert);
    expect(() => loadConfig(file())).toThrow(
      'CONFIG_FILE_INVALID auth.ldap.tls.caFile',
    );
    value.auth.ldap.tls.rejectUnauthorized = false;
    write(value);
    expect(() => loadConfig(file())).toThrow(
      'CONFIG_CONFLICT auth.ldap.tls.caFile',
    );
  });
  it('uses only bundled roots when no custom file is selected', () => {
    const value = {
      ...valid(),
      database: { ...valid().database, ssl: { enabled: true } },
    };
    const config = validateConfig(value);
    expect(config.database.ssl.ca).toEqual(rootCertificates);
    const ssl = databaseConfig(config.database, {}).ssl as {
      ca: string[];
      rejectUnauthorized: boolean;
    };
    expect(ssl.rejectUnauthorized).toBe(true);
    expect(ssl.ca).toEqual(rootCertificates);
  });
  it('verifies the configured DNS or IP target even if the driver supplies localhost', () => {
    const certificate = stub<PeerCertificate>({
      subject: { CN: 'localhost' },
      subjectaltname: 'DNS:localhost, DNS:db, IP Address:127.0.0.1',
    });
    const verify = (host: string) => {
      const config = validateConfig({
        ...valid(),
        database: { ...valid().database, host, ssl: { enabled: true } },
      });
      const options = databaseConfig(config.database, {})
        .ssl as ConnectionOptions;
      return options.checkServerIdentity!('localhost', certificate);
    };
    expect(verify('db')).toBeUndefined();
    expect(verify('127.0.0.1')).toBeUndefined();
    expect(verify('192.0.2.20')).toMatchObject({
      code: 'ERR_TLS_CERT_ALTNAME_INVALID',
    });
    expect(verify('foreign.example.invalid')).toMatchObject({
      code: 'ERR_TLS_CERT_ALTNAME_INVALID',
    });
  });
  it('pins pg fields and bypasses pgpass even for an explicit empty password', async () => {
    const before = { ...process.env };
    Object.assign(process.env, {
      PGHOST: 'foreign.invalid',
      PGUSER: 'foreign',
      PGDATABASE: 'foreign',
      PGPASSWORD: 'foreign',
      PGSSLMODE: 'require',
      PGBINARY: 'true',
      PGREPLICATION: 'database',
      PGCONNECT_TIMEOUT: '99',
    });
    try {
      const options = databaseConfig(testConfig().database, {
        connectionTimeoutMillis: 2000,
      });
      const client = new BoundedClient(options) as BoundedClient & {
        password: unknown;
        binary: boolean;
        connectionParameters: {
          host: string;
          user: string;
          database: string;
          ssl: unknown;
          replication: unknown;
          connect_timeout: number;
        };
        _checkPgPass: (done: () => void) => void;
      };
      expect(client.connectionParameters).toMatchObject({
        host: 'db',
        user: 'postgres',
        database: 'isolated_test',
        ssl: false,
        replication: false,
        connect_timeout: 2,
      });
      expect(client.binary).toBe(false);
      await new Promise<void>((resolve) => client._checkPgPass(resolve));
      expect(client.password).toBe('');
    } finally {
      for (const key of Object.keys(process.env))
        if (!(key in before)) delete process.env[key];
      Object.assign(process.env, before);
    }
  });
  it('has explicit unambiguous CLI arguments', () => {
    expect(parseConfigArgs([]).configPath).toBe('/config/config.yml');
    expect(
      parseConfigArgs(
        ['baseline-current-through004', '--config', 'fixture.yml'],
        true,
      ),
    ).toEqual({
      configPath: 'fixture.yml',
      rest: ['baseline-current-through004'],
    });
    for (const args of [
      ['--config'],
      ['--config', 'a', '--config', 'b'],
      ['--port', '3001'],
    ])
      expect(() => parseConfigArgs(args)).toThrow('CONFIG_INVALID arguments');
  });
});
describe('R14 explicit IANA presentation calendar', () => {
  it('handles opposite calendar days and DST without changing absolute instants', () => {
    const moment = Date.parse('2026-03-29T00:30:00Z');
    expect(calendarAt('America/Los_Angeles', moment)).toEqual({
      today: '2026-03-28',
      todayUtc: '2026-03-29',
      timeZone: 'America/Los_Angeles',
    });
    expect(formatReportDate('2026-03-29T01:30:00Z', 'Europe/Berlin')).toBe(
      '2026-03-29 03:30 Europe/Berlin',
    );
    expect(formatReportDate('2026-03-29T01:30:00Z')).toBe(
      '2026-03-29 01:30 UTC',
    );
  });
});
