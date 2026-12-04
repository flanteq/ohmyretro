'use strict';

const within = (suite, titles) => titles.map((title) => `${suite} ${title}`);

const server = {
  'src/ai-summary/lifecycle.pg.spec.ts': within(
    'R16b2 context, recovery, migration and offline boundaries',
    [
      'never dispatches after an uncertain committed intent and preserves consumed quota',
    ],
  ),
  'src/ai-summary/queue.pg.spec.ts': within(
    'R16b2 queue atomicity, frozen policy and worker lifecycle',
    [
      'reclaims a lost preparation lease and never renews the stale worker or extends the deadline',
      'commits intent and consumed quota before dispatch, forbids cancel and never resends a lost attempt',
      'keeps a committed successful publication after its COMMIT confirmation is lost',
    ],
  ),
  'src/ai-summary/worker-cli.pg.spec.ts': within(
    'R16b3 real native worker CLI, concurrent lanes and graceful stop',
    [
      'runs two native attempts in one process, keeps the occupied default lane waiting, and aborts both on SIGTERM without migrating or resending',
      'recovers after losing an idle PostgreSQL connection without resending paid work',
      'fences a paid attempt after active PostgreSQL work is interrupted and resumes on restart',
    ],
  ),
  'src/ai-summary/worker-process.pg.spec.ts': within(
    'R16b2 independent worker processes and healthy slot continuation',
    [
      'enforces global2/lane1 with three separate Node processes racing SQL intent permits',
    ],
  ),
  'src/boards/boards.r3.pg.spec.ts': within(
    'R16b-1 closed content PostgreSQL',
    [
      'preserves assigned read-only access when role change is queued first: true',
      'preserves assigned read-only access when role change is queued first: false',
    ],
  ),
  'src/config/base-path.pg.spec.ts': ['', '/retro'].map(
    (prefix) =>
      `BasePath real HTTP, sessions and Socket.IO on isolated PostgreSQL mount "${prefix}" applies Origin, guest budget and session fences to canonical, uppercase and mixed-case routes`,
  ),
};

const browser = {
  'r15-preferences.spec.js': [
    'timezone choice and keyboard dropdown preserve the independent local theme',
    'timezone menu ignores the focus scroll already applied when it opens',
  ],
  'r16-closed-readonly.spec.js': [
    'closed owner 1440: content readonly, tasks and export available',
    'closed participant 390: content readonly, tasks and export available',
  ],
  'sidebar-motion.spec.js': [
    'both desktop sidebars animate column widths continuously and keep card drafts and comments',
    'mobile sidebar overlays fade and slide without resizing columns; reduced motion disables transitions',
  ],
};

if (require.main === module) {
  const suites = { server, browser }[process.argv[2]];
  if (!suites) throw new Error('Select the server or browser test files');
  console.log(Object.keys(suites).join('\n'));
}

module.exports = { server, browser };
