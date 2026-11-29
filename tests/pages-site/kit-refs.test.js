// pages-site.yml's check that a built site loads only kit files that exist, in
// .github/pages-site/lib/kit-refs.cjs. The workflow-level cases are in
// pages-site-features.test.js.
//
// Run with:
//   node --test tests/pages-site/kit-refs.test.js

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { kitReferences, pagesBase, check, main } = require(
  path.join(__dirname, '..', '..', '.github', 'pages-site', 'lib', 'kit-refs.cjs'));

function site(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-refs-'));
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), body);
  }
  test.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

const KIT = { '_kit/tokens.css': '', '_kit/theme.js': '', '_kit/site-nav.js': '' };

test('kitReferences finds relative _kit values in src and href, quoted or bare, without query or hash', () => {
  const html = '<link href="_kit/tokens.css?v=1"><script src=\'../_kit/theme.js#x\'></script><script src=./_kit/site-nav.js></script>';
  assert.deepEqual(kitReferences(html), ['_kit/tokens.css', '../_kit/theme.js', './_kit/site-nav.js']);
});

test('kitReferences skips absolute paths, URLs, fragments and names that only contain _kit', () => {
  const html = '<a href="/repo/_kit/x.css"></a><a href="https://e.org/_kit/x.js"></a><a href="#_kit"></a><img src="my_kit/a.png"><a href="_kits/a">';
  assert.deepEqual(kitReferences(html), []);
});

test('check accepts root and sub-page references to kit files, and a site with none', () => {
  assert.deepEqual(check(site({ ...KIT, 'index.html': '<link href="_kit/tokens.css">', 'a/b/index.html': '<script src="../../_kit/theme.js"></script>' })), []);
  assert.deepEqual(check(site({ 'index.html': '<h1>plain</h1>' })), []);
});

test('check names each missing kit file, at the root and in a sub-page', () => {
  const problems = check(site({ ...KIT, 'index.html': '<script src="_kit/nope.js"></script>', 'guide/index.html': '<link href="../_kit/gone.css">' }));
  assert.equal(problems.length, 2);
  assert.match(problems.join('\n'), /index\.html: _kit\/nope\.js names no kit file \(site-kit copies site-nav\.js, theme\.js, tokens\.css\)/);
  assert.match(problems.join('\n'), /guide[/\\]index\.html: \.\.\/_kit\/gone\.css names no kit file/);
});

test('check refuses a reference that leaves the site, and a _kit folder named as a file', () => {
  const root = site({ ...KIT, 'index.html': '<link href="../_kit/tokens.css"><script src="_kit"></script>' });
  const problems = check(root);
  assert.match(problems[0], /resolves outside the site/);
  assert.match(problems[1], /_kit names no kit file/);
});

test('check says there is no _kit folder when site-kit did not run', () => {
  assert.match(check(site({ 'index.html': '<link href="_kit/tokens.css">' }))[0], /there is no _kit folder/);
});

test('main exits 0 for a good site, 1 for a broken one or a missing folder', () => {
  const write = process.stderr.write;
  const out = process.stdout.write;
  process.stderr.write = () => true;
  process.stdout.write = () => true;
  try {
    assert.equal(main([site({ ...KIT, 'index.html': '<link href="_kit/tokens.css">' })]), 0);
    assert.equal(main([site({ 'index.html': '<link href="_kit/tokens.css">' })]), 1);
    assert.equal(main([path.join(os.tmpdir(), 'kit-refs-no-such-folder')]), 1);
    assert.equal(main([]), 1);
  } finally {
    process.stderr.write = write;
    process.stdout.write = out;
  }
});

// 40,000 unclosed openers: the old pattern rescanned to the end from each one (seconds of work);
// a bare `<` now ends each attempt. The assertion is that a real tag after them is still read.
test('kitReferences reads past many unclosed tag openers and still finds a later reference', () => {
  const html = `${'<a '.repeat(40000)}<script src="_kit/theme.js"></script>`;
  assert.deepEqual(kitReferences(html), ['_kit/theme.js']);
});

// Absolute references under the path GitHub Pages serves the repo at, checked with --repo.

