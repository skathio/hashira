// The retention input's limits and the hand-run recovery of a build-once release.
//
// - pages-site.yml's `check` job accepts artifact_retention_days from 1 to 90, GitHub's range
//   for an artifact, and refuses anything else before any approval.
// - The recovery docs/flows/pages.md gives (a hand run with `source: latest-release`) passes
//   `check` and still waits at `gate`: it deploys the released tag, never unapproved.
// The `plan` step runs through bash as the file holds it.
//
// Run with:
//   node --test tests/pages-site/recovery-source.test.js

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO = path.resolve(__dirname, '..', '..');

function loadYaml(...parts) {
  const py = 'import json,sys,yaml; print(json.dumps(yaml.safe_load(sys.stdin.read())))';
  const run = spawnSync('python3', ['-c', py], { input: fs.readFileSync(path.join(REPO, ...parts), 'utf8'), encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

const pagesSite = loadYaml('.github', 'workflows', 'pages-site.yml');

// pages-site.yml's `plan` step, run through bash with the env a runner gives it.
function plan(env) {
  const step = pagesSite.jobs.check.steps.find((s) => s.id === 'plan');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'recovery-source-'));
  try {
    const out = path.join(dir, 'output');
    fs.writeFileSync(out, '');
    const base = {
      REF: 'refs/heads/main', EVENT: 'workflow_dispatch', DEPLOY: 'true', RELEASED: 'false', PREBUILT: 'false',
      APPROVAL: 'environment', SOURCE: 'main', RETENTION: '1',
    };
    const run = spawnSync('bash', ['-e', '-c', step.run], {
      env: { PATH: process.env.PATH, GITHUB_OUTPUT: out, ...base, ...env }, encoding: 'utf8',
    });
    return { status: run.status, text: `${run.stdout}${run.stderr}`, output: fs.readFileSync(out, 'utf8') };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('the plan step reads the retention from artifact_retention_days', () => {
  const step = pagesSite.jobs.check.steps.find((s) => s.id === 'plan');
  assert.equal(step.env.RETENTION, '${{ inputs.artifact_retention_days }}');
});

for (const days of ['1', '7', '90']) {
  test(`check accepts artifact_retention_days ${days}`, () => {
    const run = plan({ RETENTION: days });
    assert.equal(run.status, 0, run.text);
    assert.match(run.output, /^gate=true$/m);
  });
}

for (const days of ['0', '91', '1.5', '-1', '', 'seven', '07x']) {
  test(`check refuses artifact_retention_days '${days}' before any approval`, () => {
    const run = plan({ RETENTION: days });
    assert.notEqual(run.status, 0, `accepted '${days}'`);
    assert.match(run.text, /artifact_retention_days must be a whole number of days from 1 to 90/);
    assert.doesNotMatch(run.output, /gate=/);
  });
}

test('the hand-run recovery (source: latest-release) passes check and still waits at gate', () => {
  const run = plan({ SOURCE: 'latest-release' });
  assert.equal(run.status, 0, run.text);
  assert.match(run.output, /^gate=true$/m);
});
