'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { server } = require('./required-tests.cjs');

function checkTestResults(result, required = {}, cwd = process.cwd()) {
  assert.equal(result.success, true, 'Failed run');
  assert.equal(result.numFailedTests, 0, 'Failed tests');
  assert.equal(result.numPendingTests ?? 0, 0, 'Skipped tests');
  assert.equal(result.numTodoTests ?? 0, 0, 'Todo tests');

  const passed = new Map();
  let count = 0;
  for (const suite of result.testResults) {
    const file = path.relative(cwd, path.resolve(cwd, suite.name));
    assert.equal(suite.status, 'passed', `${file}: suite did not pass`);
    assert.ok(!passed.has(file), `${file}: duplicate suite result`);
    const titles = new Map();
    passed.set(file, titles);
    for (const test of suite.assertionResults) {
      assert.equal(
        test.status,
        'passed',
        `${file}: ${test.fullName}: test did not pass`,
      );
      count++;
      titles.set(test.fullName, (titles.get(test.fullName) ?? 0) + 1);
    }
  }
  assert.ok(count > 0, 'Empty test run');
  assert.equal(
    result.numPassedTests,
    count,
    'Test report total differs from its assertions',
  );
  for (const [file, titles] of Object.entries(required)) {
    for (const title of titles) {
      const matches = passed.get(file)?.get(title) ?? 0;
      assert.equal(
        matches,
        1,
        `Required server test must pass exactly once: ${file}: ${title}`,
      );
    }
  }
  return count;
}

if (require.main === module) {
  const [first, ...rest] = process.argv.slice(2);
  const requireServer = first === '--server';
  const reports = requireServer ? rest : process.argv.slice(2);
  assert.ok(reports.length, 'At least one test report is required');
  for (const file of reports) {
    const result = JSON.parse(fs.readFileSync(file, 'utf8'));
    const count = checkTestResults(result, requireServer ? server : {});
    console.log(`${file}: ${count} passed, none skipped`);
  }
}
module.exports = { checkTestResults };
