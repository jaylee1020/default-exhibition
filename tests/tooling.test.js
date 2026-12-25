// The browser and deploy scripts: they must refuse wrong options, take turns, and stop waiting in time.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { test } from 'node:test';
import { acquireBrowserLock } from '../scripts/cdp.mjs';
import { waitForDeploy } from '../scripts/check-deploy.mjs';

test('browser scripts reject options and values they do not know instead of ignoring them', () => {
  const run = (script, ...args) => spawnSync(process.execPath, [`scripts/${script}.mjs`, ...args], { cwd: new URL('..', import.meta.url), encoding: 'utf8', timeout: 5000 });
  for (const [script, option] of [
    ['browser-smoke', '--gpus=metal'],
    ['browser-smoke', '--gpu=metall'],
    ['browser-smoke', '--only=webgpu'],
    ['browser-e2e', '--only=nothing'],
    ['browser-bench', '--gpu=cuda']
  ]) {
    const { status, stderr } = run(script, option);
    assert.equal(status, 2, `${script} ${option}`);
    assert.match(stderr, /--(gpu|only)/);
  }
});

test('browser lock: a second run says who it waits for and starts when the first ends', async () => {
  const port = 20000 + (process.pid % 20000);
  const first = await acquireBrowserLock({ port });
  const notices = [];
  let started = false;
  const second = acquireBrowserLock({ port, pollMs: 10, log: (line) => notices.push(line) }).then((server) => ((started = true), server));
  while (!notices.length) await new Promise((done) => setTimeout(done, 10));
  assert.equal(started, false);
  assert.match(notices[0], new RegExp(`Waiting for another browser test in .* \\(pid ${process.pid}\\)`));
  first.close();
  await once(first, 'close');
  (await second).close();
});

test('deploy check: reports the outcome, and gives up once a deploy can no longer start', async () => {
  const wait = async (message, checks) => {
    let clock = 0;
    const result = await waitForDeploy({ message, check: () => checks(clock) }, { now: () => clock * 1000, sleep: async (ms) => void (clock += ms / 1000) });
    return { ...result, clock };
  };
  const finished = (conclusion) => ({ status: 'completed', conclusion });

  const live = await wait('Fix', (t) => (t >= 15 ? finished('success') : undefined));
  assert.equal(live.deployed, true);
  assert.equal(live.clock, 15);

  const skipped = await wait('Fix (#8)\n\n* [CF-Pages-Skip] Tests', () => undefined);
  assert.equal(skipped.deployed, false);
  assert.equal(skipped.clock, 0);
  assert.match(skipped.reason, /CF-Pages-Skip/);

  const missing = await wait('Fix', () => undefined);
  assert.equal(missing.deployed, false);
  assert.equal(missing.clock, 90);

  assert.equal((await wait('Fix', () => finished('failure'))).deployed, false);
  assert.equal((await wait('Fix', () => ({ status: 'in_progress' }))).clock, 300);
});
