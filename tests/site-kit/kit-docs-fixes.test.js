// The user's rules for the kit and docs fixes reported by the v3.4.0 adopters, checked in a real
// headless Chrome, because vertical centring, :not(:defined), ::slotted against page rules,
// clipped labels and a header that fits only exist in a browser that lays the page out.
//
// - <site-nav> before site-nav.js defines it: its slot="fallback" children sit vertically centred
//   in the reserved bar, where the defined bar's brand sits, so they do not jump when the kit
//   renders (at 390 and 1280).
// - tokens.css hides a slot="brand" child until the element is defined, so a page without the
//   script does not show the name twice; the fallback still shows, and the brand shows once
//   the element is defined.
// - A slotted <a> extra keeps the kit's link colour and hover colour on a page whose own
//   a{color:inherit} and a:hover rules would outrank ::slotted(a), or docs/flows/pages.md says
//   that page rules win over the slotted links' colour (the request lets the kit fix it or
//   document it).
// - docs-build's sidebar wraps a long unbreakable page label, as at level 2 and at the 3-level
//   and 60-character limits, instead of clipping it, at 390, 1024 and 1440; and a dotted group
//   or page label (a namespace) wraps at its dots, not mid-word, as a v3.5.0 adopter's did.
// - The docs header folds the nav entries on the measured width rather than whenever there are
//   more than 2: with 3 short entries at 1280 each shows on its own in the bar, and with 8
//   entries at 768 and 1024 the header still fits and holds every entry.
// - _self-ci.yml runs this file.
//
// The kit cases serve pages that load the kit from .github/actions/site-kit/kit. The docs cases
// run docs-build's action.yml steps with bash the way a runner does, against fixture repos in a
// temporary folder (the first build installs VitePress from the action's lockfile, so it needs
// network access once). Chrome is driven over the DevTools protocol on a pipe and found through
// CHROME_BIN, then google-chrome, chromium or a Playwright download.
//
// Left to the builder, so not tested here: how a folded docs nav looks and what it is labelled,
// whether group labels wrap as page labels do, whether the slotted colour is fixed in the kit
// or documented, and the wording of that note.
//
// Run with:
//   node --test tests/site-kit/kit-docs-fixes.test.js

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const REPO = path.resolve(__dirname, '..', '..');
const KIT_DIR = path.join(REPO, '.github', 'actions', 'site-kit', 'kit');
const DOCS_ACTION = path.join(REPO, '.github', 'actions', 'docs-build');
const PAGES_MD = path.join(REPO, 'docs', 'flows', 'pages.md');
const PHONE = 390;
const DESKTOP = 1280;
const HEIGHT = 900;
const CENTRE_SLACK = 2;
const WAIT_STEPS = 200;
const WAIT_STEP_MS = 50;
const BUILD_TIMEOUT = 600_000;
const FAKE_SHA = 'e'.repeat(40);

const temps = [];
function tempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// ---------------------------------------------------------------- Chrome over the DevTools protocol

const PATH_NAMES = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];
const PLAYWRIGHT_BINS = [['chromium_headless_shell-', 'chrome-headless-shell-linux64', 'chrome-headless-shell'],
  ['chromium-', 'chrome-linux64', 'chrome'], ['chromium-', 'chrome-linux', 'chrome']];

function playwrightChrome() {
  const cache = path.join(os.homedir(), '.cache', 'ms-playwright');
  const dirs = fs.existsSync(cache) ? fs.readdirSync(cache).sort().reverse() : [];
  return PLAYWRIGHT_BINS.flatMap(([prefix, sub, bin]) => dirs.filter((d) => d.startsWith(prefix)).map((d) => path.join(cache, d, sub, bin)))
    .find((p) => fs.existsSync(p)) ?? null;
}

function findChrome() {
  if (process.env.CHROME_BIN && fs.existsSync(process.env.CHROME_BIN)) return process.env.CHROME_BIN;
  const found = PATH_NAMES.map((n) => spawnSync('sh', ['-c', 'command -v "$1"', 'sh', n], { encoding: 'utf8' }))
    .find((r) => r.status === 0);
  return found ? found.stdout.trim() : playwrightChrome();
}

