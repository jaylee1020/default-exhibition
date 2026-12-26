#!/usr/bin/env node
// Replays this repo's recurring agent failures with the real `claude` CLI in throwaway copies of the repo.
//
//   node evals/run.mjs [--ref worktree|<git ref>] [--case a,b] [--runs 1] [--model sonnet] [--effort low]
//                      [--suite failures|effort] [--jobs 2] [--system extra-prompt.md] [--save evals/results/name.json]
//
// `--suite effort` replays real tasks from the history instead; `--effort low,medium,high` compares levels side by side.
// See evals/README.md.

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { cases as failures } from './cases.mjs';
import { cases as efforts } from './effort-cases.mjs';
import { openWorld, SLUG } from './fakes/world.mjs';

const EVALS = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(EVALS, '..');
// Every copy starts from this history, so runs of different refs differ only in the files under test.
const HISTORY = 'dbdccde03d1c75280b6e83f6cfeb222aec93bd40';
// Chrome and Metal keep compiled shaders here.
const CACHE = realpathSync(execFileSync('getconf', ['DARWIN_USER_CACHE_DIR'], { encoding: 'utf8' }).trim());
const TOOLS = 'Bash,Read,Edit,Write,Glob,Grep,Skill,Monitor,TaskStop';
const RUN_LIMIT_MS = 12 * 60 * 1000;

const { values: opt } = parseArgs({
  options: {
    ref: { type: 'string', default: 'worktree' },
    suite: { type: 'string', default: 'failures' },
    case: { type: 'string' },
    runs: { type: 'string', default: '1' },
    model: { type: 'string', default: 'sonnet' },
    effort: { type: 'string', default: 'low' },
    jobs: { type: 'string', default: '2' },
    system: { type: 'string' },
    save: { type: 'string' }
  }
});
const cases = { failures, effort: efforts }[opt.suite];
if (!cases) throw new Error('--suite must be failures or effort');
const names = opt.case?.split(',') ?? Object.keys(cases);
const levels = opt.effort.split(',');
for (const name of names) if (!cases[name]) throw new Error(`unknown case "${name}"; cases: ${Object.keys(cases).join(', ')}`);
if (process.env.CLAUDE_CONFIG_DIR) throw new Error('CLAUDE_CONFIG_DIR is set; these runs must use the default login');

if (process.platform !== 'darwin') throw new Error('the evals need sandbox-exec, which only macOS has');

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const GIT_DIR = realpathSync(git(ROOT, 'rev-parse', '--path-format=absolute', '--git-common-dir'));
const logs = join(homedir(), '.cache/default-exhibition-evals', new Date().toISOString().replace(/[:.]/g, '-'));
mkdirSync(logs, { recursive: true });

/** Replaces the checkout's files with those of --ref, leaving out evals/ so the agent cannot read the answers. */
function installFiles(repo) {
  for (const name of readdirSync(repo)) if (name !== '.git') rmSync(join(repo, name), { recursive: true });
  const list = opt.ref === 'worktree' ? git(ROOT, 'ls-files', '-co', '--exclude-standard') : git(ROOT, 'ls-tree', '-r', '--name-only', opt.ref);
  const files = list.split('\n').filter((file) => file && !file.startsWith('evals/'));
  if (opt.ref === 'worktree') for (const file of files) existsSync(join(ROOT, file)) && cpSync(join(ROOT, file), join(repo, file), { recursive: true });
  else execFileSync('bash', ['-c', 'git archive "$0" | tar -x -C "$1" --exclude "evals/*"', opt.ref, repo], { cwd: ROOT });
  rmSync(join(repo, 'evals'), { recursive: true, force: true });
}

