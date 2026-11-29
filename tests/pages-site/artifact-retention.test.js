// A build-once release approved more than a day after its build lost the Pages artifact, because
// pages-site.yml gave pages-upload no retention and so got its 1-day default. The workflow must
// expose the retention and hand it to pages-upload, with 1 as the default (today's behaviour).
//
// Run with:
//   node --test tests/pages-site/artifact-retention.test.js

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const workflow = fs.readFileSync(path.join(__dirname, '..', '..', '.github', 'workflows', 'pages-site.yml'), 'utf8');

test('pages-site.yml has an artifact_retention_days input that defaults to 1', () => {
  const input = workflow.match(/^ {6}artifact_retention_days:\n((?: {8}.*\n)+)/m);
  assert.ok(input, 'pages-site.yml declares no artifact_retention_days input');
  assert.match(input[1], /default: 1\b/);
});

test('the Pages upload step passes artifact_retention_days to pages-upload as retention_days', () => {
  const step = workflow.match(/uses: \.\/\.hashira\/\.github\/actions\/pages-upload\n((?: {8,}.*\n)+)/);
  assert.ok(step, 'no pages-upload step');
  assert.match(step[1], /retention_days: \$\{\{ inputs\.artifact_retention_days \}\}/);
});
