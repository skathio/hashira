// Two defences that only add protection. A sidebar label made from a file name escapes its
// extension as well as its stem, so the sidebar's HTML stays safe whatever names reach it, not
// only because the stage keeps names that end in `.md`. And a pages.json landing at `/` on a
// project repo no longer silences every stray warning: an absolute `_kit` path under the repo
// base in another case, which the `/` landing does not check either, is still warned about,
// with the exit code unchanged. A path under another `/name/` stays silent there: on a custom
// domain it is the owner's other project site (kit-refs-configured-base.test.js).
//
// Run with:
//   node --test tests/pages-site/kit-refs-and-labels-hardening.test.js

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const { main, strayReferences } = require(path.join(ROOT, '.github', 'pages-site', 'lib', 'kit-refs.cjs'));
const siteConfig = require(path.join(ROOT, '.github', 'actions', 'docs-build', 'lib', 'site-config'));

const scratch = [];
test.after(() => scratch.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

function tree(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-harden-'));
  scratch.push(root);
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return root;
}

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

// ---------------------------------------------------------------- file-name label extension

test('a file-name label escapes its extension, not only its stem', () => {
  const stage = tree({ 'x.<img onerror=1>': 'no heading\n', 'a&b.<i>': 'no heading\n' });
  const items = siteConfig.sidebarItems({ sidebar: [] }, ['a&b.<i>', 'x.<img onerror=1>'], stage, {});
  for (const { text } of items) assert.doesNotMatch(text, /[<>]/, `unescaped markup in ${text}`);
  assert.deepEqual(items.map((i) => i.text), ['a&#38;b.&#60;i&#62;', 'x.&#60;img onerror=1&#62;']);
});

test('an .md label is unchanged by escaping its extension', () => {
  const stage = tree({ 'w.md': 'no heading\n' });
  assert.deepEqual(siteConfig.sidebarItems({ sidebar: [] }, ['w.md'], stage, {}).map((i) => i.text), ['w.md']);
});

// ---------------------------------------------------------------- a '/' landing on a project repo

const KIT = { '_kit/tokens.css': '', 'guide/_kit/x.css': '' };
const landingAtRoot = () => path.join(tree({ 'pages.json': JSON.stringify({ base: '/docs/' }) }), 'pages.json');

test('a / landing on a project repo still warns about a _kit path it does not check', () => {
  const site = tree({ ...KIT, 'index.html': '<link href="/New-Name/_kit/tokens.css">' });
  const res = run(['--repo', 'skathio/new-name', '--pages-json', landingAtRoot(), site]);
  assert.equal(res.status, 0, res.err);
  assert.match(res.err, /^::warning::pages-site: index\.html: \/New-Name\/_kit\/tokens\.css differs in case from the Pages base \/new-name\/ .*not checked/m);
});

test('a / landing does not warn about paths it checks, ones under the repo base, or another site\'s', () => {
  const site = tree({ ...KIT, 'Guide/_kit/x.css': '', 'index.html': '<link href="/_kit/tokens.css"><link href="/Guide/_kit/x.css"><link href="/new-name/_kit/tokens.css"><link href="/hashira/_kit/a.css">' });
  const res0 = run(['--repo', 'skathio/guide', '--pages-json', landingAtRoot(), site]);
  assert.doesNotMatch(res0.err, /::warning::/, 'a folder the site holds, in the repo base\'s other case, is checked');
  const res = run(['--repo', 'skathio/new-name', '--pages-json', landingAtRoot(), site]);
  assert.doesNotMatch(res.err, /::warning::/);
});

test('the / landing warning never changes the exit code', () => {
  const ok = tree({ ...KIT, 'index.html': '<link href="/NEW-NAME/_kit/tokens.css">' });
  assert.equal(run(['--repo', 'skathio/new-name', '--pages-json', landingAtRoot(), ok]).status, 0);
  const broken = tree({ ...KIT, 'index.html': '<link href="/NEW-NAME/_kit/tokens.css"><script src="/_kit/gone.js"></script>' });
  const res = run(['--repo', 'skathio/new-name', '--pages-json', landingAtRoot(), broken]);
  assert.equal(res.status, 1);
  assert.match(res.err, /::warning::pages-site: index\.html: \/NEW-NAME\/_kit\/tokens\.css differs in case/);
  assert.match(res.err, /::error::pages-site: index\.html: \/_kit\/gone\.js names no kit file/);
});

test('strayReferences with a / landing lists the repo base in another case when the landing does not check it', () => {
  const site = tree(KIT);
  const html = '<link href="/New-Name/_kit/a.css"><link href="/old/_kit/a.css"><link href="/guide/_kit/x.css"><link href="/_kit/tokens.css"><link href="/new-name/_kit/b.css">';
  assert.deepEqual(strayReferences(html, '/new-name/', '/', site), ['/New-Name/_kit/a.css']);
  assert.deepEqual(strayReferences(html, '/guide/', '/', tree({ ...KIT, 'Guide/x': '' })), [], 'checked through the site\'s own Guide folder');
  assert.deepEqual(strayReferences(html, '/', '/', site), [], 'an owner.github.io site has no stray paths');
});