test('pagesBase gives /name/ for a project repo and / for an owner.github.io repo', () => {
  assert.equal(pagesBase('skathio/somi'), '/somi/');
  assert.equal(pagesBase('skathio/skathio.github.io'), '/');
  assert.equal(pagesBase('Skathio/SKATHIO.github.io'), '/');
});

test('pagesBase refuses anything but owner/name', () => {
  for (const bad of [undefined, '', 'somi', 'a/b/c', 'own er/x', 'o/..', 'o/.', '/x', 'o/x\n::error::y']) {
    assert.equal(pagesBase(bad), null, String(bad));
  }
});

test('kitReferences keeps absolute _kit paths under the base and skips the rest', () => {
  const html = '<script src="/somi/_kit/site-nav.js"></script><link href="/other/_kit/x.css"><a href="//somi/_kit/x"></a>';
  assert.deepEqual(kitReferences(html, '/somi/'), ['/somi/_kit/site-nav.js']);
  assert.deepEqual(kitReferences(html), [], 'without a base no absolute path is read, as before');
});

test('check reports a missing kit file named by an absolute path under the base', () => {
  const root = site({ ...KIT, 'index.html': '<script src="/somi/_kit/site-nva.js"></script><link href="/somi/_kit/tokens.css">' });
  const problems = check(root, '/somi/');
  assert.equal(problems.length, 1, problems.join('\n'));
  assert.match(problems[0], /\/somi\/_kit\/site-nva\.js names no kit file/);
  assert.deepEqual(check(root), [], 'without a base the absolute path is not checked');
});

test('check reads absolute paths from the site root on an owner.github.io site', () => {
  const root = site({ ...KIT, 'blog/index.html': '<script src="/_kit/theme.js"></script><script src="/_kit/gone.js"></script>' });
  const problems = check(root, '/');
  assert.equal(problems.length, 1, problems.join('\n'));
  assert.match(problems[0], /\/_kit\/gone\.js/);
});

test('an absolute path that climbs out of the site is refused', () => {
  const root = site({ ...KIT, 'index.html': '<script src="/somi/../../_kit/theme.js"></script>' });
  assert.match(check(root, '/somi/').join('\n'), /resolves outside the site/);
});

test('main takes --repo, and refuses a malformed one before reading the site', () => {
  const root = site({ ...KIT, 'index.html': '<script src="/somi/_kit/nope.js"></script>' });
  const quiet = (fn) => { const w = process.stderr.write; const o = process.stdout.write; process.stderr.write = () => true; process.stdout.write = () => true; try { return fn(); } finally { process.stderr.write = w; process.stdout.write = o; } };
  assert.equal(quiet(() => main([root])), 0);
  assert.equal(quiet(() => main(['--repo', 'skathio/somi', root])), 1);
  assert.equal(quiet(() => main(['--repo', 'skathio/other', root])), 0);
  assert.equal(quiet(() => main(['--repo', 'not-a-repo', root])), 1);
  assert.equal(quiet(() => main(['--repo'])), 1);
});

test('pages-site.yml and pages-build.yml run the check with --repo, so absolute /name/_kit/ paths are read', () => {
  for (const wf of ['pages-site.yml', 'pages-build.yml']) {
    const text = fs.readFileSync(path.join(__dirname, '..', '..', '.github', 'workflows', wf), 'utf8');
    assert.match(text, /kit-refs\.cjs --repo "\$\{GITHUB_REPOSITORY\}" "\$\{SITE\}"/, wf);
  }
});

test('on an owner.github.io site, a path into another repo\'s project site is not checked', () => {
  const root = site({ ...KIT, 'blog/index.html': '', 'index.html':
    '<link href="/hashira/_kit/tokens.css"><script src="/blog/_kit/gone.js"></script><script src="/_kit/nope.js"></script>' });
  const problems = check(root, '/');
  assert.equal(problems.length, 2, problems.join('\n'));
  assert.match(problems.join('\n'), /\/blog\/_kit\/gone\.js/);
  assert.match(problems.join('\n'), /\/_kit\/nope\.js/);
  assert.doesNotMatch(problems.join('\n'), /hashira/);
});
