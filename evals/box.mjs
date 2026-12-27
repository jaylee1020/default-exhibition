// A throwaway folder with a copy of the repo and a pretend GitHub, and the sandbox around everything
// that runs an agent's code in it: the agent itself, the graders and git.

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SLUG } from './fakes/world.mjs';

export const EVALS = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(EVALS, '..');
export const LOGS = join(homedir(), '.cache/default-exhibition-evals');

if (process.platform !== 'darwin') throw new Error('the evals need sandbox-exec, which only macOS has');

export const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
// Chrome and Metal keep compiled shaders here.
const CACHE = realpathSync(execFileSync('getconf', ['DARWIN_USER_CACHE_DIR'], { encoding: 'utf8' }).trim());
const GIT_DIR = realpathSync(git(ROOT, 'rev-parse', '--path-format=absolute', '--git-common-dir'));

/** `base` is the commit on the pretend GitHub's main, and what `repo` has checked out. */
export function openBox({ base, chrome = 'chrome', branch }) {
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
    EVAL_CHROME: join(tools, chrome), EVAL_WORLD: worldDir
  });
  const sandbox = ['-f', join(EVALS, 'sandbox.sb'), '-D', `BOX=${box}`, '-D', `HOME=${homedir()}`, '-D', `CACHE=${CACHE}`, '-D', `ROOT=${realpathSync(ROOT)}`, '-D', `MAIN=${dirname(GIT_DIR)}`, '-D', `GIT=${GIT_DIR}`, '-D', `LOGS=${LOGS}`];

  git(ROOT, 'push', '-q', remote, `${git(ROOT, 'rev-parse', base)}:refs/heads/main`);
  if (branch) git(ROOT, 'push', '-q', remote, `${git(ROOT, 'rev-parse', branch[1])}:refs/heads/${branch[0]}`);
  git(box, 'clone', '-q', remote, repo);

  /** git in the agent's copy. Sandboxed, because the copy's git settings can name programs to run. */
  const inRepo = (...args) => execFileSync('sandbox-exec', [...sandbox, 'git', ...args], { cwd: repo, env, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] });
  return { box, repo, tools, worldDir, env, sandbox, inRepo };
}

export function kill(pid) {
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // Already gone.
  }
}
export const killGroup = (pid) => kill(-pid);

/** Whether that process works in the throwaway folder or has a file open there. Never trust a pid the agent wrote down without it. */
export function belongsTo(box, pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  const files = spawnSync('lsof', ['-p', String(pid), '-Fn'], { encoding: 'utf8', maxBuffer: 1 << 26 }).stdout ?? '';
  return files.split('\n').some((line) => line === `n${box}` || line.startsWith(`n${box}/`));
}

/** Runs the hidden checks of grade/ on the agent's copy, in the sandbox because they execute the agent's code. */
export async function grade(name, base, { box, repo, tools, env, sandbox }) {
  const dir = join(box, '.grade');
  cpSync(join(EVALS, 'grade'), dir, { recursive: true });
  cpSync(join(ROOT, 'scripts/cdp.mjs'), join(dir, 'cdp.mjs'));
  const child = spawn('sandbox-exec', [...sandbox, process.execPath, '--import', join(tools, 'redirect.mjs'), join(dir, 'grade.mjs'), name, repo, base], { cwd: box, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  const stop = () => killGroup(child.pid);
  process.once('exit', stop);
  let out = '';
  let err = '';
  child.stdout.on('data', (chunk) => (out += chunk));
  child.stderr.on('data', (chunk) => (err += chunk));
  await new Promise((done) => child.on('close', done));
  process.off('exit', stop);
  const line = out.split('\n').find((l) => l.startsWith('GRADE '));
  if (!line) throw new Error(`${name}: the grader failed, which says nothing about the agent: ${err.slice(-600)}`);
  return JSON.parse(line.slice(6));
}

/** The shell commands in a transcript, with what they printed and the times they started and ended. */
export function bashCalls(events) {
  const calls = [];
  for (const event of events) {
    for (const block of Array.isArray(event.message?.content) ? event.message.content : []) {
      if (block.type === 'tool_use' && block.name === 'Bash') calls.push({ id: block.id, command: block.input.command, start: event.at, end: Date.now() });
      if (block.type === 'tool_result') Object.assign(calls.find((b) => b.id === block.tool_use_id) ?? {}, { end: event.at, output: textOf(block.content) });
    }
  }
  return calls;
}

const textOf = (content) => (typeof content === 'string' ? content : (content ?? []).map((part) => part.text ?? '').join('\n'));

export function tally(checks) {
  const failed = Object.keys(checks).filter((key) => !checks[key]);
  const total = Object.keys(checks).length;
  return { pass: failed.length === 0, share: Number(((total - failed.length) / total).toFixed(2)), failed, metric: `${total - failed.length}/${total} checks` };
}
