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
// site), which the build cannot know.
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

/** Whether an absolute path lies under the Pages base (case as written: Pages paths are). */
function underBase(value, base) {
  return base !== undefined && base !== null && value.startsWith(base) && !value.startsWith('//');
}

/**
 * The `_kit` references in one page's HTML, without query or fragment: relative ones, and
 * absolute ones under `base` when it is given.
 */
function kitReferences(html, base) {
  const found = [];
  for (const [, , attrs] of html.matchAll(TAG)) {
    for (const [, name, ...values] of attrs.matchAll(ATTRIBUTE)) {
      if (!REFERENCE.has(name.toLowerCase())) continue;
      const value = (values.find((v) => v !== undefined) ?? '').trim().split(/[?#]/)[0];
      if (!value || !value.split('/').includes('_kit')) continue;
      if (!NOT_RELATIVE.test(value) || underBase(value, base)) found.push(value);
    }
  }
  return found;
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

/** Every broken kit reference in the site at `root`, served at `base` when one is given. */
function check(root, base) {
  const full = path.resolve(root);
  const problems = [];
  for (const page of htmlFiles(full)) {
    for (const ref of kitReferences(fs.readFileSync(page, 'utf8'), base).filter((r) => inThisSite(full, r, base))) {
      const problem = referenceProblem(full, page, ref, base);
      if (problem) problems.push(problem);
    }
  }
  return problems;
}

function main(argv) {
  const args = [...argv];
  let base;
  const flag = args.indexOf('--repo');
  if (flag !== -1) {
    const [, repository] = args.splice(flag, 2);
    base = pagesBase(repository);
    if (!base) {
      process.stderr.write(`::error::pages-site: kit check: '${repository ?? ''}' is not an owner/name repository.\n`);
      return 1;
    }
  }
  const [root] = args;
  if (!root || !fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
    process.stderr.write(`::error::pages-site: kit check: '${root ?? ''}' is not a folder.\n`);
    return 1;
  }
  const problems = check(root, base);
  for (const p of problems) process.stderr.write(`::error::pages-site: ${p}.\n`);
  if (problems.length === 0) process.stdout.write(`pages-site: every _kit reference in '${root}' names a kit file.\n`);
  return problems.length === 0 ? 0 : 1;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { kitReferences, pagesBase, check, main };
