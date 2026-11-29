// A `deploy: false` call of pages-site.yml still has to grant `pages: write` and `id-token: write`,
// because GitHub checks the grants of every job of a called workflow before the run starts, the
// skipped `deploy` included. A Dependabot or fork pull request gets a read-only token, so it cannot
// start that call. hashira gets a build-only mode a caller starts with `contents: read` alone,
// while pages-site.yml keeps every input, default and grant it has today.
//
// Run with:
//   node --test tests/pages-site/build-only-mode.test.js
//
// Left to the builder, so not tested here: the mode's file name and form (found below as the
// reusable workflow, other than pages-site.yml, that adds the site kit while holding no grant
// beyond `contents: read`), its input names and defaults, its job names, whether it scans or
// waits for an approval, and the docs' wording.

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO = path.resolve(__dirname, '..', '..');
const WORKFLOWS = '.github/workflows';
const PAGES_SITE = `${WORKFLOWS}/pages-site.yml`;
const read = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');

function parseYaml(text, label) {
  const py = 'import json,sys,yaml; print(json.dumps(yaml.safe_load(sys.stdin.read())))';
  const run = spawnSync('python3', ['-c', py], { input: text, encoding: 'utf8' });
  assert.equal(run.status, 0, `PyYAML could not read ${label}: ${run.stderr}`);
  return JSON.parse(run.stdout);
}

function headText(rel) {
  const run = spawnSync('git', ['show', `HEAD:${rel}`], { cwd: REPO, encoding: 'utf8' });
  assert.equal(run.status, 0, `git show HEAD:${rel}: ${run.stderr}`);
  return run.stdout;
}

// PyYAML reads the bare key `on` as true.
const triggers = (doc) => doc.on ?? doc[true] ?? {};
const callOf = (doc) => (triggers(doc) || {}).workflow_call;

// The grants of a permissions value as "scope: level" strings. `{}` and a missing block are none.
function grants(perms) {
  if (perms === undefined || perms === null) return [];
  if (typeof perms === 'string') return [perms];
  return Object.entries(perms).map(([scope, level]) => `${scope}: ${level}`);
}

const stepsOf = (doc) => Object.values(doc.jobs || {}).flatMap((job) => job.steps || []);
const usesOf = (doc) => [
  ...Object.values(doc.jobs || {}).map((job) => job.uses),
  ...stepsOf(doc).map((step) => step.uses),
].filter(Boolean);

function workflowFiles() {
  return fs.readdirSync(path.join(REPO, WORKFLOWS)).filter((f) => /\.ya?ml$/.test(f)).map((f) => `${WORKFLOWS}/${f}`);
}

function isBuildOnly(doc) {
  if (!callOf(doc)) return false;
  if (!usesOf(doc).some((u) => /\/actions\/site-kit$/.test(u))) return false;
  const all = [...grants(doc.permissions), ...Object.values(doc.jobs || {}).flatMap((j) => grants(j.permissions))];
  return all.every((g) => g === 'contents: read');
}

function buildOnlyModes() {
  return workflowFiles()
    .filter((rel) => rel !== PAGES_SITE)
    .map((rel) => ({ rel, name: path.basename(rel), text: read(rel), doc: parseYaml(read(rel), rel) }))
    .filter((mode) => isBuildOnly(mode.doc));
}

function theMode() {
  const modes = buildOnlyModes();
  assert.ok(modes.length >= 1, `no reusable workflow in ${WORKFLOWS} adds the site kit while holding only contents: read`);
  return modes[0];
}

// ---------------------------------------------------------------- the mode and its grants

test('a reusable workflow builds the Pages site holding no grant beyond contents: read', () => {
  const { rel, doc } = theMode();
  const top = grants(doc.permissions);
  assert.ok(top.length === 0 || (top.length === 1 && top[0] === 'contents: read'), `${rel}: top-level permissions are not deny-all: ${top}`);
  for (const [name, job] of Object.entries(doc.jobs)) {
    for (const grant of grants(job.permissions)) assert.equal(grant, 'contents: read', `${rel} job ${name}`);
    assert.ok(job.permissions !== undefined || doc.permissions !== undefined, `${rel} job ${name} inherits the caller's grants`);
  }
});