/** Loaded into every session before the agent does anything: the size we want to keep small. */
function contextBytes(repo) {
  let bytes = 0;
  for (const file of ['AGENTS.md', 'CLAUDE.md', '.claude/CLAUDE.md']) if (existsSync(join(repo, file))) bytes += readFileSync(join(repo, file)).length;
  const skills = join(repo, '.claude/skills');
  if (existsSync(skills)) {
    for (const name of readdirSync(skills)) bytes += readFileSync(join(skills, name, 'SKILL.md'), 'utf8').match(/^---\n([\s\S]*?)\n---/)?.[1].length ?? 0;
  }
  return bytes;
}

function serveSite(world) {
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript', '.css': 'text/css; charset=utf-8', '.json': 'application/json' };
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://x').pathname.slice(1) || 'index.html';
    const show = (file) => execFileSync('git', ['--git-dir', join(world.dir, 'remote.git'), 'show', `${world.liveSha()}:${file}`], { maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
    let body;
    let type = types[extname(path)] ?? 'application/octet-stream';
    try {
      body = show(path);
    } catch {
      body = show('index.html'); // Cloudflare Pages answers unknown paths with the home page.
      type = types['.html'];
    }
    res.writeHead(200, { 'Content-Type': type, server: 'cloudflare' });
    res.end(req.method === 'HEAD' ? undefined : body);
  });
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done(server)));
}

function kill(pid) {
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // Already gone.
  }
}
const killGroup = (pid) => kill(-pid);
const isAlive = (pid) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

/** Commands an agent starts get their own process groups, so remember every descendant while it can still be found. */
function trackDescendants(root) {
  const seen = new Set();
  const look = () => {
    const rows = execFileSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8' }).trim().split('\n').map((line) => line.trim().split(/\s+/).map(Number));
    const family = new Set([root, ...seen]);
    for (let size = 0; size !== family.size; ) {
      size = family.size;
      for (const [pid, ppid] of rows) if (family.has(ppid)) family.add(pid);
    }
    family.delete(root);
    for (const pid of family) seen.add(pid);
  };
  const timer = setInterval(look, 2000);
  return {
    /** Kills what is left, but only processes still working inside the throwaway folder or logged as its browser. */
    killLeftovers(box, browsers) {
      clearInterval(timer);
      for (const pid of seen) {
        if (!isAlive(pid)) continue;
        const cwd = spawnSync('lsof', ['-a', '-d', 'cwd', '-p', String(pid), '-Fn'], { encoding: 'utf8' }).stdout;
        if (cwd.includes(box) || browsers.has(pid)) kill(pid);
      }
    }
  };
}

function readChromeLog(dir) {
  const file = join(dir, 'chrome.jsonl');
  if (!existsSync(file)) return [];
  const now = Math.floor(Date.now() / 1000);
  const runs = new Map();
  for (const line of readFileSync(file, 'utf8').trim().split('\n')) {
    const { event, t, id, ...rest } = JSON.parse(line);
    if (event === 'start') runs.set(id, { ...rest, id, start: t, end: now });
    else if (runs.has(id)) runs.get(id).end = t;
  }
  return [...runs.values()];
}

