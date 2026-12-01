import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Schema-isolated integration fixtures share only the extension and enum types.
// Production always executes the original, public-qualified initial migration.
export function initialSchemaSql(sharedTypes = true): string {
  let sql = readFileSync(
    join(__dirname, '../migrations/001_initial.sql'),
    'utf8',
  )
    .replace(/^CREATE EXTENSION[^;]*;\n/gm, '')
    .replace(/^COMMENT ON EXTENSION[^;]*;\n/gm, '');
  if (sharedTypes)
    sql = sql.replace(
      /CREATE TYPE public\.board_(phase|role) AS ENUM \([\s\S]*?\);/g,
      '',
    );
  return sql.replace(/\bpublic\./g, '');
}
