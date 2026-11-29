// Checks that a built site's HTML loads only site-kit files that exist. A page that names
// `_kit/<file>` (or `../_kit/<file>` from a sub-page) gets that file from site-kit at build time;
// a typo, or a kit file a later hashira version renamed, would otherwise ship as a page with no
// header or theme and a 404 in the console. pages-site.yml's build runs it after site-kit and
// docs-build, before the upload, so a broken reference stops the deploy.
//
// Relative src and href values with a `_kit` path segment are checked. With `--repo owner/name`,
// so are absolute paths under the path GitHub Pages serves that repo at (`/name/`, or `/` for an
// `owner.github.io` repo), such as `/name/_kit/site-nav.js`. At `/`, only a path into `/_kit/` or
// into a folder the site holds is this site's: `/other/_kit/...` is another repo's project site.
// Other absolute paths and URLs depend on where the site is served (a custom domain, another
// site), which the build cannot know. An absolute `_kit` path under another `/<name>/` of a
// project site, as a renamed repo's pages still name the old one, is not checked but warned
// about, so it never passes silently; one that differs from the base only in case is checked
// as this site's and warned about too.
// `--pages-json <file>` names the caller's `.github/pages.json`. Its `base` is where the docs are
// served, and the landing, which holds `_kit/`, is the folder above it. When that is not the
// repo's `/name/` (a renamed repo, a name in another case, a custom domain's `/`), absolute
// paths under it are this site's too, and are checked the same way. A missing file, or one
// with no `base`, configures nothing.
// `--docs-dir <folder>` names where the build puts the docs. `base` describes built docs, so when
// that folder is not there (a `docs: false` build) pages.json is not read, and a stale `base` in
// a file the build does not use changes nothing. Left out, pages.json is read whenever given.
// `--label <name>` sets the workflow name the log lines start with (default `pages-site`), so
// pages-build.yml's runs say `pages-build:`.
// Node 20 compatible, no packages. A .cjs file, so a caller's "type": "module" cannot change it.
'use strict';

const fs = require('node:fs');
const path = require('node:path');

