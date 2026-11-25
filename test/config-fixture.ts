import {
  validateConfig,
  type AppConfig,
  type DatabaseConfig,
} from '../scripts/app-config.cjs';
import { commandFingerprint } from '../src/boards/board-command.types';

export const FIXTURE_SECRET = 'isolated-test-only';
export function databaseFromUrl(value: string): DatabaseConfig {
  const url = new URL(value);
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    url.search ||
    url.hash
  )
    throw new Error('Fixture URL must be an explicit PostgreSQL target');
  return {
    host: url.hostname,
    port: Number(url.port || 5432),
    name: decodeURIComponent(url.pathname.slice(1)),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    ssl: { enabled: false, rejectUnauthorized: true },
  };
}
export function testConfig(
  overrides: {
    app?: Partial<AppConfig['app']>;
    boards?: Partial<AppConfig['boards']>;
    jwtSecret?: string;
    database?: DatabaseConfig;
  } = {},
): AppConfig {
  return validateConfig({
    version: 1,
    app: {
      publicOrigins: ['http://localhost:3000'],
      allowInsecureLocalhost: true,
      ...overrides.app,
    },
    database: overrides.database || {
      host: 'db',
      name: 'isolated_test',
      user: 'postgres',
      password: '',
    },
    auth: { jwtSecret: overrides.jwtSecret ?? FIXTURE_SECRET },
    boards: overrides.boards,
  });
}
export const fixtureFingerprint = (operation: string, business: unknown) =>
  commandFingerprint(operation, business, FIXTURE_SECRET);