class Browser {
  constructor(bin) {
    const args = ['--headless=new', '--remote-debugging-pipe', '--no-sandbox', '--disable-gpu', '--no-first-run',
      '--no-default-browser-check', '--hide-scrollbars', `--user-data-dir=${tempDir('kit-fixes-chrome-')}`];
    // Its own process group, so close() can stop Chrome's helper processes along with it.
    this.proc = spawn(bin, args, { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], detached: true });
    Object.assign(this, { nextId: 1, pending: new Map(), buffer: '' });
    this.proc.stdio[4].on('data', (chunk) => this.receive(chunk));
    this.proc.on('exit', () => this.pending.forEach(({ reject }) => reject(new Error('Chrome exited'))));
  }

  receive(chunk) {
    const parts = (this.buffer + chunk.toString('utf8')).split('\0');
    this.buffer = parts.pop();
    for (const message of parts.map((raw) => JSON.parse(raw))) {
      const waiter = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (waiter && message.error) waiter.reject(new Error(`${waiter.method}: ${message.error.message}`));
      else if (waiter) waiter.resolve(message.result);
    }
  }

  send(method, params = {}, sessionId = undefined) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.proc.stdio[3].write(`${JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })}\0`);
    });
  }

  // Asks Chrome to shut down, and kills the whole process group if it has not exited a few
  // seconds later, so nothing still writes into the profile folder when it is removed.
  close() {
    if (this.proc.exitCode !== null || this.proc.signalCode !== null) return Promise.resolve();
    return new Promise((resolve) => {
      const kill = setTimeout(() => {
        try { process.kill(-this.proc.pid, 'SIGKILL'); } catch { this.proc.kill('SIGKILL'); }
      }, 5000);
      this.proc.once('exit', () => {
        clearTimeout(kill);
        try { process.kill(-this.proc.pid, 'SIGKILL'); } catch { /* the group is gone already */ }
        resolve();
      });
      this.send('Browser.close').catch(() => {});
    });
  }
}

const state = { browser: null, error: null };

// A page in a browser context of its own (no shared theme in localStorage), in light mode.
async function openPage(url, width) {
  assert.ok(state.browser, state.error ?? 'Chrome did not start');
  const { browserContextId } = await state.browser.send('Target.createBrowserContext');
  const { targetId } = await state.browser.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await state.browser.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => state.browser.send(method, params, sessionId);
  const evaluate = async (expression) => {
    const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw new Error(`page error: ${res.exceptionDetails.exception?.description ?? res.exceptionDetails.text}`);
    return res.result.value;
  };
  const settle = () => evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');
  const waitFor = async (expression, what) => {
    for (let i = 0; i < WAIT_STEPS; i++) {
      if (await evaluate(`!!(${expression})`)) return;
      await pause(WAIT_STEP_MS);
    }
    assert.fail(`timed out waiting for ${what}`);
  };
  const resize = async (w) => {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: HEIGHT, deviceScaleFactor: 1, mobile: false });
    await settle();
  };
  const hover = async (x, y) => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await settle();
  };
  await send('Emulation.setDeviceMetricsOverride', { width, height: HEIGHT, deviceScaleFactor: 1, mobile: false });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
  await send('Page.navigate', { url });
  await waitFor(`location.href === ${JSON.stringify(url)} && document.readyState === 'complete'`, `${url} to load`);
  await settle();
  return { evaluate, settle, waitFor, resize, hover, close: () => state.browser.send('Target.disposeBrowserContext', { browserContextId }) };
}

async function withPage(url, width, fn) {
  const page = await openPage(url, width);
  try {
    return await fn(page);
  } finally {
    await page.close();
  }
}

// ---------------------------------------------------------------- serving the pages

const site = { dir: null, server: null, origin: null };
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json' };

function serve(req, res) {
  const rel = path.normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname));
  const base = path.join(site.dir, rel);
  const tries = rel.endsWith(path.sep) ? [path.join(base, 'index.html')] : [base, `${base}.html`, path.join(base, 'index.html')];
  const found = tries.find((f) => f.startsWith(site.dir) && fs.existsSync(f) && fs.statSync(f).isFile());
  res.writeHead(found ? 200 : 404, found ? { 'content-type': TYPES[path.extname(found)] ?? 'application/octet-stream' } : {});
  res.end(found ? fs.readFileSync(found) : undefined);
}

