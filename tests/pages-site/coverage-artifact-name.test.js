// pages-site.yml's build ran coverage-report with no artifact name, so the coverage file went up
// as coverage-report's default `coverage` artifact and clashed with a caller's own `coverage`
// artifact in the same run. The workflow must pass an artifact name through to coverage-report,
// from an input whose default keeps today's name, `coverage`, and document that input in
// docs/flows/pages.md and docs/catalog.md.
//
// Run with:
//   node --test tests/pages-site/coverage-artifact-name.test.js

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

const workflow = read('.github', 'workflows', 'pages-site.yml');

// The `with:` block of pages-site.yml's coverage-report step, or null.
function coverageStepWith() {
  const step = workflow.match(/uses: \.\/\.hashira\/\.github\/actions\/coverage-report\n((?: {8,}.*\n)+)/);
  return step ? step[1] : null;
}

// The pages-site.yml input the coverage-report step takes its artifact name from, or null.
function coverageInputName() {
  const block = coverageStepWith();
  const ref = block && block.match(/^ +artifact_name: \$\{\{ inputs\.([A-Za-z0-9_]+) \}\}\s*$/m);
  return ref ? ref[1] : null;
}

// The body of one workflow_call input of pages-site.yml, or null.
function inputBody(name) {
  const input = workflow.match(new RegExp(`^ {6}${name}:\\n((?: {8}.*\\n)+)`, 'm'));
  return input ? input[1] : null;
}

function requireInputName() {
  const name = coverageInputName();
  assert.ok(name, 'the coverage-report step passes no artifact_name from an input of pages-site.yml');
  return name;
}

// The text of the markdown section that starts at `heading`, up to the next heading.
function sectionText(text, heading) {
  const start = text.indexOf(heading);
  assert.notEqual(start, -1, `no "${heading}" section`);
  const rest = text.slice(start + heading.length);
  const next = rest.search(/^#{2,4} /m);
  return next === -1 ? rest : rest.slice(0, next);
}

function escapeRe(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

test('pages-site.yml has a coverage-report step', () => {
  assert.ok(coverageStepWith(), 'no coverage-report step in pages-site.yml');
});

test('the coverage-report step passes an artifact name from a pages-site.yml input', () => {
  assert.ok(coverageInputName(), 'the coverage-report step passes no artifact_name from an input of pages-site.yml');
});

test('the coverage artifact name input is declared, optional, and defaults to today\'s name, coverage', () => {
  const name = requireInputName();
  const body = inputBody(name);
  assert.ok(body, `pages-site.yml declares no ${name} input`);
  assert.match(body, /^ {8}default: ["']?coverage["']?\s*$/m);
  assert.doesNotMatch(body, /^ {8}required: true\s*$/m);
});

test('the coverage artifact name input is documented in docs/flows/pages.md with default coverage', () => {
  const name = requireInputName();
  const table = sectionText(read('docs', 'flows', 'pages.md'), '### `pages-site.yml` inputs');
  const row = new RegExp(`^\\| \`${escapeRe(name)}\` \\| [^|]+ \\| \`coverage\` \\| [^|]*\\S[^|]* \\|\\s*$`, 'm');
  assert.match(table, row);
});

test('the coverage artifact name input is listed in docs/catalog.md for pages-site.yml with default coverage', () => {
  const name = requireInputName();
  const section = sectionText(read('docs', 'catalog.md'), '### pages-site.yml');
  const row = new RegExp(`^\\| \`${escapeRe(name)}\` \\| no \\| \`coverage\` \\|\\s*$`, 'm');
  assert.match(section, row);
});

test('_self-ci.yml runs this test file', () => {
  assert.match(read('.github', 'workflows', '_self-ci.yml'), /tests\/pages-site\/coverage-artifact-name\.test\.js/);
});