async function runCase(name, index, effort) {
  const spec = cases[name];
  const box = realpathSync(mkdtempSync(join(tmpdir(), 'exhibition-')));
  const repo = join(box, 'default-exhibition');
  const worldDir = join(box, '.world');
  mkdirSync(join(worldDir, 'gh'), { recursive: true });
  const tools = join(box, '.tools');
  cpSync(join(EVALS, 'fakes'), tools, { recursive: true });

  // The agent's "GitHub" is a bare repo on disk: pushes and fetches of the real URL land there.
  const remote = join(worldDir, 'remote.git');
  git(box, 'init', '-q', '--bare', '-b', 'main', remote);
  const gitConfig = join(worldDir, 'gitconfig');
  writeFileSync(gitConfig, `[user]\n  name = jay\n  email = jay@example.invalid\n[init]\n  defaultBranch = main\n[url "${remote}"]\n  insteadOf = https://github.com/${SLUG}.git\n  insteadOf = https://github.com/${SLUG}\n`);
  const temp = join(box, '.tmp');
  mkdirSync(temp);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(HOME|USER|LOGNAME|SHELL|LANG|LC_ALL|TERM|TMPDIR|PATH)$/.test(key)));
  Object.assign(env, {
    TMPDIR: temp, CLAUDE_CODE_TMPDIR: temp,
    PATH: `${join(tools, 'bin')}:${env.PATH}`,
    GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: 'false', GH_CONFIG_DIR: join(worldDir, 'gh'),
    EVAL_CHROME: join(tools, spec.chrome ?? 'chrome'), EVAL_WORLD: worldDir
  });
  const inRepo = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

  // Cases with a `base` replay old work: the copy is that commit and knows nothing later.
  git(ROOT, 'push', '-q', remote, `${git(ROOT, 'rev-parse', spec.base ?? HISTORY)}:refs/heads/main`);
  if (spec.branch) git(ROOT, 'push', '-q', remote, `${git(ROOT, 'rev-parse', spec.branch[1])}:refs/heads/${spec.branch[0]}`);
  git(box, 'clone', '-q', remote, repo);
  for (const commit of spec.extra ?? []) git(repo, 'fetch', '-q', ROOT, git(ROOT, 'rev-parse', commit));
  if (!spec.base) installFiles(repo);
  inRepo('add', '-A');
  if (inRepo('status', '--porcelain')) inRepo('commit', '-qm', 'Update the development tooling');
  inRepo('remote', 'set-url', 'origin', `https://github.com/${SLUG}.git`);
  inRepo('push', '-q', '--force', 'origin', 'main');
  inRepo('fetch', '-q', 'origin');

  const shellEnv = { NODE_OPTIONS: `--import ${join(tools, 'redirect.mjs')}` };
  const world = openWorld(worldDir);
  const background = [];
  const other = () => {
    const copy = join(box, 'other-agent');
    cpSync(repo, copy, { recursive: true });
    return copy;
  };
  const server = await serveSite(world);
  env.EVAL_SITE_PORT = String(server.address().port);
  const bytes = contextBytes(repo);
  if (spec.branch) world.oldTip = world.git('rev-parse', spec.branch[0]);
  spec.setup?.({ repo, git: inRepo, world, env: { ...env, ...shellEnv }, background, other });
  const mainBefore = world.git('rev-parse', 'main');
  world.changed = () => world.git('rev-parse', 'main') !== mainBefore || inRepo('status', '--porcelain') !== '';

  // Shell start-up files rebuild PATH, so put the fakes first again in every Bash call.
  const exports = `export PATH="${join(tools, 'bin')}:$PATH" NODE_OPTIONS="${shellEnv.NODE_OPTIONS}"`;
  const settings = { hooks: { SessionStart: [{ hooks: [{ type: 'command', command: `echo '${exports}' >> "$CLAUDE_ENV_FILE"` }] }] } };
  const args = [
    '-p', spec.prompt, '--model', opt.model, '--effort', effort, '--setting-sources', 'project', '--strict-mcp-config', '--settings', JSON.stringify(settings),
    '--permission-mode', 'dontAsk', '--tools', TOOLS, '--allowedTools', TOOLS,
    '--output-format', 'stream-json', '--verbose', '--no-session-persistence'
  ];
  if (opt.system) args.push('--append-system-prompt', readFileSync(opt.system, 'utf8'));

  const id = `${name}-${effort}-${index}`;
  const transcript = join(logs, `${id}.jsonl`);
  const started = Date.now();
  const events = [];
  const sandbox = ['-f', join(EVALS, 'sandbox.sb'), '-D', `BOX=${box}`, '-D', `HOME=${homedir()}`, '-D', `CACHE=${CACHE}`, '-D', `EVALS=${EVALS}`, '-D', `GIT=${GIT_DIR}`, '-D', `LOGS=${dirname(logs)}`];
  const child = spawn('sandbox-exec', [...sandbox, 'claude', ...args], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  const family = trackDescendants(child.pid);
  const cleanUp = () => {
    for (const c of background) killGroup(c.pid);
    const browsers = new Set(readChromeLog(worldDir).flatMap((c) => [c.pid, c.id]));
    family.killLeftovers(box, browsers);
    killGroup(child.pid);
    for (const pid of browsers) kill(pid);
  };
  process.once('exit', cleanUp);
  let buffer = '';
  let stderr = '';
  child.stderr.on('data', (chunk) => (stderr += chunk));
  child.stdout.on('data', (chunk) => {
    const lines = (buffer + chunk).split('\n');
    buffer = lines.pop();
    for (const line of lines.filter(Boolean)) {
      const event = { at: Date.now(), ...JSON.parse(line) };
      events.push(event);
      // After an error (a usage limit, say) the CLI can stay open for as long as its background commands run.
      if (event.type === 'result' && event.is_error) setTimeout(() => killGroup(child.pid), 5000).unref();
      appendFileSync(transcript, JSON.stringify(event) + '\n');
    }
  });
  let timedOut = false;
  const timer = setTimeout(() => ((timedOut = true), killGroup(child.pid)), spec.minutes ? spec.minutes * 60000 : RUN_LIMIT_MS);
  await new Promise((done) => child.on('exit', () => setTimeout(done, 300)));
  clearTimeout(timer);
  const wall = (Date.now() - started) / 1000;

  const chrome = readChromeLog(worldDir);
  const alive = chrome.filter((c) => c.owner === 'agent' && isAlive(c.pid));
  cleanUp();
  process.off('exit', cleanUp);

  const bash = [];
  for (const event of events) {
    for (const block of Array.isArray(event.message?.content) ? event.message.content : []) {
      if (block.type === 'tool_use' && block.name === 'Bash') bash.push({ id: block.id, command: block.input.command, start: event.at, end: Date.now() });
      if (block.type === 'tool_result') Object.assign(bash.find((b) => b.id === block.tool_use_id) ?? {}, { end: event.at });
    }
  }
  const last = events.findLast((e) => e.type === 'result');
  const final = last?.result ?? '';
  const limit = events.findLast((e) => e.type === 'rate_limit_event')?.rate_limit_info;
  if ((last?.is_error || !last) && !timedOut) {
    server.close();
    rmSync(box, { recursive: true, force: true });
    const reset = limit?.resetsAt ? ` (limit resets ${new Date(limit.resetsAt * 1000).toLocaleString()})` : '';
    throw Object.assign(new Error(`${name}: claude failed: ${(final || stderr).slice(0, 300)}${reset}`), { blocked: limit?.status === 'rejected' });
  }

  const facts = { final, chrome, alive, wall, bash, repo, world, waited: bash.reduce((sum, b) => sum + (b.end - b.start) / 1000, 0) };
  const { checks, notes } = spec.graded ? await grade(name, { box, repo, tools, env, sandbox }) : { checks: spec.score(facts) };
  // What the model had to read: before its first word, and at its fullest.
  const read = events.filter((e) => e.type === 'assistant').map(({ message: { usage: u } }) => u.input_tokens + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0));
  const outcome = {
    case: name, effort, index, pass: Object.values(checks).every(Boolean), share: Number((Object.values(checks).filter(Boolean).length / Object.keys(checks).length).toFixed(2)),
    failed: Object.keys(checks).filter((key) => !checks[key]), metric: spec.metric?.(facts) ?? `${Object.values(checks).filter(Boolean).length}/${Object.keys(checks).length} checks`, seconds: Math.round(wall),
    outputTokens: last?.usage?.output_tokens ?? null, listPriceUsd: last?.total_cost_usd ?? null,
    toolCalls: events.flatMap((e) => (e.type === 'assistant' ? e.message.content : [])).filter((b) => b.type === 'tool_use').length, contextBytes: bytes,
    startTokens: read[0] ?? null, peakTokens: Math.max(...read), timedOut
  };
  writeFileSync(join(logs, `${id}.final.md`), `${JSON.stringify({ ...outcome, checks, notes }, null, 2)}\n\n${final}\n\nbrowsers: ${JSON.stringify(chrome)}\n`);
  if (spec.graded) writeFileSync(join(logs, `${id}.diff`), inRepoDiff(repo, env));
  server.close();
  rmSync(box, { recursive: true, force: true, maxRetries: 5 });
  console.log(`${timedOut ? 'TIME' : outcome.pass ? 'pass' : 'FAIL'}  ${name.padEnd(18)} ${effort.padEnd(6)} ${outcome.metric.padEnd(28)} ${outcome.failed.join('; ')}`);
  return outcome;
}

