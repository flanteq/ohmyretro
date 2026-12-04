'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { assertTagAbsent } = require('./assert-ghcr-tag-absent.cjs');
const { checkBrowserResults } = require('./check-browser-results.cjs');
const { checkTestResults } = require('./check-test-results.cjs');
const { assertReleaseHeading } = require('./release-metadata.cjs');

test('requires a single standalone release heading outside examples and comments', () => {
  const examples = [
    'Mention ## [1.2.0]',
    '### [1.2.0]',
    '## [1.2.0] extra text',
    '## [1.2.0-example]',
    '    ## [1.2.0]',
    '<!--\n## [1.2.0]\n-->',
    '```markdown\n## [1.2.0]\n```',
    '~~~~\n~~~\n## [1.2.0]\n~~~~',
  ].join('\n');
  const file = 'CHANGELOG_RU.md';
  const heading = '## [1.2.0] — 2026-12-04';
  assert.throws(
    () => assertReleaseHeading(examples, file, '1.2.0'),
    /CHANGELOG_RU/,
  );
  assertReleaseHeading(`${examples}\n${heading}\n## [1.2.1]`, file, '1.2.0');
  assert.throws(
    () => assertReleaseHeading(`${heading}\n${heading}`, file, '1.2.0'),
    /one release heading/,
  );
});

test('allows only an authenticated, explicit GHCR tag absence', async () => {
  const auth = {
    image: 'ghcr.io/test/retro:1.2.0',
    actor: 'test',
    token: 'fixture',
  };
  const request = (response) => async (url, options) => {
    assert.equal(options.redirect, 'error');
    if (url instanceof URL) {
      assert.equal(url.origin, 'https://ghcr.io');
      assert.equal(
        url.searchParams.get('scope'),
        'repository:test/retro:pull,push',
      );
      assert.equal(options.headers.Authorization, 'Basic dGVzdDpmaXh0dXJl');
      return Response.json({ token: 'test-bearer' });
    }
    assert.equal(url, 'https://ghcr.io/v2/test/retro/manifests/1.2.0');
    assert.equal(options.headers.Authorization, 'Bearer test-bearer');
    assert.match(options.headers.Accept, /oci\.image\.index/);
    return response;
  };
  for (const code of ['MANIFEST_UNKNOWN', 'NAME_UNKNOWN']) {
    await assertTagAbsent(
      auth,
      request(Response.json({ errors: [{ code }] }, { status: 404 })),
    );
  }
  await assert.rejects(
    assertTagAbsent(auth, request(new Response(null))),
    /already exists/,
  );
  for (const status of [401, 403, 404, 429, 500]) {
    await assert.rejects(
      assertTagAbsent(auth, request(new Response('unknown', { status }))),
      /did not confirm/,
    );
  }
  const denied = Response.json(
    { errors: [{ code: 'DENIED' }] },
    { status: 404 },
  );
  await assert.rejects(
    assertTagAbsent(auth, request(denied)),
    /did not confirm/,
  );
  await assert.rejects(
    assertTagAbsent(auth, async () => new Response(null, { status: 403 })),
    /authorization/,
  );
  await assert.rejects(
    assertTagAbsent(auth, async () => Response.json({})),
    /bearer token/,
  );
  await assert.rejects(
    assertTagAbsent(auth, async () => {
      throw new Error('fixture');
    }),
    /^Error: GHCR request failed$/,
  );
});

function browserReport() {
  return {
    stats: { expected: 2, skipped: 0, unexpected: 0, flaky: 0 },
    errors: [],
    suites: [
      {
        title: 'board.spec.js',
        suites: [
          {
            title: 'board',
            specs: ['keeps focus', 'keeps draft'].map((title) => ({
              file: 'board.spec.js',
              title,
              tests: [
                {
                  expectedStatus: 'passed',
                  status: 'expected',
                  projectName: '',
                  results: [{ status: 'passed', retry: 0 }],
                },
              ],
            })),
          },
        ],
      },
    ],
  };
}

test('checks Playwright executions and required names even when the totals pass', () => {
  const required = { 'board.spec.js': ['board keeps focus'] };
  const report = browserReport();
  assert.equal(checkBrowserResults(report, required), 2);
  const [spec] = report.suites[0].suites[0].specs;
  const [execution] = spec.tests;
  spec.title = 'passing replacement';
  assert.throws(
    () => checkBrowserResults(report, required),
    /Missing required browser test/,
  );
  spec.title = 'keeps focus';
  execution.expectedStatus = 'failed';
  execution.results[0].status = 'failed';
  assert.throws(
    () => checkBrowserResults(report, required),
    /expected status must be passed/,
  );
  execution.expectedStatus = 'passed';
  assert.throws(
    () => checkBrowserResults(report, required),
    /execution did not pass/,
  );
  execution.results[0].status = 'passed';
  execution.results[0].retry = 1;
  assert.throws(
    () => checkBrowserResults(report, required),
    /execution was retried/,
  );
  execution.results[0].retry = 0;
  spec.tests.push(execution);
  assert.throws(() => checkBrowserResults(report, required), /duplicate/);
  spec.tests.pop();
  report.stats.expected = 3;
  assert.throws(() => checkBrowserResults(report, required), /total differs/);
});

test('checks Jest and Vitest reports at the assertion level', () => {
  const required = { 'src/board.spec.ts': ['board keeps focus'] };
  const assertion = { fullName: 'board keeps focus', status: 'passed' };
  const report = {
    success: true,
    numFailedTests: 0,
    numPassedTests: 2,
    testResults: [
      {
        name: '/checkout/src/board.spec.ts',
        status: 'passed',
        assertionResults: [
          assertion,
          { fullName: 'board keeps draft', status: 'passed' },
        ],
      },
    ],
  };
  assert.equal(checkTestResults(report, required, '/checkout'), 2);
  assertion.fullName = 'board replacement';
  assert.throws(
    () => checkTestResults(report, required, '/checkout'),
    /Required server test must pass exactly once/,
  );
  assert.equal(checkTestResults(report), 2);
  assertion.status = 'pending';
  assert.throws(() => checkTestResults(report), /test did not pass/);
  assertion.status = 'todo';
  assert.throws(() => checkTestResults(report), /test did not pass/);
  assertion.status = 'passed';
  report.numPassedTests = 3;
  assert.throws(() => checkTestResults(report), /total differs/);
});
