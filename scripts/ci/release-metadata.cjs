'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const version = require('../../package.json').version;
const tag = process.env.GITHUB_REF_NAME || '';
assert.match(tag, /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/);
assert.equal(tag, `v${version}`, 'Release tag must match package.json');
assert.ok(
  fs.readFileSync('CHANGELOG.md', 'utf8').includes(`## [${version}]`),
  'Release needs a changelog entry',
);
const repository = process.env.GITHUB_REPOSITORY || '';
assert.match(repository, /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/);
const image = `ghcr.io/${repository.toLowerCase()}:${version}`;
assert.ok(process.env.GITHUB_OUTPUT, 'GITHUB_OUTPUT required');
fs.appendFileSync(
  process.env.GITHUB_OUTPUT,
  `version=${version}\nimage=${image}\n`,
);
console.log(`Release ${tag}: ${image} (linux/amd64)`);
