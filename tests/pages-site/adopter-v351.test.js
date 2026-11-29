// The user's rules for the v3.5.1 patch, from the v3.5.0 adopters' findings:
//
// - pages-site.yml treats an empty `source` (what `${{ inputs.source }}` gives under
//   workflow_call) as the default, main, in both the `check` job's plan and the `source` job's
//   pick, and still refuses any other value.
// - docs/flows/pages.md's latest-release recovery example no longer passes a bare
//   `source: ${{ inputs.source }}`.
// - tokens.css: the hover rule for slotted extra nav links sets text-decoration, and
//   slot="fallback" links get a kit colour.
// - kit-refs does not pass silently when the repo name, or its case, differs from the base the
//   site's pages use.
// - In pages-build.yml runs, the kit check's log lines are not labelled 'pages-site:'.
// - CHANGELOG.md has a dated 3.5.1 section that notes the pre-definition flex/gap layout and the
//   hover behaviour, with advice for pages that space or underline nav links themselves.
// - CLAUDE.md's layout lists pages-build.yml.
// - A patch stays backward compatible for @v3 callers: no input added, removed or retyped, and
//   no default changed, in pages-site.yml or pages-build.yml.
//
// Left to the builder, so not tested here: whether the sidebar fix limits the wrap to links or
// breaks at dots (the observable result needs a real docs build in a browser, which
// tests/site-kit/kit-docs-fixes.test.js drives), whether slot="brand" is hidden inline-safe or
// the page-side rule is documented, whether kit-refs uses a configured base or fails when it
// finds no kit reference, and the wording of every message and note.
//
// Run with:
//   node --test tests/pages-site/adopter-v351.test.js

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (...parts) => fs.readFileSync(path.join(ROOT, ...parts), 'utf8');
const { main: kitRefsMain } = require(path.join(ROOT, '.github', 'pages-site', 'lib', 'kit-refs.cjs'));

const scratch = [];
function scratchDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  scratch.push(dir);
  return dir;
}
test.after(() => scratch.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

// PyYAML, as the shape lints use, so `on:` and block scalars read the way GitHub reads them.
function workflow(name) {
  const text = read('.github', 'workflows', name);
  const res = spawnSync('python3', ['-c', 'import json,sys,yaml; json.dump(yaml.safe_load(sys.stdin), sys.stdout)'],
    { input: text, encoding: 'utf8' });
  assert.equal(res.status, 0, `PyYAML could not read ${name}: ${res.stderr}`);
  return JSON.parse(res.stdout);
}

function stepById(wf, job, id) {
  const step = wf.jobs[job].steps.find((s) => s.id === id);
  assert.ok(step, `${job} has no step with id ${id}`);
  return step;
}

// Runs a step's script the way a runner does, with GITHUB_OUTPUT and GITHUB_STEP_SUMMARY files.
function runScript(script, env, cwd) {
  const dir = scratchDir('v351-step-');
  const files = { GITHUB_OUTPUT: path.join(dir, 'out'), GITHUB_STEP_SUMMARY: path.join(dir, 'summary') };
  Object.values(files).forEach((f) => fs.writeFileSync(f, ''));
  const res = spawnSync('bash', ['-e', '-c', script], { cwd, env: { PATH: process.env.PATH, HOME: os.homedir(), ...files, ...env }, encoding: 'utf8' });
  return { ...res, log: `${res.stdout}${res.stderr}`, output: fs.readFileSync(files.GITHUB_OUTPUT, 'utf8') };
}

// ---------------------------------------------------------------- empty source is the default

const PLAN_ENV = { REF: 'refs/heads/main', EVENT: 'workflow_dispatch', DEPLOY: 'true', RELEASED: 'false',
  PREBUILT: 'false', APPROVAL: 'environment', RETENTION: '1', COVERAGE_PATH: '', COVERAGE_ARTIFACT: 'coverage', ARTIFACT: 'github-pages' };

const pagesSite = workflow('pages-site.yml');
const plan = (source) => runScript(stepById(pagesSite, 'check', 'plan').run, { ...PLAN_ENV, SOURCE: source }, ROOT);

test('check accepts an empty source, as it accepts main and latest-release', () => {
  for (const source of ['', 'main', 'latest-release']) {
    const res = plan(source);
    assert.equal(res.status, 0, `source '${source}' was refused:\n${res.log}`);
  }
});

test('check still refuses a source that is neither empty, main nor latest-release', () => {
  for (const source of ['bogus', 'Main', 'latest']) {
    const res = plan(source);
    assert.notEqual(res.status, 0, `source '${source}' was accepted`);
    assert.match(res.log, /::error::pages-site: /);
  }
});

// A repo whose release tag is on an older commit than HEAD, so main and latest-release differ.
function taggedRepo() {
  const dir = scratchDir('v351-repo-');
  const git = (...args) => {
    const res = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.org', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' });
    assert.equal(res.status, 0, `git ${args.join(' ')}: ${res.stderr}`);
    return res.stdout.trim();
  };
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'one');
  git('tag', 'v1.0.0');
  git('commit', '-q', '--allow-empty', '-m', 'two');
  return { dir, head: git('rev-parse', 'HEAD'), tagged: git('rev-parse', 'v1.0.0') };
}

