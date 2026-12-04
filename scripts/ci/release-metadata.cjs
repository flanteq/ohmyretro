'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');

function assertReleaseHeading(contents, file, version) {
  let fence;
  let count = 0;
  for (const line of contents
    .replace(/<!--[^]*?(?:-->|$)/g, '')
    .split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (
        marker &&
        marker[1][0] === fence[0] &&
        marker[1].length >= fence.length &&
        !marker[2].trim()
      ) {
        fence = undefined;
      }
      continue;
    }
    if (marker) {
      fence = marker[1];
      continue;
    }
    const heading =
      /^ {0,3}## +\[(\d+\.\d+\.\d+)\](?: +[—-] +\d{4}-\d{2}-\d{2})?[ \t]*$/.exec(
        line,
      );
    if (heading?.[1] === version) count++;
  }
  assert.equal(
    count,
    1,
    `${file} must contain one release heading for ${version}`,
  );
}

function main() {
  const version = require('../../package.json').version;
  const tag = process.env.GITHUB_REF_NAME || '';
  assert.match(tag, /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/);
  assert.equal(tag, `v${version}`, 'Release tag must match package.json');
  for (const file of ['CHANGELOG.md', 'CHANGELOG_RU.md']) {
    assertReleaseHeading(fs.readFileSync(file, 'utf8'), file, version);
  }
  const repository = process.env.GITHUB_REPOSITORY || '';
  assert.match(repository, /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/);
  const image = `ghcr.io/${repository.toLowerCase()}:${version}`;
  assert.ok(process.env.GITHUB_OUTPUT, 'GITHUB_OUTPUT required');
  fs.appendFileSync(
    process.env.GITHUB_OUTPUT,
    `version=${version}\nimage=${image}\n`,
  );
  console.log(`Release ${tag}: ${image} (linux/amd64)`);
}

if (require.main === module) main();
module.exports = { assertReleaseHeading };