test.before(async () => {
  site.dir = tempDir('kit-fixes-pages-');
  fs.cpSync(KIT_DIR, path.join(site.dir, '_kit'), { recursive: true });
  site.server = http.createServer(serve);
  await new Promise((resolve) => { site.server.listen(0, '127.0.0.1', resolve); });
  site.origin = `http://127.0.0.1:${site.server.address().port}`;
  const bin = findChrome();
  if (!bin) {
    state.error = 'no Chrome found: set CHROME_BIN, or install google-chrome or chromium';
    return;
  }
  state.browser = new Browser(bin);
  await state.browser.send('Browser.getVersion');
});

test.after(async () => {
  if (state.browser) await state.browser.close();
  if (site.server) site.server.close();
  // A temp folder left behind is not a test failure: report it and go on.
  const left = temps.filter((dir) => !removeDir(dir));
  if (left.length) console.warn(`kit-docs-fixes: could not remove ${left.join(', ')}`);
});

function removeDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- kit pages

const NAV3 = [{ label: 'Flows', href: '#flows' }, { label: 'Security', href: '#security' }, { label: 'Catalog', href: '#catalog' }];
const KIT_CONFIG = { name: 'Octo', docs: 'docs/', nav: NAV3, home_link: { label: '← octo', href: 'https://octo.example/' } };
const FALLBACK = '<a slot="fallback" id="fb" href="/">Octo</a>';
const BRAND = '<span slot="brand" id="own-brand">Octo <small>v3</small></span>';
const EXTRA = '<a id="extra" href="https://github.com/octo/site">GitHub</a>';
// The page rules an adopter's landing had: they outrank the shadow DOM's ::slotted(a).
const PAGE_LINK_RULES = '<style>a{color:inherit;text-decoration:none}a:hover{color:inherit}</style>';

let pageCount = 0;