const pick = (repo, source) => runScript(stepById(pagesSite, 'source', 'pick').run,
  { SOURCE: source, DEPLOY: 'true', SHA: repo.head, REF_NAME: 'main' }, repo.dir);

test('source builds the run\'s own commit for an empty source, as for main, not the release tag', () => {
  const repo = taggedRepo();
  for (const source of ['', 'main']) {
    const res = pick(repo, source);
    assert.equal(res.status, 0, `source '${source}' was refused:\n${res.log}`);
    assert.match(res.output, new RegExp(`^sha=${repo.head}$`, 'm'));
    assert.doesNotMatch(res.output, new RegExp(repo.tagged));
  }
});

test('source still refuses a source that is neither empty, main nor latest-release', () => {
  const res = pick(taggedRepo(), 'bogus');
  assert.notEqual(res.status, 0, 'source bogus was accepted');
  assert.match(res.log, /::error::pages-site: /);
  assert.doesNotMatch(res.output, /^sha=/m);
});

// ---------------------------------------------------------------- the recovery example

test('the latest-release recovery example in docs/flows/pages.md does not pass a bare inputs.source', () => {
  const blocks = [...read('docs', 'flows', 'pages.md').matchAll(/```ya?ml\n([\s\S]*?)```/g)].map((m) => m[1]);
  const recovery = blocks.filter((b) => /latest-release/.test(b) && /\bsource:\s*\$\{\{\s*inputs\.source\b/.test(b));
  assert.ok(recovery.length >= 1, 'no example passes source from the caller\'s inputs.source any more');
  for (const block of recovery) assert.doesNotMatch(block, /\bsource:\s*\$\{\{\s*inputs\.source\s*\}\}/);
});

// ---------------------------------------------------------------- tokens.css nav link rules

// Every rule in a stylesheet as { selectors, decls }, @media blocks included (comments removed).
function cssRules(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body]) => ({
    selectors: sel.trim().split(/,(?![^()]*\))/).map((s) => s.trim()),
    decls: Object.fromEntries(body.split(';').map((d) => d.split(':')).filter((d) => d.length > 1)
      .map(([prop, ...value]) => [prop.trim().toLowerCase(), value.join(':').trim()])),
  }));
}

