'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { browser } = require('./required-tests.cjs');

function* specs(suites, ancestors = []) {
  for (const suite of suites) {
    const parents = [...ancestors, suite.title];
    for (const spec of suite.specs ?? []) yield { spec, parents };
    yield* specs(suite.suites ?? [], parents);
  }
}

function checkBrowserResults({ stats, suites, errors }, required = browser) {
  assert.equal(stats.unexpected, 0, 'Browser failures');
  assert.equal(stats.skipped, 0, 'Skipped browser tests');
  assert.equal(stats.flaky, 0, 'Flaky browser tests');
  assert.deepEqual(errors, [], 'Browser run reported global errors');

  const seen = new Set();
  const passed = new Map();
  for (const { spec, parents } of specs(suites)) {
    const label = `${spec.file}: ${spec.title}`;
    assert.ok(spec.tests.length, `${label}: no test executions`);
    for (const test of spec.tests) {
      const identity = JSON.stringify([
        spec.file,
        ...parents,
        spec.title,
        test.projectName,
      ]);
      assert.ok(!seen.has(identity), `${label}: duplicate test execution`);
      seen.add(identity);
      assert.equal(
        test.expectedStatus,
        'passed',
        `${label}: expected status must be passed`,
      );
      assert.equal(test.status, 'expected', `${label}: unexpected outcome`);
      assert.equal(test.results.length, 1, `${label}: must run exactly once`);
      assert.equal(
        test.results[0].status,
        'passed',
        `${label}: execution did not pass`,
      );
      assert.equal(test.results[0].retry, 0, `${label}: execution was retried`);
      const titles = passed.get(spec.file) ?? new Set();
      titles.add([...parents.slice(1), spec.title].join(' '));
      passed.set(spec.file, titles);
    }
  }
  assert.ok(seen.size > 0, 'Empty browser run');
  assert.equal(
    stats.expected,
    seen.size,
    'Browser report total differs from its test executions',
  );
  for (const [file, titles] of Object.entries(required)) {
    for (const title of titles) {
      assert.ok(
        passed.get(file)?.has(title),
        `Missing required browser test: ${file}: ${title}`,
      );
    }
  }
  return seen.size;
}

if (require.main === module) {
  const report = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  console.log(
    `${checkBrowserResults(report)} browser checks passed, including required cases`,
  );
}
module.exports = { checkBrowserResults };