// A tag and its attribute text, quoted values respected (the way docs-build's html-safety.js
// reads SVG tags), so escaped text such as `&lt;script src="_kit/x.js"&gt;` is never read.
// A bare `<` ends the attempt, so a run of unclosed `<x ` openers costs linear time, not quadratic.
const TAG = /<([a-zA-Z][\w:.-]*)((?:[^<>"']|"[^"]*"|'[^']*')*)>/g;
// One attribute of a tag's text, name and optional quoted or bare value, read in order so a
// value that holds ` src=` is never taken for an attribute.
const ATTRIBUTE = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
const REFERENCE = new Set(['src', 'href']);
const NOT_RELATIVE = /^(?:[a-z][a-z0-9+.-]*:|\/|#)/i;

// An owner or repo name as GitHub allows it, so a malformed value is refused, not guessed at.
const REPO = /^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)$/;

/** The path GitHub Pages serves `owner/name` at: `/` for `owner.github.io`, else `/name/`. */
function pagesBase(repository) {
  const match = REPO.exec(repository ?? '');
  if (!match || match[2] === '.' || match[2] === '..') return null;
  const [, owner, name] = match;
  return name.toLowerCase() === `${owner.toLowerCase()}.github.io` ? '/' : `/${name}/`;
}

// pages.json's `base` as docs-build accepts it (lib/pages-config.js), and its size limit.
const DOCS_BASE = /^\/(?:(?!\.{1,2}\/)[A-Za-z0-9._~%-]+\/)*$/;
const MAX_BASE = 100;
const MAX_CONFIG_BYTES = 64 * 1024;

/**
 * The landing's path from the `base` of the pages.json at `file`: the folder above the docs.
 * Undefined when there is no such file or it sets no base, null when it cannot be used.
 */
function configuredBase(file) {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat) return undefined;
  if (!stat.isFile() || stat.size > MAX_CONFIG_BYTES) return null;
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return null;
  if (data.base === undefined) return undefined;
  const usable = typeof data.base === 'string' && data.base.length <= MAX_BASE && DOCS_BASE.test(data.base);
  return usable ? data.base.replace(/[^/]+\/$/, '') : null;
}

/** The bases a site is served at, longest first, so `/` is tried last. */
const basesOf = (...bases) => [...new Set(bases.filter(Boolean))].sort((a, b) => b.length - a.length);

/** The base an absolute path lies under: one in its own case first, then one in any case. */
const ownBase = (value, bases) => bases.find((b) => underBase(value, b)) ?? bases.find((b) => underBase(value, b, true));

/** Whether an absolute path lies under the Pages base, ignoring case when `anyCase` is set. */
function underBase(value, base, anyCase = false) {
  if (base === undefined || base === null || value.startsWith('//')) return false;
  return anyCase ? value.toLowerCase().startsWith(base.toLowerCase()) : value.startsWith(base);
}

/** Every src and href value in one page's HTML with a `_kit` path segment, without query or fragment. */
function kitValues(html) {
  const found = [];
  for (const [, , attrs] of html.matchAll(TAG)) {
    for (const [, name, ...values] of attrs.matchAll(ATTRIBUTE)) {
      if (!REFERENCE.has(name.toLowerCase())) continue;
      const value = (values.find((v) => v !== undefined) ?? '').trim().split(/[?#]/)[0];
      if (value && value.split('/').includes('_kit')) found.push(value);
    }
  }
  return found;
}

/**
 * The `_kit` references in one page's HTML that are checked: relative ones, and absolute ones
 * under `base`, or under the `configured` landing, when given, in any case.
 */
function kitReferences(html, base, configured) {
  const bases = basesOf(base, configured);
  return kitValues(html).filter((v) => !NOT_RELATIVE.test(v) || ownBase(v, bases) !== undefined);
}

const isAbsolutePath = (v) => v.startsWith('/') && !v.startsWith('//');

/**
 * The absolute `_kit` paths of a project site (base `/name/`) that do not name it as served:
 * under `base` or the `configured` landing in another case, or under another top folder. Each
 * is worth a warning. A landing configured at `/` (a custom domain) serves the owner's other
 * project sites at `/other/`, so a path there is not stray. It checks only paths into `/_kit/`
 * or a folder of the site at `root`, though, so one under `base` in another case, which names
 * this repo, is stray when the site holds no such folder: the `/` landing must not silence it.
 * Without `root`, every one under `base` in another case is listed.
 */
function strayReferences(html, base, configured, root) {
  if (!base || base === '/') return [];
  if (configured === '/') {
    const unchecked = (v) => root === undefined || !inThisSite(root, v, '/');
    return kitValues(html).filter((v) => isAbsolutePath(v) && !underBase(v, base) && underBase(v, base, true) && unchecked(v));
  }
  const bases = basesOf(base, configured);
  return kitValues(html).filter((v) => isAbsolutePath(v) && !bases.some((b) => underBase(v, b)));
}

/** Every .html file under `dir`, not following symlinked folders. */
function htmlFiles(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...htmlFiles(full));
    else if (entry.isFile() && entry.name.toLowerCase().endsWith('.html')) files.push(full);
  }
  return files;
}

/** One problem per reference that does not name a file inside the site. */
function referenceProblem(root, page, ref, base) {
  const target = ref.startsWith('/')
    ? path.resolve(root, `.${path.sep}${ref.slice(base.length)}`)
    : path.resolve(path.dirname(page), ref);
  const where = `${path.relative(root, page)}: ${ref}`;
  const rel = path.relative(root, target);
  if (rel === '..' || rel.startsWith(`..${path.sep}`)) return `${where} resolves outside the site`;
  const stat = fs.statSync(target, { throwIfNoEntry: false });
  return stat && stat.isFile() ? null : `${where} names no kit file (site-kit copies ${kitFileList(root)})`;
}

function kitFileList(root) {
  const kit = path.join(root, '_kit');
  return fs.existsSync(kit) ? fs.readdirSync(kit).sort().join(', ') : 'nothing: there is no _kit folder';
}

// Whether an absolute reference names this site. Under `/name/` everything is this repo's site.
// At `/` (an owner.github.io repo) a path whose first segment the site does not hold, such as
// `/hashira/_kit/tokens.css`, is another repo's project site, which GitHub serves there too.
function inThisSite(root, ref, base) {
  if (!ref.startsWith('/') || base !== '/') return true;
  const [first] = ref.slice(1).split('/');
  return first === '_kit' || (first !== '' && first !== '.' && first !== '..' && fs.existsSync(path.join(root, first)));
}

/** One warning per absolute `_kit` path that is off the base `/name/` or differs from it in case. */
function strayWarning(root, page, ref, bases) {
  const where = `${path.relative(root, page)}: ${ref}`;
  if (bases.includes('/')) {
    return `${where} differs in case from the Pages base ${bases[0]} and names no folder of the landing at /, so it is not checked; use ${bases[0]} or a relative path`;
  }
  const own = ownBase(ref, bases);
  return own
    ? `${where} differs in case from the Pages base ${own}; it is checked as this site's, but Pages may not serve it`
    : `${where} is not under the Pages base ${bases.join(' or ')}, so it is not checked; if the repo was renamed, use ${bases[0]} or a relative path`;
}

/** Every broken kit reference in the site at `root`, served at `base` when one is given. */
function check(root, base) {
  return inspect(root, base).problems;
}

/**
 * The broken kit references and the warnings for the site at `root`, served at `base` and, when
 * pages.json says so, at the `configured` landing.
 */
function inspect(root, base, configured) {
  const full = path.resolve(root);
  const bases = basesOf(base, configured);
  const problems = [];
  const warnings = [];
  for (const page of htmlFiles(full)) {
    const html = fs.readFileSync(page, 'utf8');
    for (const ref of kitReferences(html, base, configured)) {
      const own = ref.startsWith('/') ? ownBase(ref, bases) : undefined;
      const problem = inThisSite(full, ref, own) && referenceProblem(full, page, ref, own);
      if (problem) problems.push(problem);
    }
    warnings.push(...strayReferences(html, base, configured, full).map((ref) => strayWarning(full, page, ref, bases)));
  }
  return { problems, warnings };
}

// A page's attribute value can hold a line break, which would start a workflow command of its
// own in the log; escaped as the runner's command data is, it stays in its one line.
const commandData = (text) => text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

// The workflow name the log lines start with: a fixed word, never free text in a log command.
const LABEL = /^[a-z][a-z-]{0,31}$/;

/** Removes `flag` and its value from `args`; undefined when the flag is absent. */
function takeFlag(args, flag) {
  const at = args.indexOf(flag);
  return at === -1 ? undefined : (args.splice(at, 2)[1] ?? '');
}

// The flags that take a value, and what an empty or missing value is refused with.
const VALUE_FLAGS = { '--pages-json': 'a file', '--docs-dir': 'a folder' };

const isFolder = (dir) => Boolean(dir) && Boolean(fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory());

/** The arguments as options, or `{ error }` for the first one that cannot be used. */
function options(argv) {
  const args = [...argv];
  const label = takeFlag(args, '--label') ?? 'pages-site';
  if (!LABEL.test(label)) return { label: 'pages-site', error: '--label must be a lowercase workflow name' };
  const repository = takeFlag(args, '--repo');
  const base = repository === undefined ? undefined : pagesBase(repository);
  if (base === null) return { label, error: `'${repository}' is not an owner/name repository` };
  const given = {};
  for (const [flag, kind] of Object.entries(VALUE_FLAGS)) {
    given[flag] = takeFlag(args, flag);
    if (given[flag] === '') return { label, error: `${flag} needs ${kind}` };
  }
  const [root] = args;
  if (!isFolder(root)) return { label, error: `'${root ?? ''}' is not a folder` };
  const docsDir = given['--docs-dir'];
  const config = docsDir === undefined || isFolder(docsDir) ? given['--pages-json'] : undefined;
  return { label, base, config, root };
}

function main(argv) {
  const { label, base, config, root, error } = options(argv);
  if (error) {
    process.stderr.write(`::error::${label}: kit check: ${error}.\n`);
    return 1;
  }
  const configured = config === undefined ? undefined : configuredBase(config);
  if (configured === null) {
    process.stderr.write(`::warning::${label}: kit check: ${commandData(config)} gives no base (docs/flows/pages.md), so only the repo's is used.\n`);
  }
  const { problems, warnings } = inspect(root, base, configured ?? undefined);
  for (const w of warnings) process.stderr.write(`::warning::${label}: ${commandData(w)}.\n`);
  for (const p of problems) process.stderr.write(`::error::${label}: ${commandData(p)}.\n`);
  if (problems.length === 0) process.stdout.write(`${label}: every _kit reference in '${root}' names a kit file.\n`);
  return problems.length === 0 ? 0 : 1;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { kitReferences, strayReferences, pagesBase, check, inspect, main };