const tokens = cssRules(read('.github', 'actions', 'site-kit', 'kit', 'tokens.css'));
const isSlottedExtraHover = (s) => /^site-nav\s*>\s*a\b/.test(s) && /:hover/.test(s) && /:not\(\[slot\]\)/.test(s);
const isFallback = (s) => /^site-nav\b/.test(s) && /\[slot=["']?fallback["']?\]/.test(s);

test('the kit\'s hover rule for slotted extra nav links sets text-decoration, so a page a:hover underline does not win', () => {
  const hover = tokens.filter((r) => r.selectors.some(isSlottedExtraHover));
  assert.ok(hover.length >= 1, 'tokens.css has no hover rule for site-nav > a without a slot');
  assert.ok(hover.some((r) => r.decls['text-decoration'] === 'none'), 'no slotted-extra hover rule sets text-decoration: none');
});

test('slot="fallback" nav links get a kit colour from tokens.css', () => {
  const fallback = tokens.filter((r) => r.selectors.some(isFallback) && r.decls.color);
  assert.ok(fallback.length >= 1, 'no tokens.css rule gives site-nav [slot=fallback] links a colour');
  assert.ok(fallback.some((r) => /var\(--[\w-]+\)/.test(r.decls.color)), 'the fallback colour is not one of the kit\'s tokens');
});

// ---------------------------------------------------------------- kit-refs

function kitSite(pages) {
  const root = scratchDir('v351-site-');
  fs.mkdirSync(path.join(root, '_kit'));
  ['tokens.css', 'theme.js', 'site-nav.js'].forEach((f) => fs.writeFileSync(path.join(root, '_kit', f), ''));
  for (const [rel, html] of Object.entries(pages)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), html);
  }
  return root;
}

function kitRefs(args) {
  const caught = { out: '', err: '' };
  const [out, err] = [process.stdout.write, process.stderr.write];
  process.stdout.write = (chunk) => { caught.out += chunk; return true; };
  process.stderr.write = (chunk) => { caught.err += chunk; return true; };
  try {
    return { status: kitRefsMain(args), ...caught };
  } finally {
    [process.stdout.write, process.stderr.write] = [out, err];
  }
}

test('kit-refs does not pass silently when the pages use a base that differs from the repo name or its case', () => {
  for (const base of ['/Hashira/', '/old-name/']) {
    const root = kitSite({ 'index.html': `<link href="${base}_kit/tokens.css"><script src="${base}_kit/gone.js"></script>` });
    const res = kitRefs(['--repo', 'skathio/hashira', root]);
    assert.ok(res.status !== 0 || res.err.trim() !== '', `base ${base}: exit 0 with nothing reported (${res.out.trim()})`);
  }
});

test('kit-refs still passes a site whose pages load existing kit files', () => {
  const res = kitRefs(['--repo', 'skathio/hashira', kitSite({ 'index.html': '<link href="_kit/tokens.css">', 'a/index.html': '<script src="/hashira/_kit/theme.js"></script>' })]);
  assert.equal(res.status, 0, res.err);
  assert.doesNotMatch(res.err, /::error::/);
});

// ---------------------------------------------------------------- the log label in pages-build runs

// Runs a workflow's kit check step from a folder whose .hashira is this checkout, on `site`.
function kitStep(file, site) {
  const wf = workflow(file);
  const step = Object.values(wf.jobs).flatMap((j) => j.steps ?? []).find((s) => /kit-refs\.cjs/.test(s.run ?? ''));
  assert.ok(step, `${file} has no step that runs kit-refs.cjs`);
  const env = Object.fromEntries(Object.entries(step.env ?? {}).map(([k, v]) => [k,
    String(v).replace(/\$\{\{\s*steps\.site\.outputs\.output\s*\}\}/g, site)]));
  const unresolved = Object.entries(env).filter(([, v]) => v.includes('${{'));
  assert.deepEqual(unresolved, [], 'the kit check step uses an expression this test cannot supply');
  const cwd = scratchDir('v351-runner-');
  fs.symlinkSync(ROOT, path.join(cwd, '.hashira'));
  return runScript(step.run, { GITHUB_REPOSITORY: 'skathio/hashira', ...env }, cwd);
}

