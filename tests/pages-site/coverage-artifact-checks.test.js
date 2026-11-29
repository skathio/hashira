// pages-site.yml's `check` job and pages-build.yml's first build step refuse a coverage artifact
// name that cannot be uploaded, before any approval or build: an empty one (upload-artifact would
// name it 'artifact') and one equal to `artifact_name` (two artifacts of one run cannot share a
// name). Without `coverage_path` nothing is uploaded, so the name is not checked, as today.
//
// Run with:
//   node --test tests/pages-site/coverage-artifact-checks.test.js

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const WORKFLOWS = path.join(__dirname, '..', '..', '.github', 'workflows');

function load(name) {
  const py = 'import json,sys,yaml; print(json.dumps(yaml.safe_load(open(sys.argv[1], encoding="utf-8"))))';
  const run = spawnSync('python3', ['-c', py, path.join(WORKFLOWS, name)], { encoding: 'utf8' });
  assert.equal(run.status, 0, `PyYAML could not read ${name}: ${run.stderr}`);
  return JSON.parse(run.stdout);
}

const SITE = load('pages-site.yml');
const BUILD = load('pages-build.yml');
const callOf = (doc) => (doc.on ?? doc[true]).workflow_call;

const STEPS = {
  'pages-site': SITE.jobs.check.steps.find((s) => s.name === 'Check the inputs and decide on the approval'),
  'pages-build': BUILD.jobs.build.steps.find((s) => s.name === 'Check the artifact inputs'),
};

// Runs one workflow's check with the other inputs at their defaults.
function runCheck(workflow, { coveragePath, coverageArtifact, artifact = 'github-pages', prebuilt = 'false' }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coverage-check-'));
  try {
    const env = {
      PATH: process.env.PATH,
      GITHUB_OUTPUT: path.join(dir, 'output'),
      REF: 'refs/heads/main',
      EVENT: 'workflow_dispatch',
      DEPLOY: 'true',
      RELEASED: 'false',
      PREBUILT: prebuilt,
      APPROVAL: 'environment',
      SOURCE: 'main',
      RETENTION: '1',
      COVERAGE_PATH: coveragePath,
      COVERAGE_ARTIFACT: coverageArtifact,
      ARTIFACT: artifact,
    };
    return spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', STEPS[workflow].run], { env, encoding: 'utf8' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('both workflows declare coverage_artifact_name the same way, defaulting to coverage', () => {
  for (const doc of [SITE, BUILD]) {
    const input = callOf(doc).inputs.coverage_artifact_name;
    assert.equal(input.type, 'string');
    assert.equal(input.default, 'coverage');
    assert.notEqual(input.required, true);
  }
});

for (const workflow of Object.keys(STEPS)) {
  test(`${workflow}: the default name with a coverage file is accepted`, () => {
    const run = runCheck(workflow, { coveragePath: 'coverage/lcov.info', coverageArtifact: 'coverage' });
    assert.equal(run.status, 0, run.stdout + run.stderr);
  });

  test(`${workflow}: another name with a coverage file is accepted`, () => {
    const run = runCheck(workflow, { coveragePath: 'coverage/lcov.info', coverageArtifact: 'site-coverage' });
    assert.equal(run.status, 0, run.stdout + run.stderr);
  });

  test(`${workflow}: an empty name with a coverage file is refused`, () => {
    const run = runCheck(workflow, { coveragePath: 'coverage/lcov.info', coverageArtifact: '' });
    assert.notEqual(run.status, 0);
    assert.match(run.stdout, new RegExp(`::error::${workflow}: coverage_artifact_name must not be empty when coverage_path is set\\.`));
  });

  test(`${workflow}: a name equal to artifact_name with a coverage file is refused`, () => {
    const run = runCheck(workflow, { coveragePath: 'coverage/lcov.info', coverageArtifact: 'site', artifact: 'site' });
    assert.notEqual(run.status, 0);
    assert.match(run.stdout, new RegExp(`::error::${workflow}: coverage_artifact_name and artifact_name are both 'site'`));
  });

  test(`${workflow}: without a coverage file the name is not checked, as before`, () => {
    for (const [coverageArtifact, artifact] of [['', 'github-pages'], ['coverage', 'coverage']]) {
      const run = runCheck(workflow, { coveragePath: '', coverageArtifact, artifact });
      assert.equal(run.status, 0, run.stdout + run.stderr);
    }
  });
}

test('pages-site: a prebuilt call, which uploads no coverage, is not refused for its coverage names, as in v3.4.0', () => {
  for (const [coverageArtifact, artifact] of [['coverage', 'coverage'], ['', 'github-pages']]) {
    const run = runCheck('pages-site', { coveragePath: 'coverage/lcov.info', coverageArtifact, artifact, prebuilt: 'true' });
    assert.equal(run.status, 0, run.stdout + run.stderr);
  }
});