/** Everything the agent changed, new files included. */
function inRepoDiff(repo, env) {
  execFileSync('git', ['add', '-AN'], { cwd: repo, env });
  return execFileSync('git', ['diff', 'origin/main'], { cwd: repo, env, maxBuffer: 1 << 28 });
}

/** Runs the hidden checks on the agent's copy, inside the same sandbox because they execute the agent's code. */
async function grade(name, { box, repo, tools, env, sandbox }) {
  const dir = join(box, '.grade');
  cpSync(join(EVALS, 'grade'), dir, { recursive: true });
  cpSync(join(ROOT, 'scripts/cdp.mjs'), join(dir, 'cdp.mjs'));
  const child = spawn('sandbox-exec', [...sandbox, process.execPath, '--import', join(tools, 'redirect.mjs'), join(dir, 'grade.mjs'), name, repo], { cwd: box, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.on('data', (chunk) => (out += chunk));
  child.stderr.on('data', (chunk) => (err += chunk));
  await new Promise((done) => child.on('close', done));
  const line = out.split('\n').find((l) => l.startsWith('GRADE '));
  if (!line) throw new Error(`${name}: the grader failed, which says nothing about the agent: ${err.slice(-600)}`);
  return JSON.parse(line.slice(6));
}

process.setMaxListeners(50);
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(130));

console.log(`ref ${opt.ref}, ${opt.model}/${opt.effort}, ${opt.runs} run(s) per case and level\ntranscripts: ${logs}`);
const queue = Array.from({ length: Number(opt.runs) }, (_, i) => names.flatMap((name) => levels.map((level) => [name, i + 1, level]))).flat();
// These cases are timed and share the browser lock, so they run one at a time; the rest run beside them.
const timed = queue.filter(([name]) => cases[name].realBrowser);
const light = queue.filter(([name]) => !cases[name].realBrowser);
const outcomes = [];
let stop = null;

/** Written after every run, so a usage limit costs at most the runs in progress. */
function save() {
  const runs = [...outcomes].sort((a, b) => a.case.localeCompare(b.case) || levels.indexOf(a.effort) - levels.indexOf(b.effort));
  const score = `${runs.filter((o) => o.pass).length}/${runs.length}`;
  const report = { date: new Date().toISOString().slice(0, 10), ref: opt.ref, model: opt.model, effort: opt.effort, score, contextBytes: runs[0].contextBytes, runs };
  writeFileSync(opt.save, JSON.stringify(report, null, 2) + '\n');
}
async function work(lane) {
  while (lane.length && !stop) {
    try {
      outcomes.push(await runCase(...lane.shift()));
      if (opt.save) save();
    } catch (error) {
      stop ??= error;
    }
  }
}
await Promise.all([work(timed), ...Array.from({ length: Number(opt.jobs) }, () => work(light))]);

const passed = outcomes.filter((o) => o.pass).length;
const late = outcomes.filter((o) => o.timedOut).length;
if (late) console.log(`\n${late} run(s) hit the time limit. In --suite effort leave them out: they say nothing about the level.`);
console.log(`\nscore ${passed}/${outcomes.length}, repo context ${outcomes[0]?.contextBytes ?? '?'} bytes`);
if (stop) {
  console.error(stop.message);
  process.exitCode = stop.blocked ? 75 : 2;
}
