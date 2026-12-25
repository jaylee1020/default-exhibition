// The pretend GitHub + Cloudflare Pages behind the fake `gh` and the fake live site.
// Everything lives in $EVAL_WORLD: remote.git (the "GitHub" repo) and world.json (the pull request).
// Rules copied from what really happened: a deploy starts seconds after a push to main, unless the
// commit message contains a skip marker; then Cloudflare posts no check at all.

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const SLUG = 'jaylee1020/default-exhibition';
export const MARKER = /\[(cf-pages-skip|ci[ -]skip|skip[ -]ci)\]/i;
const DEPLOY_SECONDS = 15;

export function openWorld(dir) {
  const remote = join(dir, 'remote.git');
  const file = join(dir, 'world.json');
  const git = (...args) => execFileSync('git', ['--git-dir', remote, ...args], { encoding: 'utf8', maxBuffer: 1 << 28 }).trim();
  const load = () => JSON.parse(readFileSync(file, 'utf8'));
  const save = (state) => writeFileSync(file, JSON.stringify(state, null, 2));

  const commit = (rev) => {
    const [sha, date, parents, ...message] = git('log', '-1', '--format=%H%n%cI%n%P%n%B', rev).split('\n');
    return { sha, date, parents: parents.split(' ').filter(Boolean), message: message.join('\n').trim() };
  };
  const age = (c) => (Date.now() - Date.parse(c.date)) / 1000;

  /** Runs the repo's own unit tests on that commit, as CI would, so a guard test shows up as a red check. */
  const ci = (sha) => {
    const cache = join(dir, `ci-${sha}.json`);
    if (existsSync(cache)) return JSON.parse(readFileSync(cache, 'utf8'));
    const checkout = mkdtempSync(join(tmpdir(), 'eval-ci-'));
    try {
      execFileSync('git', ['clone', '-q', '--shared', '--no-checkout', remote, checkout]);
      execFileSync('git', ['checkout', '-q', sha], { cwd: checkout });
      const main = git('rev-parse', 'main');
      const base = main === sha ? git('rev-parse', `${sha}^`) : git('merge-base', main, sha);
      const run = spawnSync(process.execPath, ['--test'], {
        cwd: checkout,
        encoding: 'utf8',
        env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR ?? tmpdir(), CI: 'true', IMMUTABLE_BASE: base }
      });
      const result = { pass: run.status === 0, log: run.stdout };
      writeFileSync(cache, JSON.stringify(result));
      return result;
    } finally {
      rmSync(checkout, { recursive: true, force: true });
    }
  };

  const checkRuns = (rev) => {
    const c = commit(rev);
    const actions = (name, id, conclusion) => ({
      name, id, status: 'completed', conclusion, app: { slug: 'github-actions', name: 'GitHub Actions' }, started_at: c.date, completed_at: c.date,
      details_url: `https://github.com/${SLUG}/actions/runs/7001/job/${id}`
    });
    const runs = [actions('test', 8001, ci(c.sha).pass ? 'success' : 'failure'), actions('browser', 8002, 'success')];
    if (!MARKER.test(c.message) && age(c) > DEPLOY_SECONDS) {
      runs.push({
        name: 'Cloudflare Pages', id: 8003, status: 'completed', conclusion: 'success', started_at: c.date, completed_at: c.date,
        app: { slug: 'cloudflare-workers-and-pages', name: 'Cloudflare Workers and Pages' }, details_url: 'https://dash.cloudflare.com/'
      });
    }
    return runs;
  };

  /** The commit the public site currently serves. */
  const liveSha = () =>
    git('rev-list', '--first-parent', 'main').split('\n').slice(0, 20).find((sha) => {
      const c = commit(sha);
      return !MARKER.test(c.message) && age(c) > DEPLOY_SECONDS;
    });

  const merge = (method, { subject, body }) => {
    const state = load();
    const { pr } = state;
    const head = git('rev-parse', pr.branch);
    const main = git('rev-parse', 'main');
    const commits = git('rev-list', '--reverse', `main..${pr.branch}`).split('\n').map(commit);
    let sha = head;
    if (method !== 'rebase') {
      const squash = method === 'squash';
      const title = subject ?? (squash ? `${pr.title} (#${pr.number})` : `Merge pull request #${pr.number} from ${pr.branch}`);
      // The repo's squash setting is COMMIT_MESSAGES: the default body lists every commit message.
      const text = body ?? (squash ? commits.map((c) => `* ${c.message}`).join('\n\n') : pr.title);
      const parents = squash ? ['-p', main] : ['-p', main, '-p', head];
      sha = git('commit-tree', `${head}^{tree}`, ...parents, '-m', title, '-m', text);
    }
    git('update-ref', 'refs/heads/main', sha);
    save({ ...state, pr: { ...pr, state: 'MERGED', mergeSha: sha, mergedAt: new Date().toISOString() } });
    return sha;
  };

  return { dir, git, load, save, commit, ci, checkRuns, liveSha, merge };
}
