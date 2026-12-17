'use strict';

// Run on a Docker host with the candidate and pgvector images already loaded.
// node scripts/ci/test-backup.cjs CANDIDATE_IMAGE [POSTGRES_IMAGE]
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { createHash, randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const root = path.resolve(__dirname, '../..');
const archiveName = 'acceptance.tar.gz';
const secret = 'backup-acceptance-synthetic-';
const hash = (data) => createHash('sha256').update(data).digest('hex');
const id = (number) =>
  `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOIWvkMAANKAeooFKISAAAAAElFTkSuQmCC',
  'base64',
);
const encryption = {
  activeKeyId: 'acceptance',
  keys: { acceptance: Buffer.alloc(32, 59).toString('base64') },
  identityKey: Buffer.alloc(32, 61).toString('base64'),
};

function config(side, overrides = {}) {
  const origin = `https://backup-${side}.example.invalid`;
  const oauth = (provider) => ({
    enabled: true,
    clientId: `backup-acceptance-${provider}`,
    clientSecret: secret + provider,
    callbackUrl: `${origin}/api/auth/${provider}/callback`,
  });
  return {
    version: 1,
    app: { publicOrigins: [origin] },
    database: {
      host: `db-${side}`,
      name: `retro_backup_${side}`,
      user: 'postgres',
      password: secret + side,
      ...overrides.database,
    },
    auth: {
      jwtSecret: secret + 'jwt',
      google: oauth('google'),
      github: oauth('github'),
      ldap: {
        enabled: true,
        url: 'ldap://backup-ldap.example.invalid',
        bindDn: 'cn=backup-acceptance,dc=example,dc=invalid',
        bindPassword: secret + 'ldap',
        searchBase: 'ou=people,dc=example,dc=invalid',
        searchFilter: '(uid={{username}})',
      },
      ...overrides.auth,
    },
    ai: { summary: { encryption }, ...overrides.ai },
  };
}

