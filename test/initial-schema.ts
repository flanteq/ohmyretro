import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Schema-isolated integration fixtures share only the extension and enum types.
// Production executes the original, public-qualified files through the migrator.
export function initialSchemaSql(sharedTypes = true): string {
  const directory = join(__dirname, '../migrations');
  let initial = readFileSync(join(directory, '001_initial.sql'), 'utf8')
    .replace(/^CREATE EXTENSION[^;]*;\n/gm, '')
    .replace(/^COMMENT ON EXTENSION[^;]*;\n/gm, '');
  if (sharedTypes)
    initial = initial.replace(
      /CREATE TYPE public\.board_(phase|role) AS ENUM \([\s\S]*?\);/g,
      '',
    );

  const laterMigrations = readdirSync(directory)
    .filter(
      (name) =>
        name !== '001_initial.sql' && /^\d{3,}_[a-z0-9_]+\.sql$/.test(name),
    )
    .sort((a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10))
    .map((name) => readFileSync(join(directory, name), 'utf8'));
  // The pool puts the fixture schema first and public second for uuid-ossp.
  return [initial, ...laterMigrations].join('\n\n').replace(/\bpublic\./g, '');
}
