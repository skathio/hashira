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
 * under `base` when it is given, in any case.
 */
function kitReferences(html, base) {
  return kitValues(html).filter((v) => !NOT_RELATIVE.test(v) || underBase(v, base, true));
}

/**
 * The absolute `_kit` paths of a project site (base `/name/`) that do not name it as served:
 * under `base` in another case, or under another top folder. Each is worth a warning.
 */
function strayReferences(html, base) {
  if (!base || base === '/') return [];
  return kitValues(html).filter((v) => v.startsWith('/') && !v.startsWith('//') && !underBase(v, base));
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
function strayWarning(root, page, ref, base) {
  const where = `${path.relative(root, page)}: ${ref}`;
  return underBase(ref, base, true)
    ? `${where} differs in case from the Pages base ${base}; it is checked as this site's, but Pages may not serve it`
    : `${where} is not under the Pages base ${base}, so it is not checked; if the repo was renamed, use ${base} or a relative path`;
}

/** Every broken kit reference in the site at `root`, served at `base` when one is given. */
function check(root, base) {
  return inspect(root, base).problems;
}

/** The broken kit references and the warnings for the site at `root`. */
function inspect(root, base) {
  const full = path.resolve(root);
  const problems = [];
  const warnings = [];
  for (const page of htmlFiles(full)) {
    const html = fs.readFileSync(page, 'utf8');
    for (const ref of kitReferences(html, base).filter((r) => inThisSite(full, r, base))) {
      const problem = referenceProblem(full, page, ref, base);
      if (problem) problems.push(problem);
    }
    warnings.push(...strayReferences(html, base).map((ref) => strayWarning(full, page, ref, base)));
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

function main(argv) {
  const args = [...argv];
  const label = takeFlag(args, '--label') ?? 'pages-site';
  if (!LABEL.test(label)) {
    process.stderr.write('::error::pages-site: kit check: --label must be a lowercase workflow name.\n');
    return 1;
  }
  const repository = takeFlag(args, '--repo');
  const base = repository === undefined ? undefined : pagesBase(repository);
  if (base === null) {
    process.stderr.write(`::error::${label}: kit check: '${repository}' is not an owner/name repository.\n`);
    return 1;
  }
  const [root] = args;
  if (!root || !fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
    process.stderr.write(`::error::${label}: kit check: '${root ?? ''}' is not a folder.\n`);
    return 1;
  }
  const { problems, warnings } = inspect(root, base);
  for (const w of warnings) process.stderr.write(`::warning::${label}: ${commandData(w)}.\n`);
  for (const p of problems) process.stderr.write(`::error::${label}: ${commandData(p)}.\n`);
  if (problems.length === 0) process.stdout.write(`${label}: every _kit reference in '${root}' names a kit file.\n`);
  return problems.length === 0 ? 0 : 1;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { kitReferences, strayReferences, pagesBase, check, inspect, main };
