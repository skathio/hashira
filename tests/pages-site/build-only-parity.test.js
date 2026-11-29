// pages-build.yml builds the site the way pages-site.yml's `build` job does, without its deploy
// grants. Its steps are a copy, kept for the grants (a reusable workflow's grants are checked for
// every job, skipped or not, so pages-site.yml cannot hold them back by an input) and for
// tests/pages-site/build-site.js, which runs pages-site.yml's `site` step on a repo copy. These
// tests keep the copy from drifting: a fix to one build must reach the other.
//
// Run with:
//   node --test tests/pages-site/build-only-parity.test.js

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO = path.resolve(__dirname, '..', '..');
const WORKFLOWS = path.join(REPO, '.github', 'workflows');

function load(name) {
  const py = 'import json,sys,yaml; print(json.dumps(yaml.safe_load(open(sys.argv[1], encoding="utf-8"))))';
  const run = spawnSync('python3', ['-c', py, path.join(WORKFLOWS, name)], { encoding: 'utf8' });
  assert.equal(run.status, 0, `PyYAML could not read ${name}: ${run.stderr}`);
  return JSON.parse(run.stdout);
}

const SITE = load('pages-site.yml');
const BUILD = load('pages-build.yml');
const callOf = (doc) => (doc.on ?? doc[true]).workflow_call;

// pages-site.yml's steps as pages-build.yml would hold them: its errors, and the kit check's
// `--label`, say `pages-build`, and it checks out the run's own commit, so the caller checkout
// names no `ref` from `source`.
function asBuildOnly(steps) {
  const renamed = JSON.parse(JSON.stringify(steps).replace(/pages-site: /g, 'pages-build: ')
    .replace(/--label pages-site\b/g, '--label pages-build'));
  for (const step of renamed) {
    if (step.with && step.with.ref === '${{ needs.source.outputs.sha }}') delete step.with.ref;
  }
  return renamed;
}

// The steps from the first one named `name` on.
function from(steps, name) {
  const at = steps.findIndex((s) => s.name === name);
  assert.ok(at >= 0, `no step named ${name}`);
  return steps.slice(at);
}

test('pages-build.yml runs pages-site.yml build steps, from resolving its own commit to the upload', () => {
  const site = from(SITE.jobs.build.steps, "Resolve hashira's own commit");
  const build = from(BUILD.jobs.build.steps, "Resolve hashira's own commit");
  assert.deepEqual(build, asBuildOnly(site));
});

test('pages-build.yml build checks the artifact inputs and nothing else before those steps', () => {
  const steps = BUILD.jobs.build.steps;
  const at = steps.findIndex((s) => s.name === "Resolve hashira's own commit");
  assert.deepEqual(steps.slice(0, at).map((s) => s.name), ['Check the artifact inputs']);
});

test('pages-build.yml runs pages-site.yml scan steps on the run commit', () => {
  assert.deepEqual(BUILD.jobs.scan.steps, asBuildOnly(SITE.jobs.scan.steps));
});

test('every pages-build.yml input and secret is pages-site.yml one, with the same type and default', () => {
  const site = callOf(SITE);
  const build = callOf(BUILD);
  for (const [name, input] of Object.entries(build.inputs)) {
    assert.ok(name in site.inputs, `pages-site.yml has no input ${name}`);
    assert.equal(input.type, site.inputs[name].type, `${name}.type`);
    assert.deepEqual(input.default, site.inputs[name].default, `${name}.default`);
  }
  // The inputs that decide the build itself are all passed through; the deploy-only ones are not.
  const deployOnly = ['released', 'deploy', 'prebuilt', 'approval', 'source'];
  assert.deepEqual(Object.keys(site.inputs).filter((n) => !(n in build.inputs)).sort(), deployOnly.sort());
  assert.deepEqual(Object.keys(build.secrets), Object.keys(site.secrets));
});

// ---------------------------------------------------------------- the retention check

function runRetentionCheck(value) {
  const step = BUILD.jobs.build.steps.find((s) => s.name === 'Check the artifact inputs');
  const env = { PATH: process.env.PATH, RETENTION: value };
  return spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', step.run], { env, encoding: 'utf8' });
}

for (const value of ['1', '7', '90']) {
  test(`artifact_retention_days ${value} is accepted`, () => {
    const run = runRetentionCheck(value);
    assert.equal(run.status, 0, run.stdout + run.stderr);
  });
}

for (const value of ['0', '91', '100', '', '1.5', '-1', 'abc', '7 ', '07']) {
  test(`artifact_retention_days '${value}' is refused before any checkout`, () => {
    const run = runRetentionCheck(value);
    assert.notEqual(run.status, 0);
    assert.match(run.stdout, /::error::pages-build: artifact_retention_days must be a whole number of days from 1 to 90/);
  });
}