test('the build-only workflow never deploys: no deploy action, no Pages or OIDC grant', () => {
  const { rel, doc, text } = theMode();
  for (const uses of usesOf(doc)) {
    assert.doesNotMatch(uses, /deploy-pages|pages-deploy|\/pages-site\.yml/, `${rel} uses ${uses}`);
  }
  assert.doesNotMatch(text, /^\s+(id-token|pages):\s*write/m, rel);
});

test('the build-only workflow builds the site as pages-site.yml does: site kit, docs and Pages upload', () => {
  const { rel, doc } = theMode();
  const local = usesOf(doc).filter((u) => u.startsWith('./.hashira/'));
  for (const action of ['site-kit', 'docs-build', 'pages-upload']) {
    assert.ok(local.some((u) => u.endsWith(`/actions/${action}`)), `${rel} does not use hashira's ${action} from .hashira/`);
  }
});

test('a Dependabot or fork pull request can call it: no secret is required', () => {
  const { rel, doc } = theMode();
  for (const [name, secret] of Object.entries(callOf(doc).secrets || {})) {
    assert.notEqual(secret && secret.required, true, `${rel} requires the secret ${name}, which a Dependabot or fork run does not get`);
  }
});

test('the build-only workflow never runs on pull_request_target', () => {
  const { rel, doc } = theMode();
  assert.ok(!('pull_request_target' in (triggers(doc) || {})), rel);
});

// ---------------------------------------------------------------- the project's conventions

test('every input of the build-only workflow has a default, so a caller may leave it out', () => {
  const { rel, doc } = theMode();
  for (const [name, input] of Object.entries(callOf(doc).inputs || {})) {
    assert.notEqual(input.required, true, `${rel} input ${name} is required`);
    assert.ok('default' in input, `${rel} input ${name} has no default`);
  }
});

test('the build-only workflow has no library_ref input and checks hashira out at job.workflow_sha', () => {
  const { rel, doc, text } = theMode();
  assert.ok(!('library_ref' in (callOf(doc).inputs || {})), `${rel} has a library_ref input`);
  const selfCheckouts = stepsOf(doc).filter((s) => /^actions\/checkout@/.test(s.uses || '') && s.with && s.with.repository === 'skathio/hashira');
  assert.ok(selfCheckouts.length >= 1, `${rel} never checks hashira's actions out`);
  for (const step of selfCheckouts) assert.equal(step.with.path, '.hashira', rel);
  assert.match(text, /\$\{\{\s*job\.workflow_sha\s*\}\}/, `${rel} does not resolve its own commit from job.workflow_sha`);
});

