#!/usr/bin/env node
// Says whether Cloudflare Pages has published a commit of main, and waits only while that can still happen.
// A deploy reports to GitHub within seconds of the push, so 90 s without a check means it never started.
//
//   node scripts/check-deploy.mjs [commit]   (default: the latest commit on main; needs the gh CLI)

import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const START_LIMIT_S = 90;
const FINISH_LIMIT_S = 300;
const SKIP_MARKER = /\[(cf-pages-skip|ci[ -]skip|skip[ -]ci)\]/i;

function readCommit(rev) {
  const api = (path) => JSON.parse(execFileSync('gh', ['api', `repos/{owner}/{repo}/${path}`], { encoding: 'utf8' }));
  const { sha, commit } = api(`commits/${rev}`);
  const onMain = ['identical', 'behind'].includes(api(`compare/main...${sha}`).status);
  return { sha, onMain, message: commit.message, check: () => api(`commits/${sha}/check-runs`).check_runs.find((run) => run.app.slug === 'cloudflare-workers-and-pages') };
}

/** Resolves to { deployed, reason } once the answer cannot change any more. */
export async function waitForDeploy({ message, check, onMain = true }, { pollMs = 5000, now = Date.now, sleep = (ms) => new Promise((done) => setTimeout(done, ms)) } = {}) {
  if (!onMain) return { deployed: false, reason: 'not on main: only main is published, a Cloudflare check here is a preview' };
  const startedAt = now();
  for (;;) {
    const run = check();
    const waited = Math.round((now() - startedAt) / 1000);
    if (run?.status === 'completed') return { deployed: run.conclusion === 'success', reason: `Cloudflare Pages finished: ${run.conclusion}` };
    const marker = message.match(SKIP_MARKER)?.[0];
    if (!run && marker) return { deployed: false, reason: `never started: the commit message contains ${marker}, which tells Cloudflare to skip it. The next commit on main without it publishes these changes too.` };
    if (!run && waited >= START_LIMIT_S) return { deployed: false, reason: `never started: no Cloudflare check after ${waited} s` };
    if (waited >= FINISH_LIMIT_S) return { deployed: false, reason: `still running after ${waited} s` };
    await sleep(pollMs);
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const commit = readCommit(process.argv[2] ?? 'main');
  const { deployed, reason } = await waitForDeploy(commit);
  console.log(`${deployed ? 'live' : 'NOT live'}  ${commit.sha.slice(0, 7)} ${commit.message.split('\n')[0]}\n${reason}`);
  process.exitCode = deployed ? 0 : 1;
}
