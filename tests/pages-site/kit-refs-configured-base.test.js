// The kit check uses the base the site is configured with. `.github/pages.json`'s `base` says
// where the docs are served, and the landing, which holds `_kit/`, is the folder above it. When
// that differs from the repo's name, or its case, the pages' absolute `_kit` paths name the
// configured base, so they are checked like the ones under `/<repo>/`: a broken one fails the
// build instead of passing with a warning.
//
// Run with:
//   node --test tests/pages-site/kit-refs-configured-base.test.js

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const { inspect, main } = require(path.join(ROOT, '.github', 'pages-site', 'lib', 'kit-refs.cjs'));

const scratch = [];
test.after(() => scratch.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

function tree(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-base-'));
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
const withBase = (base) => pagesJson(JSON.stringify({ base }));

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

test('a broken kit path under the configured base fails, though the repo has another name', () => {
  const res = run(['--repo', 'skathio/new-name', '--pages-json', withBase('/old-name/docs/'),
    site('<link href="/old-name/_kit/tokens.css"><script src="/old-name/_kit/gone.js"></script>')]);
  assert.equal(res.status, 1, res.err);
  assert.match(res.err, /^::error::pages-site: index\.html: \/old-name\/_kit\/gone\.js names no kit file/m);
  assert.doesNotMatch(res.err, /_kit\/tokens\.css/);
  assert.doesNotMatch(res.err, /::warning::/);
});

test('kit paths under the configured base that name kit files pass with no warning, in its case', () => {
  for (const [repo, base, name] of [['skathio/new-name', '/old-name/docs/', 'old-name'], ['skathio/somi', '/Somi/docs/', 'Somi']]) {
    const res = run(['--repo', repo, '--pages-json', withBase(base), site(`<link href="/${name}/_kit/tokens.css">`)]);
    assert.equal(res.status, 0, res.err);
    assert.equal(res.err, '', `${base}: ${res.err}`);
  }
});

test('paths under the repo base are still checked next to a configured base', () => {
  const res = run(['--repo', 'skathio/new-name', '--pages-json', withBase('/old-name/docs/'), site('<script src="/new-name/_kit/gone.js"></script>')]);
  assert.equal(res.status, 1);
  assert.match(res.err, /::error::pages-site: index\.html: \/new-name\/_kit\/gone\.js names no kit file/);
});

test('a path under neither base is warned about, naming both, and one in another case than the configured base is checked', () => {
  const config = withBase('/old-name/docs/');
  const stray = run(['--repo', 'skathio/new-name', '--pages-json', config, site('<script src="/third/_kit/gone.js"></script>')]);
  assert.equal(stray.status, 0);
  assert.match(stray.err, /^::warning::pages-site: index\.html: \/third\/_kit\/gone\.js is not under the Pages base \/new-name\/ or \/old-name\/, so it is not checked/m);
  const cased = run(['--repo', 'skathio/new-name', '--pages-json', config, site('<script src="/Old-Name/_kit/gone.js"></script>')]);
  assert.equal(cased.status, 1);
  assert.match(cased.err, /::warning::pages-site: index\.html: \/Old-Name\/_kit\/gone\.js differs in case from the Pages base \/old-name\//);
  assert.match(cased.err, /::error::pages-site: index\.html: \/Old-Name\/_kit\/gone\.js names no kit file/);
});

test('a docs base at the top (a custom domain) puts the landing at /: /_kit/ is checked, another site\'s path is not', () => {
  const config = withBase('/docs/');
  const broken = run(['--repo', 'skathio/somi', '--pages-json', config, site('<script src="/_kit/gone.js"></script>')]);
  assert.equal(broken.status, 1);
  assert.match(broken.err, /::error::pages-site: index\.html: \/_kit\/gone\.js names no kit file/);
  const fine = run(['--repo', 'skathio/somi', '--pages-json', config, site('<link href="/_kit/tokens.css"><link href="/hashira/_kit/gone.css">')]);
  assert.equal(fine.status, 0, fine.err);
  assert.equal(fine.err, '');
});

test('the base of the landing is the folder above the docs base, at every depth', () => {
  const root = site('<script src="/a/b/_kit/gone.js"></script><script src="/a/_kit/gone.js"></script>');
  const { problems, warnings } = inspect(root, '/repo/', '/a/b/');
  assert.equal(problems.length, 1, problems.join('\n'));
  assert.match(problems[0], /\/a\/b\/_kit\/gone\.js/);
  assert.equal(warnings.length, 1);
  const res = run(['--repo', 'o/repo', '--pages-json', withBase('/a/b/docs/'), root]);
  assert.equal(res.status, 1);
  assert.match(res.err, /::error::pages-site: index\.html: \/a\/b\/_kit\/gone\.js/);
  assert.doesNotMatch(res.err, /::error::[^\n]*\/a\/_kit/);
});

test('with no pages.json, or one with no base, only the repo base is used, as before', () => {
  const html = '<script src="/old-name/_kit/gone.js"></script>';
  const missing = path.join(tree({}), 'pages.json');
  for (const config of [missing, pagesJson('{"name":"x"}'), pagesJson(JSON.stringify({ base: '/new-name/docs/' }))]) {
    const res = run(['--repo', 'skathio/new-name', '--pages-json', config, site(html)]);
    assert.equal(res.status, 0, res.err);
    assert.match(res.err, /^::warning::pages-site: index\.html: \/old-name\/_kit\/gone\.js is not under the Pages base \/new-name\/, so it is not checked/m);
    assert.equal(res.err.match(/::warning::/g).length, 1, res.err);
  }
  const noRepo = run(['--pages-json', withBase('/old-name/docs/'), site(html)]);
  assert.equal(noRepo.status, 1, 'the configured base is used without --repo too');
});

test('a pages.json that cannot be read as an object with a path for base is warned about and not used', () => {
  const html = '<link href="_kit/tokens.css">';
  const dir = tree({});
  const cases = ['{', '[]', 'null', '"/x/docs/"', '{"base":7}', '{"base":""}', '{"base":"x/docs/"}', '{"base":"/x/docs"}',
    '{"base":"/../docs/"}', '{"base":"/a//docs/"}', `{"base":"/${'a'.repeat(99)}/"}`, ' '.repeat(64 * 1024 + 1)];
  for (const config of [...cases.map(pagesJson), dir]) {
    const res = run(['--label', 'pages-build', '--repo', 'skathio/somi', '--pages-json', config, site(html)]);
    assert.equal(res.status, 0, res.err);
    assert.match(res.err, /^::warning::pages-build: kit check: .* gives no base/m);
    assert.doesNotMatch(res.err, /::error::/);
  }
  const longest = run(['--repo', 'skathio/somi', '--pages-json', pagesJson(`{"base":"/${'a'.repeat(98)}/"}`), site(html)]);
  assert.equal(longest.err, '', 'a 100-character base is a base');
});

test('--pages-json with no value, or an empty one, is refused', () => {
  const root = site('<link href="_kit/tokens.css">');
  for (const args of [[root, '--pages-json'], ['--pages-json', '', root]]) {
    const res = run(args);
    assert.equal(res.status, 1);
    assert.match(res.err, /^::error::pages-site: kit check: --pages-json needs a file\.$/m);
  }
});

test('both workflows give the kit check the caller\'s .github/pages.json', () => {
  for (const file of ['pages-site.yml', 'pages-build.yml']) {
    const text = fs.readFileSync(path.join(ROOT, '.github', 'workflows', file), 'utf8');
    const line = text.split('\n').find((l) => /kit-refs\.cjs/.test(l) && /run:/.test(l));
    assert.ok(line, `${file} has no kit check`);
    assert.match(line, /--pages-json \.github\/pages\.json(?:\s|$)/);
  }
});