test('pages-build.yml\'s kit check labels its lines pages-build:, not pages-site:, on success and on failure', () => {
  const good = kitStep('pages-build.yml', kitSite({ 'index.html': '<link href="_kit/tokens.css">' }));
  assert.equal(good.status, 0, good.log);
  const bad = kitStep('pages-build.yml', kitSite({ 'index.html': '<script src="_kit/gone.js"></script>' }));
  assert.notEqual(bad.status, 0, bad.log);
  for (const res of [good, bad]) {
    assert.doesNotMatch(res.log, /pages-site:/);
    assert.match(res.log, /pages-build:/);
  }
});

test('pages-site.yml\'s kit check still labels its lines pages-site:', () => {
  const res = kitStep('pages-site.yml', kitSite({ 'index.html': '<script src="_kit/gone.js"></script>' }));
  assert.notEqual(res.status, 0, res.log);
  assert.match(res.log, /::error::pages-site: /);
});

// ---------------------------------------------------------------- CHANGELOG and CLAUDE.md

function changelogSection(version) {
  const text = read('CHANGELOG.md');
  const heads = [...text.matchAll(/^## \[([^\]]+)\][^\n]*$/gm)];
  const at = heads.findIndex((m) => m[1] === version);
  assert.ok(at !== -1, `CHANGELOG.md has no ## [${version}] section`);
  return { heading: heads[at][0], first: at === 0, body: text.slice(heads[at].index, heads[at + 1]?.index ?? text.length) };
}

test('CHANGELOG.md has a dated 3.5.1 section above 3.5.0', () => {
  const section = changelogSection('3.5.1');
  assert.match(section.heading, /^## \[3\.5\.1\] - \d{4}-\d{2}-\d{2}$/);
  assert.ok(section.first, '3.5.1 is not the newest section');
});

test('the 3.5.1 notes cover the pre-definition flex/gap layout and the hover behaviour, with migration advice', () => {
  const { body } = changelogSection('3.5.1');
  assert.match(body, /flex/i);
  assert.match(body, /\bgap\b/i);
  assert.match(body, /hover/i);
  assert.match(body, /text-decoration|underline/i);
  assert.match(body, /margin|spac/i, 'no advice for pages that space their nav links themselves');
  assert.match(body, /underline/i, 'no advice for pages that underline their nav links themselves');
});

test('CLAUDE.md\'s layout lists pages-build.yml', () => {
  const layout = read('CLAUDE.md').split(/^## /m).find((s) => s.startsWith('Layout'));
  assert.ok(layout, 'CLAUDE.md has no ## Layout section');
  assert.match(layout, /pages-build\.yml/);
});

// ---------------------------------------------------------------- backward compatibility

// v3.5.0's inputs as [type, default]: a patch adds, removes, retypes and re-defaults none of them.
const BUILD_INPUTS = {
  site_dir: ['string', 'site'], site_build_command: ['string', ''], site_output: ['string', ''], docs: ['boolean', true],
  docs_pre_build_command: ['string', ''], node_version: ['string', '24'], dotnet_version: ['string', ''],
  install_command: ['string', ''], test_command: ['string', ''], coverage_path: ['string', ''],
  coverage_artifact_name: ['string', 'coverage'], artifact_name: ['string', 'github-pages'],
  artifact_retention_days: ['number', 1], scan_disable: ['string', 'codeql,dependency-review,actionlint'],
  scan_fail_on_findings: ['boolean', true],
};
const SITE_INPUTS = { ...BUILD_INPUTS, released: ['boolean', false], deploy: ['boolean', true], prebuilt: ['boolean', false],
  approval: ['string', 'environment'], source: ['string', 'main'] };

function callInputs(file) {
  const wf = workflow(file);
  const inputs = (wf.on ?? wf.true).workflow_call.inputs;
  return Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, [v.type, v.default]]));
}

test('pages-site.yml and pages-build.yml keep v3.5.0\'s inputs, types and defaults', () => {
  assert.deepEqual(callInputs('pages-site.yml'), SITE_INPUTS);
  assert.deepEqual(callInputs('pages-build.yml'), BUILD_INPUTS);
});
