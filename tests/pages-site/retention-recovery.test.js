// The user's rules for the Pages artifact retention fix, checked through the files a caller and a
// maintainer read: pages-site.yml, its input tables in docs/flows/pages.md and docs/catalog.md,
// the build-once release section of docs/flows/pages.md, and _self-ci.yml.
//
// 1. pages-site.yml exposes the Pages artifact retention as `artifact_retention_days`. It is
//    optional and defaults to 1 day, today's behaviour, so every @v3 caller that leaves it out
//    keeps what it has.
// 2. The input is documented in docs/flows/pages.md's and docs/catalog.md's pages-site tables.
// 3. The hand-run recovery of a build-once release deploys the released tag, not main: the
//    build-once section names `source: latest-release` for it.
// 4. Each new test file is in a `node --test` list in _self-ci.yml.
//
// Run with:
//   node --test tests/pages-site/retention-recovery.test.js
//
// Left to the builder, so not tested here: the input's type and description, any upper bound,
// and the recovery text's wording and example.

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO = path.resolve(__dirname, '..', '..');
const read = (...parts) => fs.readFileSync(path.join(REPO, ...parts), 'utf8');

// YAML through PyYAML, the shape lints' own parser.
function parseYaml(text) {
  const py = 'import json,sys,yaml; print(json.dumps(yaml.safe_load(sys.stdin.read())))';
  const run = spawnSync('python3', ['-c', py], { input: text, encoding: 'utf8' });
  assert.equal(run.status, 0, `could not parse pages-site.yml: ${run.stderr}`);
  return JSON.parse(run.stdout);
}

// The text from one heading to the next heading of the same or a higher level.
function section(markdown, heading) {
  const lines = markdown.split('\n');
  const start = lines.findIndex((line) => line.trim() === heading);
  assert.notEqual(start, -1, `no "${heading}" heading`);
  const level = heading.match(/^#+/)[0].length;
  const end = lines.findIndex((line, i) => i > start && /^#+ /.test(line) && line.match(/^#+/)[0].length <= level);
  return lines.slice(start, end === -1 ? undefined : end).join('\n');
}

const spec = parseYaml(read('.github', 'workflows', 'pages-site.yml'));
// PyYAML reads the bare key `on` as the boolean true.
const callInputs = (spec.on || spec.true).workflow_call.inputs;

test('artifact_retention_days is optional and left out it keeps the 1-day retention', () => {
  const input = callInputs.artifact_retention_days;
  assert.ok(input, 'pages-site.yml declares no artifact_retention_days input');
  assert.notEqual(input.required, true, 'artifact_retention_days must not be required');
  assert.equal(Number(input.default), 1);
});

test('docs/flows/pages.md lists artifact_retention_days with default 1 among the pages-site inputs', () => {
  const table = section(read('docs', 'flows', 'pages.md'), '### `pages-site.yml` inputs');
  assert.match(table, /^\| `artifact_retention_days` \|[^|\n]*\| `1` \|/m);
});

test('docs/catalog.md lists artifact_retention_days as optional with default 1 under pages-site.yml', () => {
  const table = section(read('docs', 'catalog.md'), '### pages-site.yml');
  assert.match(table, /^\| `artifact_retention_days` \| no \| `1` \|/m);
});

test('the build-once release section points the hand-run recovery at source: latest-release', () => {
  const pages = read('docs', 'flows', 'pages.md');
  const start = pages.indexOf('A release can build once');
  assert.notEqual(start, -1, 'the build-once release section is gone from docs/flows/pages.md');
  const end = pages.indexOf('### What is built', start);
  assert.notEqual(end, -1, 'no "### What is built" heading after the build-once section');
  assert.match(pages.slice(start, end), /source:\s+`?latest-release/);
});

test('_self-ci.yml runs the retention tests in a node --test list', () => {
  const ci = read('.github', 'workflows', '_self-ci.yml');
  const listed = ci.split('\n').filter((line) => /node --test|^\s+tests\//.test(line)).join('\n');
  for (const file of ['tests/pages-site/artifact-retention.test.js', 'tests/pages-site/retention-recovery.test.js']) {
    assert.ok(listed.includes(file), `${file} is not in a node --test list in _self-ci.yml`);
  }
});