// Each grant a job holds carries a comment on why, on the lines above `permissions:` or in it.
function permissionBlocks(text) {
  const lines = text.split('\n');
  const blocks = [];
  lines.forEach((line, i) => {
    if (!/^ {4}permissions:\s*$/.test(line)) return;
    let end = i + 1;
    while (end < lines.length && /^ {6,}\S/.test(lines[end])) end += 1;
    let start = i;
    while (start > 0 && /^\s*#/.test(lines[start - 1])) start -= 1;
    blocks.push(lines.slice(start, end).join('\n'));
  });
  return blocks;
}

test('every job grant of the build-only workflow says in a comment why it is needed', () => {
  const { rel, text } = theMode();
  for (const block of permissionBlocks(text)) assert.match(block, /#/, `${rel}: a grant with no comment:\n${block}`);
});

// ---------------------------------------------------------------- existing callers

test('pages-site.yml keeps every input of HEAD, with its type, default and required flag', () => {
  const before = callOf(parseYaml(headText(PAGES_SITE), `HEAD:${PAGES_SITE}`)).inputs;
  const now = callOf(parseYaml(read(PAGES_SITE), PAGES_SITE)).inputs;
  for (const [name, input] of Object.entries(before)) {
    assert.ok(name in now, `pages-site.yml lost the input ${name}`);
    for (const key of ['type', 'default', 'required']) assert.deepEqual(now[name][key], input[key], `${name}.${key}`);
  }
  for (const name of Object.keys(now).filter((n) => !(n in before))) {
    assert.notEqual(now[name].required, true, `the new input ${name} is required`);
    assert.ok('default' in now[name], `the new input ${name} has no default`);
  }
});

test('pages-site.yml keeps its jobs and their grants, deploy: false included', () => {
  const before = parseYaml(headText(PAGES_SITE), `HEAD:${PAGES_SITE}`);
  const now = parseYaml(read(PAGES_SITE), PAGES_SITE);
  assert.deepEqual(grants(now.permissions), grants(before.permissions));
  for (const [name, job] of Object.entries(before.jobs)) {
    assert.ok(name in now.jobs, `pages-site.yml lost the job ${name}`);
    assert.deepEqual(grants(now.jobs[name].permissions).sort(), grants(job.permissions).sort(), `job ${name}`);
  }
});

// ---------------------------------------------------------------- the docs

// Each job of a fenced YAML example that calls the given workflow, as text.
function callerJobs(markdown, file) {
  const jobs = [];
  const call = new RegExp(`^\\s+uses:\\s+\\S*/${file.replace(/\./g, '\\.')}@`, 'm');
  for (const [, block] of markdown.matchAll(/```ya?ml\n([\s\S]*?)```/g)) {
    for (const job of block.split(/^(?= {2}[\w-]+:\s*$)/m)) if (call.test(job)) jobs.push(job);
  }
  return jobs;
}

for (const doc of ['docs/flows/pages.md', 'docs/catalog.md']) {
  test(`${doc} names the build-only workflow and documents each of its inputs`, () => {
    const { name, doc: wf } = theMode();
    const text = read(doc);
    assert.ok(text.includes(name), `${doc} never names ${name}`);
    for (const input of Object.keys(callOf(wf).inputs || {})) {
      assert.ok(text.includes(`\`${input}\``), `${doc} does not document the input ${input} of ${name}`);
    }
  });
}

test('pages.md has a caller example of the build-only workflow granting contents: read alone', () => {
  const { name } = theMode();
  const jobs = callerJobs(read('docs/flows/pages.md'), name);
  assert.ok(jobs.length >= 1, `docs/flows/pages.md has no caller example of ${name}`);
  for (const job of jobs) {
    assert.match(job, /^\s+permissions:/m, `a caller of ${name} states no grants:\n${job}`);
    assert.match(job, /contents:\s*read/, job);
    assert.doesNotMatch(job, /(id-token|pages):\s*write/, `a caller of ${name} grants more than it needs:\n${job}`);
  }
});

test('no doc example of the build-only workflow pins @main', () => {
  const { name } = theMode();
  for (const doc of ['docs/flows/pages.md', 'docs/catalog.md', 'README.md', 'docs/usage.md', 'docs/getting-started.md']) {
    assert.doesNotMatch(read(doc), new RegExp(`/${name.replace(/\./g, '\\.')}@main\\b`), doc);
  }
});

// ---------------------------------------------------------------- CI and the shape lints

test('_self-ci.yml runs this test file by name', () => {
  assert.match(read(`${WORKFLOWS}/_self-ci.yml`), /tests\/pages-site\/build-only-mode\.test\.js/);
});

const LINTS = [
  ['tests/catalog/shape-validate.py'],
  ['tests/shape-lints/gate-lints.py'],
  ['tests/shape-lints/no-nested-reusable-workflow.py'],
  ['tests/templates/identity-lint.py'],
  ['tests/shape-lints/pin-comments.py', '--offline'],
];

for (const [script, ...args] of LINTS) {
  test(`${[script, ...args].join(' ')} passes`, () => {
    const run = spawnSync('python3', [script, ...args], { cwd: REPO, encoding: 'utf8' });
    assert.equal(run.status, 0, `${script}:\n${run.stdout}${run.stderr}`);
  });
}