function run(bin, args, input) {
  const result = spawnSync(bin, args, {
    input,
    encoding: 'utf8',
    timeout: 125_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  return result;
}

function requireStatus(result, status, title) {
  if (result.status !== status)
    throw new Error(
      `${title} exited ${result.status} (expected ${status})\n${result.stderr}\n${result.stdout}`,
    );
  return result.stdout.trim();
}

function docker(args, input) {
  return run(
    'docker',
    ['--host', 'unix:///var/run/docker.sock', ...args],
    input,
  );
}

function dockerOk(args, input) {
  return requireStatus(docker(args, input), 0, `docker ${args[0]}`);
}

function dockerAsync(args, input) {
  const child = spawn('docker', [
    '--host',
    'unix:///var/run/docker.sock',
    ...args,
  ]);
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (data) => {
      stdout += data.toString('utf8');
    });
    child.stderr.on('data', (data) => {
      stderr += data.toString('utf8');
    });
    child.on('error', (error) =>
      resolve({ status: null, stdout, stderr: error.message }),
    );
    child.on('close', (status) => resolve({ status, stdout, stderr }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

function bind(source, target, readOnly = false) {
  return [
    '--mount',
    `type=bind,source=${source},target=${target}${readOnly ? ',readonly' : ''}`,
  ];
}

async function eventually(check, title, milliseconds = 45_000) {
  const until = Date.now() + milliseconds;
  let latest;
  do {
    latest = check();
    if (latest.status === 0) return latest.stdout.trim();
    await delay(350);
  } while (Date.now() < until);
  requireStatus(latest, 0, title);
}

function fixtureSql(envelope) {
  return `
BEGIN;
INSERT INTO users (id,name,type,external_id,avatar_version) VALUES
  ('${id(1)}','Synthetic owner','google','external-google','${hash(png)}'),
  ('${id(2)}','Synthetic member','github','external-github',NULL),
  ('${id(3)}','Synthetic directory user','ldap','external-ldap',NULL),
  ('${id(4)}','Synthetic guest','guest',NULL,NULL);
INSERT INTO user_preferences (user_id,palette,display_time_zone,revision,visual_style)
  VALUES ('${id(1)}','sage','Europe/Moscow',8,'classic');
INSERT INTO user_ai_named_profiles
  (id,user_id,name,type,is_default,provider_override,transport_mode,credential_generation,secret_envelope)
  VALUES ('${id(5)}','${id(1)}','Synthetic provider','generative',true,
    '{"provider":"openai-compatible","baseUrl":"https://backup-model.example.invalid/v1","model":"acceptance","authMode":"bearer"}',
    'direct',1,'${JSON.stringify(envelope)}');
INSERT INTO retro_series (id,name) VALUES ('${id(10)}','Synthetic series');
INSERT INTO retro_series_nodes (id,series_id) VALUES ('${id(11)}','${id(10)}');
INSERT INTO retro_series_nodes (id,series_id,previous_node_id)
  VALUES ('${id(12)}','${id(10)}','${id(11)}');
INSERT INTO boards (id,name,series_id,phase,anonymous,commit_revision) VALUES
  ('${id(11)}','Synthetic first meeting','${id(10)}','closed',true,6),
  ('${id(12)}','Synthetic second meeting','${id(10)}','brainstorm',false,8);
INSERT INTO board_members (board_id,user_id,role,qualified_at,basis) VALUES
  ('${id(11)}','${id(1)}','owner',now(),'owner'),
  ('${id(11)}','${id(2)}','moderator',now(),'moderator'),
  ('${id(12)}','${id(1)}','owner',now(),'owner'),
  ('${id(12)}','${id(3)}','participant',now(),'join');
INSERT INTO board_columns (id,board_id,name) VALUES ('${id(13)}','${id(11)}','Synthetic column');
INSERT INTO column_cards (id,column_id,author_id,text)
  VALUES ('${id(14)}','${id(13)}','${id(1)}','Synthetic card');
INSERT INTO column_cards (id,column_id,author_id,parent_id,text)
  VALUES ('${id(15)}','${id(13)}','${id(4)}','${id(14)}','Synthetic grouped card');
INSERT INTO card_comments (card_id,text,author_id)
  VALUES ('${id(14)}','Synthetic comment','${id(3)}');
INSERT INTO card_likes (card_id,author_id) VALUES ('${id(14)}','${id(2)}');
INSERT INTO action_items (source_board_id,source_card_id,title,assignee_id,status)
  VALUES ('${id(11)}','${id(14)}','Synthetic action','${id(2)}','in_progress');
INSERT INTO retro_analytics.topics (series_id,id,title)
  VALUES ('${id(10)}','${id(16)}','Synthetic reviewed topic');
INSERT INTO retro_analytics.topic_members (series_id,topic_id,board_id,card_id,version_digest)
  VALUES ('${id(10)}','${id(16)}','${id(11)}','${id(14)}',repeat('a',64));
INSERT INTO retro_analytics.topic_card_exclusions (series_id,topic_id,card_id)
  VALUES ('${id(10)}','${id(16)}','${id(15)}');
INSERT INTO retro_analytics.card_embeddings
  (series_id,board_id,card_id,lifecycle_generation,space_key,reuse_scope_key,input_digest,embedding)
  VALUES ('${id(10)}','${id(11)}','${id(14)}',0,repeat('a',64),repeat('b',64),repeat('c',64),'[0.6,0.8]');
INSERT INTO auth_sessions (id,user_id,issued_at,expires_at)
  VALUES ('acceptance-session','${id(4)}',now(),now()+interval '1 hour');
INSERT INTO oauth_login_attempts (state_hash,browser_hash,provider,redirect_path,expires_at)
  VALUES ('acceptance-state','acceptance-browser','google','/',now()+interval '15 minutes');
INSERT INTO board_timer(board_id,duration_minutes,started_at,is_running)
  VALUES ('${id(12)}',1000,now(),true);
WITH instant AS (SELECT clock_timestamp() AS ts)
INSERT INTO ai_summary_jobs (id,board_id,owner_id,command_id,enqueue_revision,route_source,quota_policy,
  route_fingerprint,profile_revision,route_snapshot,input_snapshot,input_digest,prompt_version,created_at,deadline_at)
  SELECT '${id(18)}','${id(11)}','${id(1)}','acceptance-summary',1,'user_override','personal_exempt',
    repeat('d',64),1,'{}','synthetic snapshot',repeat('e',64),'acceptance',ts,ts+interval '24 hours' FROM instant;
INSERT INTO retro_analytics.jobs (id,series_id,anchor_id,owner_id,command_id,command_digest,snapshot_digest,
  manifest,routes,state,deadline_at,lease_owner,lease_until,embedding_sends,first_send_at)
  VALUES ('${id(19)}','${id(10)}','${id(12)}','${id(1)}','acceptance-analytics',repeat('c',64),repeat('b',64),
    '[]','{}','running',now()+interval '1 hour','${id(20)}',now()+interval '20 minutes',1,now());
INSERT INTO retro_analytics.embedding_quota (proof_job_id,job_id,owner_id,local_date,day_end,state)
  VALUES ('${id(19)}','${id(19)}','${id(1)}',CURRENT_DATE,now()+interval '1 day','consumed');
COMMIT;`;
}

function protectedSnapshot(sql) {
  // Hash all rows with full microsecond precision, excluding tables with AI work to stop.
  return sql(`
SET TIME ZONE 'UTC';
SELECT format($fmt$SELECT %L || ':' || count(*) || ':' ||
  encode(sha256(convert_to(coalesce(string_agg(to_jsonb(t)::text,E'\\n' ORDER BY to_jsonb(t)::text),''),'UTF8')),'hex')
  FROM %I.%I t$fmt$, schemaname || '.' || tablename, schemaname, tablename)
FROM pg_tables
WHERE schemaname IN ('public','retro_analytics')
  AND (schemaname,tablename) NOT IN (('public','ai_summary_jobs'),('public','ai_summary_daily_quota'),('public','ai_profile_usage'),
    ('retro_analytics','jobs'),('retro_analytics','embedding_quota'))
ORDER BY 1
\\gexec`);
}

const cryptoProbe = `const { AiCrypto } = require('/app/dist/ai-summary/crypto.js');
const { profileAad } = require('/app/dist/ai-summary/route.js');
const { loadConfig } = require('/app/scripts/app-config.cjs');
const crypto = new AiCrypto(loadConfig().ai.summary);
const aad = profileAad(${JSON.stringify(id(1))}, '1', ${JSON.stringify(id(5))});`;

function copyAndPatchArchive(base, area, name, mutate) {
  const output = path.join(path.dirname(base), name);
  const directory = fs.mkdtempSync(path.join(area, 'inspect-'));
  try {
    const entries = requireStatus(
      run('tar', ['-tzf', base]),
      0,
      'test archive listing',
    ).split('\n');
    requireStatus(
      run('tar', ['-xzf', base, '-C', directory]),
      0,
      'test archive extraction',
    );
    mutate(directory);
    requireStatus(
      run('tar', [
        '--format=ustar',
        '--blocking-factor=1',
        '-czf',
        output,
        '-C',
        directory,
        ...entries.filter((entry) =>
          fs.existsSync(path.join(directory, entry)),
        ),
      ]),
      0,
      'test archive repack',
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
  return name;
}

async function main() {
  const [candidate, pg = 'pgvector/pgvector:0.8.7-pg16-trixie', ...extra] =
    process.argv.slice(2);
  if (
    !candidate ||
    extra.length ||
    [candidate, pg].some((name) => name.startsWith('-'))
  )
    throw new Error(
      'Usage: node scripts/ci/test-backup.cjs CANDIDATE_IMAGE [POSTGRES_IMAGE]',
    );
  const candidateId = dockerOk([
    'image',
    'inspect',
    '--format',
    '{{.Id}}',
    candidate,
  ]);
  const pgId = dockerOk(['image', 'inspect', '--format', '{{.Id}}', pg]);
  assert.match(candidateId, /^sha256:[0-9a-f]{64}$/);
  assert.match(pgId, /^sha256:[0-9a-f]{64}$/);
  const parent = path.join(root, '.work/runs/r01-09');
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const dir = path.join(fs.mkdtempSync(path.join(parent, 'backup-')), 'qa');
  const dirs = Object.fromEntries(
    ['data', 'tmp', 'evidence'].map((name) => [name, path.join(dir, name)]),
  );
  for (const directory of Object.values(dirs))
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const backupDir = path.join(dirs.data, 'backup');
  fs.mkdirSync(backupDir, { mode: 0o700 });
  const prefix = 'ohmyretro-r0109-qa-' + randomBytes(6).toString('hex');
  const network = `${prefix}-net`;
  const clusters = {};
  const systemIds = {};
  const containers = new Set();
  const evidence = { candidateId, pgId, network, systemIds, cases: {} };
  let networkId;
  let completed = false;

  function report(title, details = {}) {
    evidence.cases[title] = details;
    console.log(`PASS ${title}`);
  }

  function create(name, args) {
    const container = dockerOk([
      'run',
      '-d',
      '--name',
      name,
      '--label',
      `ohmyretro.qa.backup=${prefix}`,
      '--network',
      network,
      '--pull',
      'never',
      ...args,
    ]);
    assert.match(container, /^[0-9a-f]{64}$/);
    containers.add(container);
    return container;
  }

  function remove(container) {
    const owner = dockerOk([
      'inspect',
      '--format',
      '{{index .Config.Labels "ohmyretro.qa.backup"}}',
      container,
    ]);
    assert.equal(owner, prefix);
    dockerOk(['rm', '-fv', container]);
    containers.delete(container);
  }

  function sql(side, text) {
    return dockerOk(
      [
        'exec',
        '-i',
        clusters[side].container,
        'psql',
        '-XAtq',
        '-v',
        'ON_ERROR_STOP=1',
        '-h',
        '/var/run/postgresql',
        '-U',
        'postgres',
        '-d',
        `retro_backup_${side}`,
      ],
      text,
    );
  }

  function runtimeArgs(side, withBackup = true) {
    const cluster = clusters[side];
    return [
      ...bind(cluster.config, '/config', true),
      ...bind(cluster.avatars, '/app/static/avatars'),
      ...(withBackup
        ? bind(backupDir, '/backup', withBackup === 'readonly')
        : []),
    ];
  }

  function cli(
    side,
    title,
    command,
    status = 0,
    { app, withBackup = true, dockerFlags = [] } = {},
  ) {
    const started = Date.now();
    const args = app
      ? ['exec', app, ...command]
      : [
          'run',
          '--rm',
          '--network',
          network,
          '--pull',
          'never',
          ...dockerFlags,
          ...runtimeArgs(side, withBackup),
          candidateId,
          ...command,
        ];
    const result = docker(args);
    fs.writeFileSync(
      path.join(dirs.evidence, `${title}.log`),
      result.stdout + result.stderr,
      { mode: 0o600 },
    );
    const stdout = requireStatus(result, status, title);
    assert.ok(
      !result.stdout.includes(secret) && !result.stderr.includes(secret),
      `${title} disclosed a synthetic secret`,
    );
    report(title, { exit: status, milliseconds: Date.now() - started });
    return { stdout, stderr: result.stderr };
  }

  function configFile(side, name, options) {
    fs.writeFileSync(
      path.join(clusters[side].config, name),
      JSON.stringify(config(side, options)),
      { mode: 0o600 },
    );
  }

  function assertCleanTarget() {
    assert.equal(
      sql(
        'target',
        "SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema');",
      ),
      '0',
    );
    assert.deepEqual(fs.readdirSync(clusters.target.avatars), []);
  }

  function node(side, code, input) {
    return dockerOk(
      [
        'run',
        '--rm',
        '-i',
        '--network',
        network,
        '--pull',
        'never',
        ...runtimeArgs(side),
        '--entrypoint',
        'node',
        candidateId,
        '-e',
        code,
      ],
      input,
    );
  }

  function startApp(side, settings = []) {
    return create(`${prefix}-${side}-app`, [
      ...runtimeArgs(side),
      candidateId,
      ...settings,
    ]);
  }

  async function waitForRuntimeLease(side) {
    await eventually(() => {
      const count = sql(
        side,
        `SELECT count(*) FROM pg_locks locks JOIN pg_stat_activity activity ON locks.pid=activity.pid
        WHERE activity.datname=current_database() AND activity.application_name='ohmyretro-runtime-lease'
          AND locks.locktype='advisory' AND locks.mode='ShareLock' AND locks.granted;`,
      );
      return { status: count === '2' ? 0 : 1, stdout: count, stderr: '' };
    }, `${side} runtime lease`);
  }

  async function withUserWriter(runTest) {
    const side = 'source';
    const cluster = clusters[side];
    const holder = spawn('docker', [
      '--host',
      'unix:///var/run/docker.sock',
      'exec',
      '-i',
      cluster.container,
      'psql',
      '-XAtq',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      'postgres',
      '-d',
      `retro_backup_${side}`,
    ]);
    let output = '';
    for (const stream of [holder.stdout, holder.stderr])
      stream.on('data', (chunk) => {
        output += chunk.toString('utf8');
      });
    const finished = new Promise((resolve) => {
      holder.on('error', () => resolve(null));
      holder.on('close', resolve);
    });
    const release = async () => {
      if (!holder.stdin.writableEnded) holder.stdin.end('ROLLBACK;\n');
      assert.equal(await finished, 0);
    };
    try {
      holder.stdin.write(
        "SET lock_timeout='3s';\nBEGIN;\nLOCK TABLE public.users IN ROW EXCLUSIVE MODE;\n\\echo fixture-writer-holds-users\n",
      );
      await eventually(
        () => ({
          status: output.includes('fixture-writer-holds-users') ? 0 : 1,
          stdout: '',
          stderr: output,
        }),
        'fixture writer table lock',
      );
      await runTest(release);
    } finally {
      await release();
    }
  }

  async function waitForUsersLock(mode, name) {
    await eventually(
      () => {
        const count = sql(
          'source',
          `SELECT count(*) FROM pg_locks l JOIN pg_stat_activity a ON l.pid=a.pid
        WHERE l.relation='users'::regclass AND l.mode='${mode}' AND NOT l.granted AND a.application_name='${name}';`,
        );
        return { status: count === '1' ? 0 : 1, stdout: count, stderr: '' };
      },
      `${name} waits for ${mode} on users`,
      5_000,
    );
  }

  async function interruptWaitingBackup() {
    const side = 'source';
    await withUserWriter(async (release) => {
      const archive = 'interrupted.tar.gz';
      const pending = create(`${prefix}-interrupted-backup`, [
        ...runtimeArgs(side),
        candidateId,
        'backup',
        archive,
      ]);
      await waitForUsersLock('ExclusiveLock', 'ohmyretro-backup-cli');
      dockerOk(['kill', '--signal', 'TERM', pending]);
      await release();
      assert.equal(dockerOk(['wait', pending]), '143');
      const log = docker(['logs', pending]);
      assert.match(log.stdout + log.stderr, /OPERATION_INTERRUPTED/);
      fs.writeFileSync(
        path.join(dirs.evidence, 'interrupted-backup.log'),
        log.stdout + log.stderr,
        { mode: 0o600 },
      );
      remove(pending);
      assert.ok(!fs.existsSync(path.join(backupDir, archive)));
      assert.ok(
        !fs
          .readdirSync(backupDir)
          .some((file) => file.startsWith('.ohmyretro-work-')),
      );
      cli(side, 'backup-retry-after-sigterm', ['backup', archive]);
      assert.ok(fs.existsSync(path.join(backupDir, archive)));
      report('backup-interrupted-during-real-postgres-avatar-lock-wait');
    });
  }

  async function backupWhileAvatarChanges(app, session) {
    const started = Date.now();
    let pending;
    await withUserWriter(async (release) => {
      // Queue backup first and then an authenticated avatar write, both on their normal entry points.
      pending = create(`${prefix}-avatar-race-backup`, [
        ...runtimeArgs('source'),
        candidateId,
        'backup',
        archiveName,
      ]);
      await waitForUsersLock('ExclusiveLock', 'ohmyretro-backup-cli');
      const deletion = dockerAsync(
        [
          'exec',
          '-i',
          app,
          'node',
          '-e',
          `
        const {token,sessionId} = JSON.parse(require('node:fs').readFileSync(0,'utf8'));
        fetch('http://127.0.0.1:3000/api/users/avatar', {method:'DELETE',
          headers:{Origin:'https://backup-source.example.invalid', Cookie:'token='+token, 'X-Session-Id':sessionId},signal:AbortSignal.timeout(10000)})
          .then(async r=>{ const x=await r.json(); if (!r.ok || x.avatarUrl!==null) throw new Error('Avatar DELETE HTTP '+r.status); })
          .catch(e=>{ console.error(e.message); process.exitCode=1; });`,
        ],
        session,
      );
      await Promise.race([
        waitForUsersLock('RowShareLock', 'ohmyretro'),
        deletion.then((result) => {
          requireStatus(result, 0, 'concurrent authenticated avatar DELETE');
          throw new Error(
            'Avatar DELETE completed before entering the lock queue',
          );
        }),
      ]);
      await release();
      requireStatus(
        await deletion,
        0,
        'concurrent authenticated avatar DELETE',
      );
    });
    assert.equal(dockerOk(['wait', pending]), '0');
    const result = docker(['logs', pending]);
    const stdout = result.stdout.trim();
    const stderr = result.stderr;
    fs.writeFileSync(
      path.join(dirs.evidence, 'online-backup.log'),
      result.stdout + stderr,
      { mode: 0o600 },
    );
    remove(pending);
    assert.equal(
      sql(
        'source',
        `SELECT avatar_version IS NULL FROM users WHERE id='${id(1)}';`,
      ),
      't',
    );
    assert.ok(
      !fs.existsSync(
        path.join(clusters.source.avatars, id(1), `${hash(png)}.png`),
      ),
    );
    report('online-backup', {
      exit: 0,
      milliseconds: Date.now() - started,
      concurrentAvatarMutation: true,
    });
    return { stdout, stderr };
  }

  function httpProbe(app, endpoint, format = 'ok') {
    return docker([
      'exec',
      app,
      'node',
      '-e',
      `fetch('http://127.0.0.1:3000'+process.argv[1]).then(async r=>{
      if (!r.ok) throw new Error('HTTP '+r.status);
      if (process.argv[2]==='hash') console.log(require('node:crypto').createHash('sha256').update(Buffer.from(await r.arrayBuffer())).digest('hex'));
    }).catch(e=>{ console.error(e.message); process.exitCode=1; });`,
      endpoint,
      format,
    ]);
  }

  function oauthRedirect(app) {
    return dockerOk([
      'exec',
      app,
      'node',
      '-e',
      `
      fetch('http://127.0.0.1:3000/api/auth/google',{redirect:'manual'}).then((response) => {
        if (response.status !== 302) throw new Error('Expected HTTP 302');
        const location = response.headers.get('location');
        if (location.startsWith('http')) {
          const target = new URL(location);
          console.log(target.hostname + ' ' + target.searchParams.get('redirect_uri'));
        } else console.log(location);
      }).catch(e => { console.error(e.message); process.exitCode = 1; });`,
    ]);
  }

  async function decisionDuringRestore(
    side = 'target',
    approvedDatabase,
    interrupt = false,
  ) {
    const started = Date.now();
    const name = `${prefix}-restore-pty`;
    const settings = {
      database: approvedDatabase,
      auth: {
        ldap: {
          ...config(side).auth.ldap,
          url: 'ldap://backup-new-ldap.example.invalid',
        },
      },
    };
    configFile(side, 'alternate-ldap.yml', settings);
    configFile(side, 'worker.yml', {
      ai: { summary: { encryption, enabled: true } },
    });
    const args = [
      'docker',
      '--host',
      'unix:///var/run/docker.sock',
      'run',
      '--rm',
      '-it',
      '--name',
      name,
      '--label',
      `ohmyretro.qa.backup=${prefix}`,
      '--network',
      network,
      '--pull',
      'never',
      ...runtimeArgs(side),
      candidateId,
      'restore',
      archiveName,
      '--config',
      '/config/alternate-ldap.yml',
      '--accept=STOP_PENDING_AI',
    ];
    const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
    const tty = spawn('script', [
      '-qefc',
      args.map(quote).join(' '),
      '/dev/null',
    ]);
    let output = '';
    const observed = (chunk) => {
      output += chunk.toString('utf8');
    };
    tty.stdout.on('data', observed);
    tty.stderr.on('data', observed);
    const done = new Promise((resolve) => {
      tty.on('error', () => resolve(null));
      tty.on('close', resolve);
    });
    try {
      await eventually(
        () => ({
          status: output.includes('Accept LDAP_IDENTITY?') ? 0 : 1,
          stdout: '',
          stderr: output,
        }),
        'interactive LDAP prompt',
      );
      assert.match(output, /backup-new-ldap\.example\.invalid/);
      assert.match(output, /\[WARNING\].*\(LDAP_IDENTITY\)/);
      assert.match(
        output,
        /url: ldap:\/\/[^\n]+ → ldap:\/\/backup-new-ldap\.example\.invalid/,
      );
      if (interrupt) {
        dockerOk(['kill', '--signal', 'TERM', name]);
        assert.equal(await done, 143, output);
        assert.match(output, /OPERATION_INTERRUPTED/);
        assert.doesNotMatch(output, /AVATARS_INSTALLED/);
        assertCleanTarget();
        report('restore-interrupted-by-sigterm-during-ldap-warning', {
          exit: 143,
          milliseconds: Date.now() - started,
        });
        return;
      }
      if (approvedDatabase) {
        tty.stdin.write('yes\n');
        assert.equal(await done, 0, output);
        assert.match(
          output,
          /\[OK\].*\(WARNING_ACCEPTED\)\r?\n  warning: LDAP_IDENTITY/,
        );
        assert.match(output, /PREINSTALLED_EXTENSION_COMMENTS_KEPT/);
        assert.match(output, /RESTORE_DATABASE_COMMITTED/);
        report('interactive-ldap-change-approved-with-regular-database-owner', {
          exit: 0,
          milliseconds: Date.now() - started,
        });
        return;
      }
      const competing = cli(
        side,
        'second-restore-blocked',
        ['restore', archiveName, '--non-interactive'],
        3,
      );
      assert.match(competing.stderr, /RESTORE_LOCK_BUSY/);
      const competingApp = startApp(side);
      assert.equal(dockerOk(['wait', competingApp]), '1');
      const appLog = docker(['logs', competingApp]);
      assert.match(
        appLog.stdout + appLog.stderr,
        /RUNTIME_RESTORE_IN_PROGRESS/,
      );
      remove(competingApp);
      const competingWorker = create(`${prefix}-target-worker`, [
        ...runtimeArgs(side),
        '--entrypoint',
        'node',
        candidateId,
        'dist/ai-summary/worker-main.js',
        '--config',
        '/config/worker.yml',
      ]);
      assert.equal(dockerOk(['wait', competingWorker]), '1');
      const workerLog = docker(['logs', competingWorker]);
      assert.match(
        workerLog.stdout + workerLog.stderr,
        /RUNTIME_RESTORE_IN_PROGRESS/,
      );
      remove(competingWorker);
      tty.stdin.write('\n');
      assert.equal(await done, 4);
      assert.match(output, /CONFIRMATION_REQUIRED/);
      assertCleanTarget();
      report(
        'interactive-ldap-default-declines-and-restore-excludes-app-and-worker-startup',
      );
    } finally {
      if (tty.exitCode === null) {
        tty.stdin.end();
        const managed = docker([
          'inspect',
          '--format',
          '{{index .Config.Labels "ohmyretro.qa.backup"}}',
          name,
        ]);
        if (managed.status === 0 && managed.stdout.trim() === prefix)
          docker(['rm', '-fv', name]);
        tty.kill();
        await done;
      }
      fs.writeFileSync(
        path.join(
          dirs.evidence,
          `interactive-ldap-${side}${interrupt ? '-signal' : ''}.log`,
        ),
        output,
        { mode: 0o600 },
      );
    }
  }

  try {
    networkId = dockerOk([
      'network',
      'create',
      '--internal',
      '--label',
      `ohmyretro.qa.backup=${prefix}`,
      network,
    ]);
    assert.equal(
      dockerOk(['network', 'inspect', '--format', '{{.Internal}}', networkId]),
      'true',
    );
    for (const side of ['source', 'target']) {
      const fixture = path.join(dirs.data, side);
      const pgData = path.join(fixture, 'pgdata');
      const cluster = {
        config: path.join(fixture, 'config'),
        avatars: path.join(fixture, 'avatars'),
      };
      clusters[side] = cluster;
      for (const directory of [pgData, cluster.config, cluster.avatars])
        fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      configFile(side, 'config.yml');
      cluster.container = create(`${prefix}-${side}-pg`, [
        '--network-alias',
        `db-${side}`,
        ...bind(pgData, '/var/lib/postgresql/data'),
        '-e',
        `POSTGRES_DB=retro_backup_${side}`,
        '-e',
        `POSTGRES_PASSWORD=${secret}${side}`,
        pgId,
      ]);
      assert.equal(
        dockerOk([
          'inspect',
          '--format',
          '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Source}}{{end}}{{end}}',
          cluster.container,
        ]),
        pgData,
      );
      await eventually(
        () =>
          docker([
            'exec',
            cluster.container,
            'pg_isready',
            '-h',
            '127.0.0.1',
            '-U',
            'postgres',
            '-d',
            `retro_backup_${side}`,
          ]),
        `PostgreSQL ${side} startup`,
        120_000,
      );
      assert.equal(
        sql(side, 'SELECT current_database();'),
        `retro_backup_${side}`,
      );
      systemIds[side] = sql(
        side,
        'SELECT system_identifier FROM pg_control_system();',
      );
    }
    assert.notEqual(systemIds.source, systemIds.target);
    assert.equal(
      sql(
        'target',
        "SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema');",
      ),
      '0',
    );
    const sourceApp = startApp('source');
    await eventually(
      () => httpProbe(sourceApp, '/api/health/ready'),
      'source API readiness',
    );
    sql('source', 'CREATE EXTENSION vector WITH SCHEMA public;');
    dockerOk(['exec', sourceApp, 'sh', 'scripts/migrate.sh', '--analytics']);
    const envelope = JSON.parse(
      node(
        'source',
        `${cryptoProbe}
      console.log(JSON.stringify(crypto.seal({apiKey: ${JSON.stringify(secret + 'ai-profile')}}, aad)));`,
      ),
    );
    const file = path.join(clusters.source.avatars, id(1), `${hash(png)}.png`);
    fs.mkdirSync(path.dirname(file), { mode: 0o700 });
    fs.writeFileSync(file, png, { mode: 0o600 });
    sql('source', fixtureSql(envelope));
    const actorSession = dockerOk([
      'exec',
      sourceApp,
      'node',
      '-e',
      `
      require('reflect-metadata');
      const { Pool } = require('pg');
      const { SessionService } = require('/app/dist/auth/session.service.js');
      const { SecuritySettings } = require('/app/dist/auth/security.settings.js');
      const { loadConfig } = require('/app/scripts/app-config.cjs');
      const { databaseConfig } = require('/app/scripts/pg-client.cjs');
      const config = loadConfig();
      const pool = new Pool(databaseConfig(config.database));
      const sessions = new SessionService(pool, new SecuritySettings(config));
      sessions.transaction(client => sessions.issue({sub:'${id(1)}',type:'google',name:'Synthetic owner'}, client))
        .then(({token,sessionId}) => console.log(JSON.stringify({token,sessionId})))
        .finally(() => { sessions.onModuleDestroy(); return pool.end(); })
        .catch(error => { console.error(error.message); process.exitCode = 1; });`,
    ]);
    const original = protectedSnapshot((query) => sql('source', query));
    fs.writeFileSync(
      path.join(dirs.evidence, 'source-rows.txt'),
      original + '\n',
      { mode: 0o600 },
    );
    evidence.databaseBytes = Number(
      sql('source', 'SELECT pg_database_size(current_database());'),
    );
    evidence.avatarBytes = png.length;

    const backup = await backupWhileAvatarChanges(sourceApp, actorSession);
    assert.equal(backup.stdout, archiveName);
    const backupLog = backup.stderr
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.ok(
      backupLog.every(
        ({ timestamp, operationId, level }) =>
          Number.isFinite(Date.parse(timestamp)) &&
          operationId === backupLog[0].operationId &&
          level === 'OK',
      ),
    );
    assert.equal(backupLog[0].code, 'OPERATION_STARTED');
    assert.equal(backupLog.at(-1).code, 'OPERATION_SUCCEEDED');
    evidence.avatarWriteRestrictedMilliseconds = backupLog.find(
      ({ code }) => code === 'AVATARS_CAPTURED',
    ).details.lockMilliseconds;
    requireStatus(
      httpProbe(sourceApp, '/api/health/ready'),
      0,
      'source ready after backup',
    );
    const archive = path.join(backupDir, archiveName);
    const originalArchiveDigest = hash(fs.readFileSync(archive));
    evidence.archiveBytes = fs.statSync(archive).size;
    const manifestFile = run('tar', ['-xOzf', archive, 'manifest.json']);
    const manifest = JSON.parse(
      requireStatus(manifestFile, 0, 'archive manifest'),
    );
    const metadataBytes = Buffer.byteLength(manifestFile.stdout);
    const filesBytes = manifest.files.reduce((sum, file) => sum + file.size, 0);
    evidence.stagedBytesComputed = {
      dump: manifest.files.find(({ path }) => path === 'database.dump').size,
      uncompressedMembers: filesBytes + metadataBytes,
      backupWithCompressedArchive:
        filesBytes + metadataBytes + evidence.archiveBytes,
      restoreExtractedMembers: filesBytes,
    };
    const authentication = requireStatus(
      run('tar', ['-xOzf', archive, 'authentication.json']),
      0,
      'authentication metadata',
    );
    assert.ok(!authentication.includes(secret));
    assert.deepEqual(JSON.parse(authentication).accounts, {
      google: 1,
      github: 1,
      ldap: 1,
      guest: 1,
      local: 0,
    });
    assert.equal(fs.statSync(archive).mode & 0o777, 0o600);
    assert.equal(
      fs.statSync(path.join(backupDir, 'operations.jsonl')).mode & 0o777,
      0o600,
    );
    report('private-archive-logs-and-provider-metadata');
    cli('source', 'duplicate-archive', ['backup', archiveName], 3, {
      app: sourceApp,
    });
    assert.equal(hash(fs.readFileSync(archive)), originalArchiveDigest);
    remove(sourceApp);
    const recreatedSource = startApp('source');
    await eventually(
      () => httpProbe(recreatedSource, '/api/health/ready'),
      'recreated source API readiness',
    );
    assert.equal(hash(fs.readFileSync(archive)), originalArchiveDigest);
    cli('target', 'archive-survives-recreation', ['inspect', archiveName]);
    const textLog = cli('target', 'readable-log-with-structured-journal', [
      'inspect',
      archiveName,
      '--non-interactive',
      '--log-format',
      'text',
    ]);
    assert.match(textLog.stderr, /\[OK\].*\(ARCHIVE_VERIFIED\)/);
    assert.doesNotMatch(textLog.stderr, /^\{/m);
    const journal = fs
      .readFileSync(path.join(backupDir, 'operations.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.equal(journal.at(-1).code, 'OPERATION_SUCCEEDED');
    assert.equal(journal.at(-1).command, 'inspect');
    assert.equal(journal.at(-1).backup, archiveName);
    await interruptWaitingBackup();
    const sameConfigAcceptance = [
      '--non-interactive',
      '--accept=LDAP_IDENTITY',
      '--accept=STOP_PENDING_AI',
    ];
    await waitForRuntimeLease('source');
    const activeApp = cli(
      'source',
      'active-app-blocks-restore',
      ['restore', archiveName, ...sameConfigAcceptance],
      3,
    );
    assert.match(activeApp.stderr, /RESTORE_LOCK_BUSY/);
    cli('source', 'missing-backup-mount', ['inspect', archiveName], 3, {
      withBackup: false,
    });
    cli('source', 'readonly-backup-mount', ['backup', 'read-only.tar.gz'], 3, {
      withBackup: 'readonly',
    });
    cli(
      'source',
      'insufficient-backup-space',
      ['backup', 'no-space.tar.gz'],
      3,
      {
        withBackup: false,
        dockerFlags: ['--tmpfs', '/backup:rw,size=8388608'],
      },
    );
    cli(
      'source',
      'invalid-command-argument',
      ['backup', '../outside.tar.gz'],
      2,
      { app: recreatedSource },
    );
    remove(recreatedSource);

    configFile('source', 'worker.yml', {
      ai: { summary: { encryption, enabled: true } },
    });
    const worker = create(`${prefix}-source-worker`, [
      ...runtimeArgs('source'),
      '--entrypoint',
      'node',
      candidateId,
      'dist/ai-summary/worker-main.js',
      '--config',
      '/config/worker.yml',
    ]);
    await waitForRuntimeLease('source');
    const activeWorker = cli(
      'source',
      'active-worker-blocks-restore',
      ['restore', archiveName, ...sameConfigAcceptance],
      3,
    );
    assert.match(activeWorker.stderr, /RESTORE_LOCK_BUSY/);
    remove(worker);

    const changed = (name, mutate) =>
      copyAndPatchArchive(archive, dirs.tmp, name, mutate);
    const changeManifest = (edit) => (directory) => {
      const manifestFile = path.join(directory, 'manifest.json');
      const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
      edit(manifest);
      fs.writeFileSync(manifestFile, JSON.stringify(manifest));
    };
    cli(
      'target',
      'different-app-version',
      [
        'inspect',
        changed(
          'version.tar.gz',
          changeManifest((manifest) => {
            manifest.applicationVersion = '0.0.0';
          }),
        ),
      ],
      3,
    );
    cli(
      'target',
      'unsupported-format',
      [
        'inspect',
        changed(
          'format.tar.gz',
          changeManifest((manifest) => {
            manifest.formatVersion = 900;
          }),
        ),
      ],
      3,
    );
    cli(
      'target',
      'missing-manifest',
      [
        'inspect',
        changed('missing.tar.gz', (directory) =>
          fs.unlinkSync(path.join(directory, 'manifest.json')),
        ),
      ],
      3,
    );
    const checksumResult = cli(
      'target',
      'checksum-mismatch',
      [
        'inspect',
        changed('checksum.tar.gz', (directory) => {
          const dump = path.join(directory, 'database.dump');
          const bytes = fs.readFileSync(dump);
          bytes[bytes.length - 1] ^= 1;
          fs.writeFileSync(dump, bytes);
        }),
      ],
      3,
    );
    assert.match(checksumResult.stderr, /ARCHIVE_HASH_MISMATCH/);
    fs.writeFileSync(
      path.join(backupDir, 'incomplete.tar.gz'),
      fs.readFileSync(archive).subarray(0, 511),
      { mode: 0o600 },
    );
    cli('target', 'incomplete-archive', ['inspect', 'incomplete.tar.gz'], 3);

    const incompatible = [
      [
        'different-build',
        (manifest) => {
          manifest.buildFingerprint = 'a'.repeat(64);
        },
        'APP_BUILD_MISMATCH',
      ],
      [
        'different-postgres-major',
        (manifest) => {
          manifest.postgres.versionNumber = 170000;
        },
        'POSTGRES_VERSION_MISMATCH',
      ],
      [
        'different-pgvector-version',
        (manifest) => {
          manifest.postgres.extensions.find(
            ({ name }) => name === 'vector',
          ).version = '0.0.0';
        },
        'POSTGRES_EXTENSION_MISMATCH',
      ],
      [
        'different-migration-checksum',
        (manifest) => {
          manifest.migrations.analytics[0].checksum = 'a'.repeat(64);
        },
        'MIGRATION_HISTORY_MISMATCH',
      ],
    ];
    for (const [title, edit, code] of incompatible) {
      const { stderr } = cli(
        'target',
        title,
        ['inspect', changed(`${title}.tar.gz`, changeManifest(edit))],
        3,
      );
      assert.ok(
        stderr.includes(code),
        `${title} did not reach its intended preflight`,
      );
    }

    configFile('target', 'missing-key.yml', { ai: { summary: {} } });
    cli(
      'target',
      'missing-profile-key',
      [
        'restore',
        archiveName,
        '--non-interactive',
        '--config',
        '/config/missing-key.yml',
      ],
      3,
    );
    configFile('target', 'different-ldap.yml', {
      auth: {
        ldap: {
          ...config('target').auth.ldap,
          searchFilter: '(sAMAccountName={{username}})',
        },
      },
    });
    cli(
      'target',
      'incompatible-ldap',
      [
        'restore',
        archiveName,
        '--non-interactive',
        '--accept=LDAP_IDENTITY',
        '--config',
        '/config/different-ldap.yml',
      ],
      3,
    );
    const absentOauth = { auth: { google: { enabled: false } } };
    configFile('target', 'missing-oauth.yml', absentOauth);
    cli(
      'target',
      'unaccepted-warnings',
      [
        'restore',
        archiveName,
        '--non-interactive',
        '--config',
        '/config/missing-oauth.yml',
      ],
      4,
    );
    assertCleanTarget();
    await decisionDuringRestore();
    await decisionDuringRestore('target', undefined, true);
    const differentSnapshot = changed(
      'different-snapshot.tar.gz',
      changeManifest((manifest) => {
        manifest.migrations.base[0].applied_at = '2020-01-01T00:00:00.000Z';
      }),
    );
    const rolledBack = cli(
      'target',
      'restore-import-rollback',
      ['restore', differentSnapshot, ...sameConfigAcceptance],
      5,
    );
    assert.match(rolledBack.stderr, /PG_RESTORE_FAILED/);
    assert.match(rolledBack.stderr, /RESTORE_AVATARS_ROLLED_BACK/);
    assertCleanTarget();
    const acceptance = [
      '--non-interactive',
      '--accept=LDAP_IDENTITY',
      '--accept=STOP_PENDING_AI',
      '--accept=OAUTH_GOOGLE_UNAVAILABLE',
    ];
    cli('target', 'offline-restore', [
      'restore',
      archiveName,
      '--config',
      '/config/missing-oauth.yml',
      ...acceptance,
    ]);
    const restored = protectedSnapshot((query) => sql('target', query));
    fs.writeFileSync(
      path.join(dirs.evidence, 'target-rows.txt'),
      restored + '\n',
      { mode: 0o600 },
    );
    assert.deepEqual(restored.split('\n'), original.split('\n'));
    const restoredAvatar = path.join(
      clusters.target.avatars,
      id(1),
      `${hash(png)}.png`,
    );
    assert.equal(hash(fs.readFileSync(restoredAvatar)), hash(png));
    report('database-content-and-avatar-bytes-preserved');

    assert.equal(sql('target', 'SELECT count(*) FROM auth_sessions;'), '2');
    assert.equal(
      sql('target', 'SELECT count(*) FROM oauth_login_attempts;'),
      '1',
    );
    assert.equal(
      sql('target', 'SELECT count(*) FROM board_timer WHERE is_running;'),
      '1',
    );
    assert.equal(
      sql(
        'target',
        "SELECT count(*) FROM ai_summary_jobs WHERE state IN ('waiting','running','retry_wait');",
      ),
      '0',
    );
    assert.equal(
      sql(
        'target',
        "SELECT count(*) FROM retro_analytics.jobs WHERE state IN ('queued','running');",
      ),
      '0',
    );
    assert.equal(
      sql(
        'target',
        "SELECT state FROM retro_analytics.embedding_quota WHERE proof_job_id='" +
          id(19) +
          "';",
      ),
      'consumed',
    );
    assert.equal(
      sql(
        'target',
        "SELECT state || ':' || fence || ':' || (input_snapshot IS NULL AND credential_envelope IS NULL AND lease_owner IS NULL)::text FROM ai_summary_jobs",
      ),
      'stopped:1:true',
    );
    assert.equal(
      sql(
        'target',
        "SELECT state || ':' || fence || ':' || embedding_sends || ':' || (lease_owner IS NULL)::text FROM retro_analytics.jobs",
      ),
      'cancelled:1:1:true',
    );
    report('persistent-runtime-rows-preserved-and-pending-ai-stopped');

    cli(
      'target',
      'nonempty-target',
      ['restore', archiveName, ...acceptance],
      3,
    );
    assert.equal(
      protectedSnapshot((query) => sql('target', query)),
      restored,
    );
    const savedEnvelope = sql(
      'target',
      `SELECT secret_envelope FROM user_ai_named_profiles WHERE id='${id(5)}';`,
    );
    node(
      'target',
      `${cryptoProbe}
      const payload = JSON.parse(require('node:fs').readFileSync(0,'utf8'));
      if (crypto.open(payload,aad).apiKey !== ${JSON.stringify(secret + 'ai-profile')}) process.exitCode = 1;`,
      savedEnvelope,
    );
    report('restored-profile-decrypts-using-original-key-and-aad');

    const appWithoutOAuth = startApp('target', [
      '--config',
      '/config/missing-oauth.yml',
    ]);
    await eventually(
      () => httpProbe(appWithoutOAuth, '/api/health/ready'),
      'restored API without Google',
    );
    assert.equal(
      oauthRedirect(appWithoutOAuth),
      '/?authError=AUTH_OAUTH_FAILED',
    );
    remove(appWithoutOAuth);
    const targetApp = startApp('target');
    await eventually(
      () => httpProbe(targetApp, '/api/health/ready'),
      'restored API startup',
    );
    assert.equal(
      requireStatus(
        httpProbe(targetApp, `/avatars/${id(1)}/${hash(png)}.png`, 'hash'),
        0,
        'restored avatar HTTP',
      ),
      hash(png),
    );
    report('restored-app-ready-and-serves-exact-avatar');
    dockerOk(
      [
        'exec',
        '-i',
        targetApp,
        'node',
        '-e',
        `
      const {token,sessionId} = JSON.parse(require('node:fs').readFileSync(0,'utf8'));
      fetch('http://127.0.0.1:3000/api/auth/me',{headers:{Cookie:'token='+token}}).then(async response => {
        const data = await response.json();
        if (!response.ok || data.user?.sub !== '${id(1)}' || data.sessionId !== sessionId) throw new Error('Original authenticated session did not survive');
      }).catch(error => { console.error(error.message); process.exitCode=1; });`,
      ],
      actorSession,
    );
    report('same-authenticated-session-works-after-restore');
    assert.equal(
      oauthRedirect(targetApp),
      'accounts.google.com https://backup-target.example.invalid/api/auth/google/callback',
    );
    node(
      'target',
      `
      const { Pool } = require('pg');
      const { UsersRepository } = require('/app/dist/users/users.repository.js');
      const { loadConfig } = require('/app/scripts/app-config.cjs');
      const { databaseConfig } = require('/app/scripts/pg-client.cjs');
      const config = loadConfig();
      const pool = new Pool(databaseConfig(config.database));
      const users = new UsersRepository(pool, config);
      (async () => {
        for (const [provider, uuid] of [['google','${id(1)}'], ['github','${id(2)}']]) {
          const user = await users.findOrCreateOAuthUser({profile:{provider, id:'external-'+provider, displayName:'Synthetic provider login'}});
          if (user.sub !== uuid) throw new Error('OAuth identity was replaced');
        }
        const ldap = await users.findOrCreateLdapUser({profile:{uid:'external-ldap',displayName:'Synthetic directory login'}});
        if (ldap.sub !== '${id(3)}') throw new Error('LDAP identity was replaced');
      })().finally(() => pool.end()).catch(error => { console.error(error.message); process.exitCode=1; });`,
    );
    report('oauth-reenabled-and-synthetic-provider-identities-reused');
    dockerOk(['exec', targetApp, 'sh', 'scripts/migrate.sh']);
    dockerOk(['exec', targetApp, 'sh', 'scripts/migrate.sh', '--analytics']);
    const ledgers = (snapshot) =>
      snapshot.split('\n').filter((row) => row.includes('.schema_migrations:'));
    assert.deepEqual(
      ledgers(protectedSnapshot((query) => sql('target', query))),
      ledgers(restored),
    );
    report('standard-migrations-current-after-restore');
    remove(targetApp);

    node(
      'target',
      `
      const fs = require('node:fs');
      const { join } = require('node:path');
      const { tmpdir } = require('node:os');
      const { runMigrations, loadManifest } = require('/app/scripts/migrate.cjs');
      const { loadConfig } = require('/app/scripts/app-config.cjs');
      const dir = fs.mkdtempSync(join(tmpdir(), 'restore-forward-'));
      (async () => {
        const migrations = await loadManifest('/app/migrations');
        for (const { name } of migrations) fs.copyFileSync(join('/app/migrations', name), join(dir, name));
        const version = String(migrations.length + 1).padStart(3, '0');
        fs.writeFileSync(join(dir, version + '_backup_acceptance_forward.sql'), 'CREATE TABLE restored_migration_probe AS SELECT id FROM public.users;');
        await runMigrations({config:loadConfig(), directory:dir});
      })().finally(() => fs.rmSync(dir,{recursive:true,force:true})).catch(error => { console.error(error.message); process.exitCode=1; });`,
    );
    assert.equal(
      sql('target', 'SELECT count(*) FROM restored_migration_probe;'),
      '4',
    );
    assert.equal(
      sql(
        'target',
        "SELECT count(*) FROM schema_migrations WHERE name LIKE '%_backup_acceptance_forward.sql';",
      ),
      '1',
    );
    report('standard-migrator-applies-synthetic-forward-migration');

    sql(
      'target',
      `CREATE ROLE backup_target LOGIN PASSWORD '${secret}regular';
      CREATE DATABASE retro_backup_regular OWNER backup_target;`,
    );
    clusters.regular = {
      container: clusters.target.container,
      config: path.join(dirs.data, 'regular-config'),
      avatars: path.join(dirs.data, 'regular-avatars'),
    };
    fs.mkdirSync(clusters.regular.config, { mode: 0o700 });
    fs.mkdirSync(clusters.regular.avatars, { mode: 0o700 });
    configFile('regular', 'config.yml', {
      database: { host: 'db-target', user: 'backup_target' },
    });
    assert.equal(
      sql('regular', 'SELECT current_database();'),
      'retro_backup_regular',
    );
    sql(
      'regular',
      'CREATE EXTENSION vector WITH SCHEMA public; CREATE EXTENSION "uuid-ossp" WITH SCHEMA public;',
    );
    cli('regular', 'regular-role-inspect-with-preinstalled-extensions', [
      'inspect',
      archiveName,
    ]);
    await decisionDuringRestore('regular', {
      host: 'db-target',
      user: 'backup_target',
    });
    assert.equal(
      protectedSnapshot((query) => sql('regular', query)),
      original,
    );
    report('database-owner-without-superuser-preserves-original-rows');
    completed = true;
  } finally {
    const failures = [];
    for (const container of [...containers].reverse()) {
      try {
        if (!completed) {
          const logs = docker(['logs', '--tail', '150', container]);
          fs.writeFileSync(
            path.join(dirs.evidence, `${container.slice(0, 12)}.log`),
            logs.stdout + logs.stderr,
            { mode: 0o600 },
          );
        }
        remove(container);
      } catch (error) {
        failures.push(error.message);
      }
    }
    if (networkId && !containers.size) {
      try {
        dockerOk(['network', 'rm', networkId]);
      } catch (error) {
        failures.push(error.message);
      }
    }
    if (!failures.length) {
      fs.rmSync(dirs.data, { recursive: true, force: true });
      fs.rmSync(dirs.tmp, { recursive: true, force: true });
    } else {
      evidence.cleanupFailures = failures;
      process.exitCode = 1;
    }
    fs.writeFileSync(
      path.join(dirs.evidence, 'results.json'),
      JSON.stringify(evidence, null, 2) + '\n',
      { mode: 0o600 },
    );
    console.log(`Evidence ${dirs.evidence}`);
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
