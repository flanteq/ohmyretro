'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
for (const path of process.argv.slice(2)) {
  const result = JSON.parse(fs.readFileSync(path, 'utf8'));
  assert.equal(result.success, true, `${path}: failed run`);
  assert.ok(result.numPassedTests > 0, `${path}: empty run`);
  assert.equal(result.numFailedTests, 0, `${path}: failed tests`);
  assert.equal(result.numPendingTests ?? 0, 0, `${path}: skipped tests`);
  assert.equal(result.numTodoTests ?? 0, 0, `${path}: todo tests`);
  console.log(`${path}: ${result.numPassedTests} passed, none skipped`);
}
