'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { stats } = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
assert.ok(stats.expected > 0, 'Empty browser run');
assert.equal(stats.unexpected, 0, 'Browser failures');
assert.equal(stats.skipped, 0, 'Skipped browser tests');
assert.equal(stats.flaky, 0, 'Flaky browser tests');
console.log(`${stats.expected} browser checks passed, none skipped`);
