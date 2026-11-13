const { readFile } = require('node:fs/promises');
const { join } = require('node:path');

const tables = [
  'users',
  'boards',
  'board_members',
  'board_columns',
  'column_cards',
  'card_likes',
  'card_comments',
  'board_timer',
];

// Semantic, ordered catalog descriptions intentionally exclude OIDs, owners,
// physical storage and row statistics. This baseline supports only our current
// public schema on PostgreSQL 16, not arbitrary historical installations.
async function readCatalog(client) {
  const queries = {
    objects: `SELECT c.relname AS name, c.relkind AS kind,
      c.relrowsecurity AS row_security,c.relforcerowsecurity AS force_row_security FROM pg_class c
      JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'
      AND c.relkind IN ('r','p','v','m','S','f') AND c.relname<>'schema_migrations'
      AND NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.classid='pg_class'::regclass AND d.objid=c.oid AND d.deptype='e') ORDER BY name`,
    columns: `SELECT c.relname AS table_name,a.attname AS name,
      format_type(a.atttypid,a.atttypmod) AS type,a.attnotnull AS not_null,
      pg_get_expr(d.adbin,d.adrelid) AS default_expression,
      a.attidentity AS identity,a.attgenerated AS generated
      FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid
      JOIN pg_namespace n ON n.oid=c.relnamespace
      LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum
      WHERE n.nspname='public' AND c.relname=ANY($1::text[])
      AND a.attnum>0 AND NOT a.attisdropped ORDER BY c.relname COLLATE "C",a.attname COLLATE "C"`,
    enums: `SELECT t.typname AS name,array_agg(e.enumlabel ORDER BY e.enumsortorder) AS labels
      FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
      JOIN pg_enum e ON e.enumtypid=t.oid WHERE n.nspname='public'
      GROUP BY t.typname ORDER BY name`,
    constraints: `SELECT c.relname AS table_name,k.conname AS name,k.contype AS type,
      pg_get_constraintdef(k.oid,true) AS definition,k.convalidated AS validated
      FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid
      JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relname=ANY($1::text[]) ORDER BY table_name,name`,
    indexes: `SELECT c.relname AS table_name,i.relname AS name,
      pg_get_indexdef(i.oid) AS definition,x.indisvalid AS valid,x.indisready AS ready
      FROM pg_index x JOIN pg_class c ON c.oid=x.indrelid
      JOIN pg_class i ON i.oid=x.indexrelid JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relname=ANY($1::text[]) ORDER BY table_name,name`,
    triggers: `SELECT c.relname AS table_name,t.tgname AS name,t.tgenabled AS enabled,
      pg_get_triggerdef(t.oid,true) AS definition FROM pg_trigger t
      JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND NOT t.tgisinternal ORDER BY table_name,name`,
    functions: `SELECT p.proname AS name,pg_get_function_identity_arguments(p.oid) AS arguments,
      pg_get_functiondef(p.oid) AS definition FROM pg_proc p
      JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND p.prokind IN ('f','p')
      AND NOT EXISTS(SELECT 1 FROM pg_depend d WHERE d.classid='pg_proc'::regclass AND d.objid=p.oid AND d.deptype='e')
      ORDER BY name,arguments`,
    extensions: `SELECT e.extname AS name,n.nspname AS schema,e.extversion AS version
      FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace
      WHERE e.extname='uuid-ossp' ORDER BY name`,
  };
  const result = {};
  for (const [name, text] of Object.entries(queries)) {
    result[name] = (
      await client.query(
        text,
        ['columns', 'constraints', 'indexes'].includes(name)
          ? [tables]
          : undefined,
      )
    ).rows;
  }
  return result;
}

async function violationCounts(client) {
  const { rows } = await client.query(`SELECT json_build_object(
    'card_authors',(SELECT count(*) FROM column_cards c LEFT JOIN users u ON u.id=c.author_id WHERE u.id IS NULL),
    'like_authors',(SELECT count(*) FROM card_likes l LEFT JOIN users u ON u.id=l.author_id WHERE u.id IS NULL),
    'comment_authors',(SELECT count(*) FROM card_comments c LEFT JOIN users u ON u.id=c.author_id WHERE u.id IS NULL),
    'missing_parents',(SELECT count(*) FROM column_cards c LEFT JOIN column_cards p ON p.id=c.parent_id WHERE c.parent_id IS NOT NULL AND p.id IS NULL),
    'self_parents',(SELECT count(*) FROM column_cards WHERE parent_id=id),
    'cross_column_parents',(SELECT count(*) FROM column_cards c JOIN column_cards p ON p.id=c.parent_id WHERE c.column_id<>p.column_id),
    'nested_parents',(SELECT count(*) FROM column_cards c JOIN column_cards p ON p.id=c.parent_id WHERE p.parent_id IS NOT NULL),
    'nonpositive_timers',(SELECT count(*) FROM board_timer WHERE duration_minutes<=0),
    'legacy_timer_state',(SELECT count(*) FROM board_timer t JOIN boards b ON b.id=t.board_id WHERE b.phase IN ('created','closed') AND (t.is_running OR t.started_at IS NOT NULL))
    ) AS counts`);
  return rows[0].counts;
}

async function verifyBaseline(client, files, readOnly = false) {
  const expected = JSON.parse(
    await readFile(join(__dirname, 'migration-baseline.json'), 'utf8'),
  );
  if (expected.through !== 4 || files.length < 4 || expected.files.length !== 4)
    throw new Error('BASELINE_MANIFEST_INVALID');
  for (let i = 0; i < 4; i++) {
    if (
      files[i].name !== expected.files[i].name ||
      files[i].checksum !== expected.files[i].checksum
    )
      throw new Error('BASELINE_SOURCE_MISMATCH');
  }
  const version = Number(
    (await client.query('SHOW server_version_num')).rows[0].server_version_num,
  );
  if (Math.floor(version / 10000) !== expected.serverMajor)
    throw new Error('BASELINE_SERVER_VERSION_UNSUPPORTED');
  await client.query(
    `LOCK TABLE ${tables.map((t) => `public.${t}`).join(',')} IN ${readOnly ? 'ACCESS SHARE' : 'SHARE ROW EXCLUSIVE'} MODE`,
  );
  const catalog = await readCatalog(client);
  if (JSON.stringify(catalog) !== JSON.stringify(expected.catalog))
    throw new Error('BASELINE_SCHEMA_MISMATCH');
  const counts = await violationCounts(client);
  if (Object.values(counts).some((n) => Number(n) !== 0))
    throw new Error('BASELINE_DATA_INVALID');
}

module.exports = { readCatalog, violationCounts, verifyBaseline };
