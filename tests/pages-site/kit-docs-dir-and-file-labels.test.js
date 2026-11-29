// Two edges of the v3.5.1 adopter fixes.
//
// - The kit check reads `.github/pages.json`'s `base` only for a site whose docs were built.
//   `base` says where the docs are served; a caller with `docs: false` builds none, so a stale
//   `base` in a file it does not use must not turn a build that passed into a failure. The
//   workflows tell the check where the docs land (`--docs-dir`), a folder the site build may
//   not create itself, so it is there only when docs-build ran.
// - A sidebar page with no H1 is labelled with its file name. A dotted one, such as
//   `Acme.Jobs.Postgres.md`, breaks at its inner dots like every other dotted label, never
//   before the `.md`, so a plain `w.md` reads as before.
//
// Run with:
//   node --test tests/pages-site/kit-docs-dir-and-file-labels.test.js

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const { main } = require(path.join(ROOT, '.github', 'pages-site', 'lib', 'kit-refs.cjs'));
const siteConfig = require(path.join(ROOT, '.github', 'actions', 'docs-build', 'lib', 'site-config'));

const scratch = [];
test.after(() => scratch.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

function tree(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-docs-dir-'));
  scratch.push(root);
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return root;
}

const KIT = { '_kit/tokens.css': '', '_kit/theme.js': '', '_kit/site-nav.js': '' };
const site = (html, more = {}) => tree({ ...KIT, 'index.html': html, ...more });
const pagesJson = (text) => path.join(tree({ 'pages.json': text }), 'pages.json');
const STALE = '<link href="/old-name/_kit/tokens.css"><script src="/old-name/_kit/gone.js"></script>';

function run(args) {
  const caught = { out: '', err: '' };
  const [o, e] = [process.stdout.write, process.stderr.write];
  process.stdout.write = (c) => { caught.out += c; return true; };
  process.stderr.write = (c) => { caught.err += c; return true; };
  try {
    return { status: main(args), ...caught };
  } finally {
    [process.stdout.write, process.stderr.write] = [o, e];
  }
}

// ---------------------------------------------------------------- --docs-dir

test('a site built without docs is checked as before v3.5.1: a stale base in pages.json is not used', () => {
  const root = site(STALE);
  const config = pagesJson(JSON.stringify({ base: '/old-name/docs/' }));
  const res = run(['--repo', 'skathio/new-name', '--pages-json', config, '--docs-dir', path.join(root, 'docs'), root]);
  assert.equal(res.status, 0, res.err);
  assert.doesNotMatch(res.err, /::error::/);
  assert.match(res.err, /^::warning::pages-site: index\.html: \/old-name\/_kit\/gone\.js is not under the Pages base \/new-name\/, so it is not checked/m);
});

test('a site built without docs gets no warning about a pages.json it does not use', () => {
  const root = site('<link href="_kit/tokens.css">');
  for (const text of ['{', '{"base":7}']) {
    const res = run(['--repo', 'skathio/somi', '--pages-json', pagesJson(text), '--docs-dir', path.join(root, 'docs'), root]);
    assert.equal(res.status, 0, res.err);
    assert.equal(res.err, '');
  }
});

test('a site with built docs uses the configured base: the broken path under it fails', () => {
  const root = site(STALE, { 'docs/index.html': '<link href="/old-name/_kit/tokens.css">' });
  const config = pagesJson(JSON.stringify({ base: '/old-name/docs/' }));
  const res = run(['--repo', 'skathio/new-name', '--pages-json', config, '--docs-dir', path.join(root, 'docs'), root]);
  assert.equal(res.status, 1, res.err);
  assert.match(res.err, /^::error::pages-site: index\.html: \/old-name\/_kit\/gone\.js names no kit file/m);
});

test('a docs dir that is a file, not a folder, is no built docs', () => {
  const root = site(STALE, { docs: 'a file' });
  const config = pagesJson(JSON.stringify({ base: '/old-name/docs/' }));
  const res = run(['--repo', 'skathio/new-name', '--pages-json', config, '--docs-dir', path.join(root, 'docs'), root]);
  assert.equal(res.status, 0, res.err);
});

test('--docs-dir left out keeps the configured base in use; with no value, or an empty one, it is refused', () => {
  const config = pagesJson(JSON.stringify({ base: '/old-name/docs/' }));
  assert.equal(run(['--repo', 'skathio/new-name', '--pages-json', config, site(STALE)]).status, 1);
  const root = site('<link href="_kit/tokens.css">');
  for (const args of [[root, '--docs-dir'], ['--docs-dir', '', root]]) {
    const res = run(['--label', 'pages-build', ...args]);
    assert.equal(res.status, 1);
    assert.match(res.err, /^::error::pages-build: kit check: --docs-dir needs a folder\.$/m);
  }
});

test('--docs-dir without --pages-json changes nothing', () => {
  const root = site(STALE);
  const res = run(['--repo', 'skathio/new-name', '--docs-dir', path.join(root, 'docs'), root]);
  assert.equal(res.status, 0, res.err);
  assert.equal(res.err.match(/::warning::/g).length, 2, res.err);
  assert.doesNotMatch(res.err, /::error::/);
});

test('both workflows tell the kit check where the docs are built, from the step\'s own env', () => {
  for (const file of ['pages-site.yml', 'pages-build.yml']) {
    const text = fs.readFileSync(path.join(ROOT, '.github', 'workflows', file), 'utf8');
    const line = text.split('\n').find((l) => /kit-refs\.cjs/.test(l) && /run:/.test(l));
    assert.ok(line, `${file} has no kit check`);
    assert.match(line, /--docs-dir "\$\{SITE\}\/docs"(?:\s|$)/);
    assert.match(text, /output_dir: \$\{\{ steps\.site\.outputs\.output \}\}\/docs\n/, `${file} builds the docs elsewhere`);
  }
});

// ---------------------------------------------------------------- file-name labels

test('a page with no H1 is labelled with its file name, broken at its inner dots and never before .md', () => {
  const stage = tree({
    'Acme.Jobs.Postgres.md': 'no heading\n',
    'api/Acme.Jobs.md': 'no heading\n',
    'v1.2/notes.md': 'no heading\n',
    'w.md': 'no heading\n',
    'a<b>.c.md': 'no heading\n',
  });
  const items = siteConfig.sidebarItems({ sidebar: [] }, siteConfig.stagedPages(stage, []), stage, {});
  assert.deepEqual(items.map((i) => i.text), [
    'Acme.<wbr>Jobs.<wbr>Postgres.md',
    'a&#60;b&#62;.<wbr>c.md',
    'api/Acme.<wbr>Jobs.md',
    'v1.<wbr>2/notes.md',
    'w.md',
  ]);
});
