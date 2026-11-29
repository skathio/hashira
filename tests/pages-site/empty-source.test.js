// Under workflow_call an unset `source` caller value arrives as '' (a caller passing
// `source: ${{ inputs.source }}` from a dispatch-less run). check must treat it as the default.
//
// Run with:
//   node --test tests/pages-site/empty-source.test.js

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO = path.resolve(__dirname, '..', '..');
const py = 'import json,sys,yaml; print(json.dumps(yaml.safe_load(sys.stdin.read())))';
const load = spawnSync('python3', ['-c', py], { input: fs.readFileSync(path.join(REPO, '.github', 'workflows', 'pages-site.yml'), 'utf8'), encoding: 'utf8' });
const pagesSite = JSON.parse(load.stdout);

test('check treats an empty source as the default (main) instead of refusing it', () => {
  const step = pagesSite.jobs.check.steps.find((s) => s.id === 'plan');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'empty-source-'));
  try {
    const out = path.join(dir, 'output');
    fs.writeFileSync(out, '');
    const run = spawnSync('bash', ['-e', '-c', step.run], {
      env: { PATH: process.env.PATH, GITHUB_OUTPUT: out, REF: 'refs/heads/main', EVENT: 'workflow_dispatch', DEPLOY: 'true',
        RELEASED: 'false', PREBUILT: 'false', APPROVAL: 'environment', SOURCE: '', RETENTION: '1' }, encoding: 'utf8' });
    assert.equal(run.status, 0, `${run.stdout}${run.stderr}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