// Writes a landing page with a <site-nav> and returns its URL. `kit: false` leaves site-nav.js
// out, so the element stays undefined until defineNav loads it.
function kitPage({ children = '', head = '', kit = true } = {}) {
  const rel = `k${++pageCount}/index.html`;
  const json = JSON.stringify(KIT_CONFIG).replace(/</g, '\\u003c');
  const nav = `<site-nav><script type="application/json">${json}</script>${children}</site-nav>`;
  const script = kit ? '<script src="/_kit/site-nav.js"></script>' : '';
  fs.mkdirSync(path.dirname(path.join(site.dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(site.dir, rel), `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="/_kit/tokens.css"><script src="/_kit/theme.js"></script>${head}</head>
<body style="margin:0">${nav}<main><p>Body</p></main>${script}</body></html>`);
  return `${site.origin}/${rel.replace(/index\.html$/, '')}`;
}

async function defineNav(page) {
  await page.evaluate(`new Promise((resolve) => {
    const s = document.createElement('script'); s.src = '/_kit/site-nav.js'; s.onload = () => resolve(true);
    document.body.appendChild(s);
  })`);
  await page.waitFor('document.querySelector("site-nav").hasAttribute("ready")', 'site-nav to be ready');
  await page.settle();
}

// The vertical centre of a node, measured from the top of the <site-nav> host.
const centreIn = (node) => `(() => {
  const host = document.querySelector('site-nav').getBoundingClientRect();
  const r = (${node}).getBoundingClientRect();
  return { rel: r.top + r.height / 2 - host.top, hostMiddle: host.height / 2 };
})()`;

const rendered = (id) => `(() => { const n = document.getElementById(${JSON.stringify(id)});
  return n.getClientRects().length > 0 && getComputedStyle(n).visibility !== 'hidden'; })()`;

for (const width of [PHONE, DESKTOP]) {
  test(`at ${width}px slot="fallback" children are vertically centred before site-nav is defined, where the defined brand sits`, async () => {
    await withPage(kitPage({ children: FALLBACK, kit: false }), width, async (page) => {
      const before = await page.evaluate(centreIn('document.getElementById("fb")'));
      await defineNav(page);
      const after = await page.evaluate(centreIn('document.querySelector("site-nav").shadowRoot.querySelector(\'[part~="brand"]\')'));
      assert.ok(Math.abs(before.rel - before.hostMiddle) <= CENTRE_SLACK,
        `the fallback's centre is ${before.rel.toFixed(1)}px down a bar whose middle is ${before.hostMiddle.toFixed(1)}px`);
      assert.ok(Math.abs(before.rel - after.rel) <= CENTRE_SLACK,
        `the fallback's centre (${before.rel.toFixed(1)}px) jumps to the defined brand's (${after.rel.toFixed(1)}px)`);
    });
  });
}

test('a slot="brand" child is hidden until site-nav is defined, the fallback shows, and the brand shows once defined', async () => {
  await withPage(kitPage({ children: BRAND + FALLBACK, kit: false }), DESKTOP, async (page) => {
    assert.equal(await page.evaluate(rendered('own-brand')), false, 'the slot="brand" child renders before site-nav is defined');
    assert.equal(await page.evaluate(rendered('fb')), true, 'the fallback child is not shown before site-nav is defined');
    await defineNav(page);
    assert.equal(await page.evaluate(rendered('own-brand')), true, 'the slot="brand" child does not render once site-nav is defined');
  });
});

// docs/flows/pages.md has a paragraph about the slotted extras that names a page `a` rule.
function documentsPageLinkRules() {
  const paragraphs = fs.readFileSync(PAGES_MD, 'utf8').split(/\n\s*\n/);
  return paragraphs.some((p) => /slot|extras?\b/i.test(p) && /`a\s*\{|`a:hover|`a`/.test(p));
}

// Colour at rest and on hover of the first built-in nav link and of the slotted extra.
async function linkColours(page) {
  const link = 'document.querySelector("site-nav").shadowRoot.querySelector(\'[part~="link"]\')';
  const extra = 'document.getElementById("extra")';
  const colour = (sel) => page.evaluate(`getComputedStyle(${sel}).color`);
  const hovered = async (sel) => {
    const at = await page.evaluate(`(() => { const r = (${sel}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await page.hover(at.x, at.y);
    const c = await colour(sel);
    await page.hover(1, HEIGHT - 1);
    return c;
  };
  return { rest: [await colour(link), await colour(extra)], hover: [await hovered(link), await hovered(extra)] };
}

test('page a{} and a:hover rules do not change a slotted extra\'s colour, or docs/flows/pages.md says they do', async () => {
  const m = await withPage(kitPage({ children: EXTRA, head: PAGE_LINK_RULES }), DESKTOP, linkColours);
  const kept = m.rest[0] === m.rest[1] && m.hover[0] === m.hover[1];
  assert.ok(kept || documentsPageLinkRules(),
    `under page a{} rules the extra is ${m.rest[1]} (hover ${m.hover[1]}), built-in links ${m.rest[0]} (hover ${m.hover[0]}), and pages.md does not say page rules win`);
});

// A landing's own link rules that underline on hover and recolour every link.
const PAGE_UNDERLINE_RULES = '<style>a{color:red}a:hover{color:red;text-decoration:underline}</style>';

// A link's colour and text-decoration line at rest and under the pointer.
async function linkLook(page, sel) {
  const look = () => page.evaluate(`(() => { const s = getComputedStyle(${sel}); return [s.color, s.textDecorationLine]; })()`);
  const rest = await look();
  const at = await page.evaluate(`(() => { const r = (${sel}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await page.hover(at.x, at.y);
  const hover = await look();
  await page.hover(1, HEIGHT - 1);
  return { rest, hover };
}

test('a page a:hover underline does not reach a slotted extra, and slot="fallback" links take the brand colours', async () => {
  await withPage(kitPage({ children: EXTRA, head: PAGE_UNDERLINE_RULES }), DESKTOP, async (page) => {
    const extra = await linkLook(page, 'document.getElementById("extra")');
    assert.equal(extra.hover[1], 'none', 'the page\'s a:hover underline shows on the slotted extra');
    assert.notEqual(extra.hover[0], 'rgb(255, 0, 0)', 'the page\'s a:hover colour wins on the slotted extra');
  });
  await withPage(kitPage({ children: FALLBACK, head: PAGE_UNDERLINE_RULES, kit: false }), DESKTOP, async (page) => {
    const tokens = await page.evaluate(`(() => { const p = document.createElement('p'); document.body.append(p);
      const c = (v) => { p.style.color = v; return getComputedStyle(p).color; }; return [c('var(--ink)'), c('var(--accent)')]; })()`);
    const fallback = await linkLook(page, 'document.getElementById("fb")');
    assert.deepEqual(fallback.rest, [tokens[0], 'none'], 'the fallback link is not --ink without underline');
    assert.deepEqual(fallback.hover, [tokens[1], 'none'], 'the hovered fallback link is not --accent without underline');
  });
});

// ---------------------------------------------------------------- running docs-build's action.yml

function loadYaml(f) {
  const py = 'import json,sys,yaml; print(json.dumps(yaml.safe_load(open(sys.argv[1], encoding="utf-8"))))';
  const run = spawnSync('python3', ['-c', py, f], { encoding: 'utf8' });
  assert.equal(run.status, 0, `could not read ${f}: ${run.stderr}`);
  return JSON.parse(run.stdout);
}

function lookup(expr, ctx) {
  const [scope, ...keys] = expr.trim().split('.');
  const github = { action_path: DOCS_ACTION, workspace: ctx.workspace, sha: FAKE_SHA, workflow_sha: FAKE_SHA, action_ref: 'v3',
    action_repository: 'skathio/hashira', repository: `octo/${ctx.name}`, repository_owner: 'octo', ref: 'refs/heads/main',
    ref_name: 'main', server_url: 'https://github.com', event_name: 'push' };
  const scopes = { inputs: ctx.inputs, github, runner: { temp: ctx.outer, os: 'Linux' }, steps: ctx.steps, env: {} };
  return keys.reduce((obj, key) => obj?.[key], scopes[scope]) ?? '';
}

const substitute = (text, ctx) => String(text ?? '').replace(/\$\{\{([^}]*)\}\}/g, (_, expr) => lookup(expr, ctx));

// A step's `if:` for the forms a composite action uses; anything else runs while nothing failed.
function stepRuns(step, ctx) {
  const cond = String(step.if ?? '').replace(/^\s*\$\{\{|\}\}\s*$/g, '').trim();
  if (/\balways\(\)/.test(cond)) return true;
  if (/\bfailure\(\)/.test(cond)) return ctx.failed;
  if (ctx.failed) return false;
  const cmp = cond.match(/^([\w.-]+)\s*(==|!=)\s*'([^']*)'$/);
  return !cmp || (String(lookup(cmp[1], ctx)) === cmp[3]) === (cmp[2] === '==');
}

function stepEnv(step, ctx, outputFile) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GITHUB_') && k !== 'NODE_TEST_CONTEXT'));
  return {
    ...env, GITHUB_WORKSPACE: ctx.workspace, GITHUB_ACTION_PATH: DOCS_ACTION, GITHUB_REPOSITORY: `octo/${ctx.name}`,
    GITHUB_REPOSITORY_OWNER: 'octo', GITHUB_SERVER_URL: 'https://github.com', GITHUB_REF: 'refs/heads/main', GITHUB_REF_NAME: 'main',
    GITHUB_SHA: FAKE_SHA, GITHUB_OUTPUT: outputFile, GITHUB_ENV: path.join(ctx.outer, 'env'), GITHUB_STEP_SUMMARY: path.join(ctx.outer, 'summary'),
    RUNNER_TEMP: ctx.outer, CI: 'true', ...Object.fromEntries(Object.entries(step.env ?? {}).map(([k, v]) => [k, substitute(v, ctx)])),
  };
}

function runStep(step, ctx, index) {
  const outputFile = path.join(ctx.outer, `output-${index}`);
  const cwd = path.resolve(ctx.workspace, substitute(step['working-directory'], ctx));
  const run = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', substitute(step.run, ctx)],
    { cwd, env: stepEnv(step, ctx, outputFile), encoding: 'utf8', timeout: BUILD_TIMEOUT });
  const lines = fs.existsSync(outputFile) ? fs.readFileSync(outputFile, 'utf8').split('\n') : [];
  const outputs = Object.fromEntries(lines.map((l) => l.match(/^([\w-]+)=(.*)$/)).filter(Boolean).map((m) => [m[1], m[2]]));
  if (step.id) ctx.steps[step.id] = { outputs };
  return run;
}

// Runs action.yml's `run:` steps in order with every input at its default.
function runAction(workspace, name) {
  const spec = loadYaml(path.join(DOCS_ACTION, 'action.yml'));
  const inputs = Object.fromEntries(Object.entries(spec.inputs ?? {}).map(([k, def]) => [k, def.default ?? '']));
  const ctx = { name, outer: path.dirname(workspace), workspace, inputs, steps: {}, failed: false };
  const result = { status: 0, output: '' };
  for (const [i, step] of (spec.runs?.steps ?? []).filter((s) => s.run).entries()) {
    if (!stepRuns(step, ctx)) continue;
    const run = runStep(step, ctx, i);
    result.output += `${run.stdout ?? ''}${run.stderr ?? ''}${run.error ? `\n${run.error.message}` : ''}`;
    if (run.status !== 0 && !ctx.failed) {
      ctx.failed = true;
      result.status = run.status ?? 1;
    }
  }
  return result;
}

// ---------------------------------------------------------------- docs fixtures

// Long unbreakable page labels: one at level 2, as an adopter's sidebar had, and one of 60
// characters (the label limit) at level 3 (the nesting limit).
const LONG2 = 'SqlServerJobsServiceCollectionExtensions';
const LONG3 = 'ApplicationBuilderHostingEnvironmentServiceCollectionHelpers';
const DOTTED_GROUPS = ['SkathIO.Rogue.Compatibility', 'SkathIO.Rogue.Jobs.Postgres'];
const DOTTED_PAGE = 'SkathIO.Rogue.Jobs.PostgresServiceCollectionExtensions';
const SHORT3 = ['A', 'B', 'C'].map((label, i) => ({ label, href: `https://octo.example/s${i}/` }));
const NAV8 = ['Getting started', 'Flows', 'Security', 'Catalog', 'Releases', 'Changelog', 'Contributing', 'Blog']
  .map((label, i) => ({ label, href: `https://octo.example/p${i}/` }));
const DOCS = {
  'docs/getting-started.md': '# Getting started\n',
  'docs/guide.md': '# Guide\n',
  'docs/ext.md': '# Extensions\n',
  'docs/deep.md': '# Deep\n',
};
const FIXTURES = {
  sidebar: { name: 'Octo', sidebar: [{ label: 'Reference', items: [{ file: 'ext.md', label: LONG2 },
    { label: 'Deeper', items: [{ file: 'deep.md', label: LONG3 }] }] }] },
  short3: { name: 'Octo', nav: SHORT3 },
  nav8: { name: 'Octo', nav: NAV8, home_link: { label: '← octo', href: 'https://octo.example/' } },
  // Dotted group and page labels, as a .NET adopter's sidebar has (namespaces as groups).
  // Collapsible, so the caret narrows the group label's box as in that sidebar.
  dotted: { name: 'Octo', sidebar: [{ label: DOTTED_GROUPS[0], collapsed: false, items: [{ file: 'ext.md', label: 'Overview' },
    { label: DOTTED_GROUPS[1], collapsed: false, items: [{ file: 'deep.md', label: DOTTED_PAGE }] }] }] },
};
const builds = {};

function builtDocs(name) {
  if (!builds[name]) {
    const workspace = path.join(tempDir(`kit-fixes-${name}-`), name);
    for (const [rel, body] of Object.entries(DOCS)) {
      fs.mkdirSync(path.dirname(path.join(workspace, rel)), { recursive: true });
      fs.writeFileSync(path.join(workspace, rel), body);
    }
    fs.mkdirSync(path.join(workspace, '.github'), { recursive: true });
    fs.writeFileSync(path.join(workspace, '.github', 'pages.json'), JSON.stringify(FIXTURES[name]));
    spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: workspace });
    const run = runAction(workspace, name);
    const out = path.join(workspace, 'artifacts', 'pages', 'docs');
    if (run.status === 0 && fs.existsSync(out)) fs.cpSync(out, path.join(site.dir, name, 'docs'), { recursive: true });
    builds[name] = { ...run, url: `${site.origin}/${name}/docs/` };
  }
  assert.equal(builds[name].status, 0, `docs-build failed for ${name}:\n${builds[name].output}`);
  return builds[name];
}

// Every sidebar page label that is wider than its own box, and the sidebar's own sideways scroll.
const CLIPPED = `(() => {
  const texts = [...document.querySelectorAll('.VPSidebar .VPSidebarItem.is-link .text')];
  const sidebar = document.querySelector('.VPSidebar');
  return { count: texts.length, clipped: texts.filter((t) => t.scrollWidth > t.clientWidth + 1).map((t) => t.textContent.trim()),
    sidebarScroll: sidebar ? sidebar.scrollWidth - sidebar.clientWidth : null };
})()`;

for (const width of [PHONE, 1024, 1440]) {
  test(`at ${width}px the docs sidebar wraps long unbreakable page labels at levels 2 and 3 instead of clipping them`, async () => {
    const build = builtDocs('sidebar');
    const m = await withPage(`${build.url}guide`, width, (page) => page.evaluate(CLIPPED));
    assert.ok(m.count >= 2, `the sidebar shows ${m.count} page labels`);
    assert.deepEqual(m.clipped, [], `sidebar labels clipped at ${width}px`);
    assert.ok(m.sidebarScroll !== null && m.sidebarScroll <= 1, `the sidebar scrolls sideways by ${m.sidebarScroll}px`);
  });
}

// Every sidebar label (group or page) that wraps inside a dot-separated part that would fit on
// a line of its own, as "SkathIO.Rogue.Compatibi|lity" did; each as the label with | at the break.
const MID_WORD = `(() => {
  const broken = [];
  for (const el of document.querySelectorAll('.VPSidebar .VPSidebarItem .text')) {
    const chars = [];
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      for (let i = 0; i < node.length; i++) {
        const range = document.createRange();
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const r = range.getBoundingClientRect();
        chars.push({ c: node.data[i], top: r.top, width: r.width });
      }
    }
    const box = el.clientWidth;
    const partWidth = (at) => {
      let w = 0;
      for (let i = at; i >= 0 && !/[.\\s]/.test(chars[i].c); i--) w += chars[i].width;
      for (let i = at + 1; i < chars.length && !/[.\\s]/.test(chars[i - 1].c); i++) w += chars[i].width;
      return w;
    };
    for (let i = 1; i < chars.length; i++) {
      const breaks = chars[i].top > chars[i - 1].top + 1;
      if (breaks && !/[.\\s]/.test(chars[i - 1].c) && partWidth(i) <= box) {
        broken.push(chars.map((x, j) => (j === i ? '|' : '') + x.c).join(''));
      }
    }
  }
  return broken;
})()`;

for (const width of [PHONE, 1024, 1440]) {
  test(`at ${width}px the docs sidebar breaks dotted group and page labels at a dot, not inside a part that fits`, async () => {
    const build = builtDocs('dotted');
    const broken = await withPage(`${build.url}guide`, width, (page) => page.evaluate(MID_WORD));
    assert.deepEqual(broken, [], `sidebar labels broken mid-word at ${width}px`);
  });
}

// Each header label: whether it is a link shown on its own in the bar, or only present in the header.
const HEADER = (labels) => `(() => {
  const labels = ${JSON.stringify(labels)};
  const links = [...document.querySelectorAll('header a')];
  const visible = (el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && el.getBoundingClientRect().width > 0;
  const has = (l, keep) => links.some((a) => a.textContent.trim() === l && keep(a));
  return { shown: labels.filter((l) => has(l, visible)), present: labels.filter((l) => has(l, () => true)),
    scroll: document.documentElement.scrollWidth, width: innerWidth };
})()`;

test('with 3 short nav entries at 1280px each shows on its own in the docs header bar', async () => {
  const build = builtDocs('short3');
  const labels = SHORT3.map((e) => e.label);
  const m = await withPage(`${build.url}guide`, DESKTOP, (page) => page.evaluate(HEADER(labels)));
  assert.deepEqual(m.shown, labels, 'nav entries that fit the bar are folded away');
});

test('the docs header folds on its measured width: the 3-entry page still fits once narrowed to 768px', async () => {
  const build = builtDocs('short3');
  const labels = SHORT3.map((e) => e.label);
  await withPage(`${build.url}guide`, DESKTOP, async (page) => {
    await page.resize(768);
    const m = await page.evaluate(HEADER(labels));
    assert.ok(m.scroll <= m.width, `scrollWidth ${m.scroll} > ${m.width} after narrowing to 768px`);
    assert.deepEqual(m.present, labels, 'a nav entry left the header');
  });
});

for (const width of [768, 1024]) {
  test(`with 8 nav entries at ${width}px the docs header fits and still holds every entry`, async () => {
    const build = builtDocs('nav8');
    const labels = NAV8.map((e) => e.label);
    const m = await withPage(`${build.url}guide`, width, (page) => page.evaluate(HEADER(labels)));
    assert.ok(m.scroll <= m.width, `scrollWidth ${m.scroll} > ${m.width}`);
    assert.deepEqual(m.present, labels, 'a nav entry is missing from the header');
  });
}

// ---------------------------------------------------------------- CI

test('_self-ci.yml runs this test file', () => {
  const ci = fs.readFileSync(path.join(REPO, '.github', 'workflows', '_self-ci.yml'), 'utf8');
  assert.ok(ci.includes('tests/site-kit/kit-docs-fixes.test.js'), '_self-ci.yml does not run tests/site-kit/kit-docs-fixes.test.js');
});
