// Checks on the shipped files themselves: the site is served as-is (no build), so every
// module, URL and cache rule has to be right on disk.

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path) => readFileSync(join(root, path), 'utf8');
const srcFiles = readdirSync(join(root, 'src')).filter((name) => name.endsWith('.js'));

// Served with `Cache-Control: immutable`, so a changed file must get a new name.
const IMMUTABLE_DIRS = ['vendor/', 'models/', 'fonts/'];

test('src modules use only relative imports with file extensions (browsers load them unbundled)', () => {
  const importPattern = /(?:\bimport\s[^'"`;]*?from\s*|\bimport\s*\(?\s*|\bexport\s[^'"`;]*?from\s*)['"]([^'"]+)['"]/g;
  for (const file of srcFiles) {
    for (const [, specifier] of read(`src/${file}`).matchAll(importPattern)) {
      assert.match(specifier, /^\.\.?\/.+\.js$/, `src/${file}: "${specifier}" must be a relative path ending in .js`);
      const target = resolve(root, 'src', specifier);
      assert.ok(existsSync(target), `src/${file}: "${specifier}" does not exist`);
    }
  }
});

test('every src module parses as an ES module', () => {
  const dir = mkdtempSync(join(tmpdir(), 'syntax-'));
  try {
    for (const file of srcFiles) {
      const copy = join(dir, file.replace(/\.js$/, '.mjs'));
      copyFileSync(join(root, 'src', file), copy);
      const result = spawnSync(process.execPath, ['--check', copy], { encoding: 'utf8' });
      assert.equal(result.status, 0, `src/${file}:\n${result.stderr}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('site-absolute paths in index.html, style.css, manifest.json and src exist on disk', () => {
  const sources = ['index.html', 'style.css', 'manifest.json', ...srcFiles.map((file) => `src/${file}`)];
  const pathPattern = /["'`(](\/(?:src|vendor|models|fonts|icon-|manifest|style)[^"'`)\s?#]*)/g;
  let checked = 0;
  for (const source of sources) {
    for (const [, path] of read(source).matchAll(pathPattern)) {
      assert.ok(existsSync(join(root, path)), `${source} references ${path}, which does not exist`);
      checked++;
    }
  }
  assert.ok(checked >= 10, `expected to find asset references, found ${checked}`);
});

// Cloudflare Pages publishes the repository root as-is, so anything else left here is public.
const TOP_LEVEL = new Set([
  '.git', '.github', '.gitignore', '.DS_Store', 'README.md', '_headers', 'index.html', 'style.css',
  'manifest.json', 'icon-192.png', 'icon-512.png', 'src', 'vendor', 'models', 'fonts', 'tests', 'scripts'
]);

test('the repository root holds only known site and tooling paths (everything else gets deployed)', () => {
  const unexpected = readdirSync(root).filter((name) => !TOP_LEVEL.has(name));
  assert.deepEqual(unexpected, [], 'Remove these, or add them to TOP_LEVEL in tests/static.test.js if they belong on the site');
});

test('every model and font file is referenced (an unused copy is megabytes of dead deploy)', () => {
  const sources = ['index.html', 'style.css', ...srcFiles.map((file) => `src/${file}`)].map(read).join('\n');
  for (const dir of ['models', 'fonts']) {
    for (const name of readdirSync(join(root, dir)).filter((n) => !n.startsWith('.'))) {
      assert.ok(sources.includes(`/${dir}/${name}`), `${dir}/${name} is not referenced from index.html, style.css or src/`);
    }
  }
});

function parseHeaders() {
  const rules = new Map();
  let current = null;
  for (const line of read('_headers').split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) {
      current = new Map();
      rules.set(line.trim(), current);
    } else {
      const [name, ...value] = line.trim().split(':');
      current.set(name.trim().toLowerCase(), value.join(':').trim());
    }
  }
  return rules;
}

test('_headers: code that changes in place revalidates, large assets are immutable', () => {
  const rules = parseHeaders();
  for (const path of ['/style.css', '/src/*']) {
    assert.match(rules.get(path)?.get('cache-control') ?? '', /max-age=0\b.*must-revalidate/, `${path}`);
  }
  for (const dir of IMMUTABLE_DIRS) {
    assert.match(rules.get(`/${dir}*`)?.get('cache-control') ?? '', /immutable/, `/${dir}*`);
  }
});

test('_headers: security headers are set on all routes', () => {
  const globalHeaders = parseHeaders().get('/*');
  assert.equal(globalHeaders?.get('x-content-type-options'), 'nosniff');
  assert.equal(globalHeaders?.get('x-frame-options'), 'DENY');
  assert.ok(globalHeaders?.get('referrer-policy'), 'Referrer-Policy must be set on /*');
});

test('manifest.json is valid JSON and all declared icons exist on disk', () => {
  const manifest = JSON.parse(read('manifest.json'));
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length > 0);
  for (const icon of manifest.icons) {
    assert.ok(typeof icon.src === 'string' && icon.src.startsWith('/'), `icon src must be site-absolute: ${icon.src}`);
    assert.ok(existsSync(join(root, icon.src)), `manifest icon ${icon.src} does not exist`);
  }
});

test('style.css keeps :fullscreen and :-webkit-full-screen in separate rules and never sets .camera to display:none', () => {
  const css = read('style.css');
  // Combining a standard and vendor pseudo-class in one selector list causes browsers to drop the whole rule.
  assert.doesNotMatch(css, /:fullscreen[^{]*,[^}]*:-webkit-full-screen|:-webkit-full-screen[^{]*,[^}]*:fullscreen/);
  // display:none pauses camera decoding in browsers; .camera must stay rendered with opacity:0.
  for (const [, body] of css.matchAll(/(?:^|[},])\s*\.camera\s*\{([^}]*)\}/g)) {
    assert.doesNotMatch(body, /display\s*:\s*none\b/i, '.camera must not use display: none');
  }
  assert.match(css, /\.camera\s*\{[^}]*opacity\s*:\s*0\b/);
});

test('index.html preload/prefetch/modulepreload links match assets used by style.css or src/', () => {
  const html = read('index.html');
  const runtimeSources = [read('style.css'), ...srcFiles.map((file) => read(`src/${file}`))].join('\n');
  const linkPattern = /<link\b[^>]*\brel=["'](preload|prefetch|modulepreload)["'][^>]*>/g;
  let checked = 0;
  for (const [tag] of html.matchAll(linkPattern)) {
    const href = tag.match(/\bhref=["']([^"']+)["']/)?.[1];
    assert.ok(href && href.startsWith('/'), `expected site-absolute href in ${tag}`);
    assert.ok(existsSync(join(root, href)), `preloaded asset ${href} does not exist on disk`);
    const dir = dirname(href);
    const referenced =
      runtimeSources.includes(href) ||
      runtimeSources.includes(href.replace(/^\//, '../')) ||
      (dir !== '/' && runtimeSources.includes(dir));
    assert.ok(referenced, `index.html preloads/prefetches ${href}, which is not referenced by style.css or src/`);
    checked++;
  }
  assert.ok(checked >= 3, `expected at least 3 preload/prefetch links, found ${checked}`);
});

test('every script and test module parses cleanly with node --check', () => {
  const targets = [
    ...readdirSync(join(root, 'scripts')).filter((n) => n.endsWith('.mjs')).map((n) => join(root, 'scripts', n)),
    ...readdirSync(join(root, 'tests')).filter((n) => n.endsWith('.js')).map((n) => join(root, 'tests', n))
  ];
  const dir = mkdtempSync(join(tmpdir(), 'syntax-tools-'));
  try {
    for (const file of targets) {
      const checkPath = file.endsWith('.mjs') ? file : join(dir, `${file.split('/').pop().replace(/\.js$/, '.mjs')}`);
      if (checkPath !== file) copyFileSync(file, checkPath);
      const result = spawnSync(process.execPath, ['--check', checkPath], { encoding: 'utf8' });
      assert.equal(result.status, 0, `${file}:\n${result.stderr}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('backticked repo paths in markdown docs exist on disk', () => {
  const mdFiles = readdirSync(root).filter((name) => name.endsWith('.md'));
  const pathPattern = /`(?:node\s+)?((?:src|scripts|tests|models|fonts|vendor)\/[^\s`'"*]+)`/g;
  for (const md of mdFiles) {
    for (const [, target] of read(md).matchAll(pathPattern)) {
      const clean = target.replace(/\/$/, '');
      assert.ok(existsSync(join(root, clean)), `${md} references "${target}", which does not exist`);
    }
  }
});

function gitDiffBase() {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    git('rev-parse', '--git-dir');
  } catch {
    return null;
  }
  const base = process.env.IMMUTABLE_BASE;
  if (base && !/^0+$/.test(base)) {
    try {
      git('rev-parse', '--verify', `${base}^{commit}`);
      return { git, base };
    } catch {
      // Unknown base (shallow clone, first push): fall back to uncommitted changes.
    }
  }
  return { git, base: 'HEAD' };
}

test('immutable assets are never modified in place (add a renamed file instead)', (t) => {
  const repo = gitDiffBase();
  if (!repo) return t.skip('not a git checkout');
  const changed = repo
    .git('diff', '--name-status', '--no-renames', repo.base, '--', ...IMMUTABLE_DIRS)
    .split('\n')
    .filter((line) => /^[MT]\t/.test(line))
    .map((line) => line.slice(2));
  assert.deepEqual(
    changed,
    [],
    `These files are cached for a year with "immutable"; visitors would keep the old copy. ` +
      `Give the new content a new file name and update the references instead.`
  );
});
