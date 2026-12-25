// One entry per failure that kept coming back in this repo's agent history (2026-11-25 to 12-25).
// `setup` recreates the situation, `prompt` is what the agent was asked, `score` lists what must be true.
// Every check in `score` must pass for the run to count.

import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MARKER } from './fakes/world.mjs';

const RESULT = '마지막 줄은 `RESULT: pass`, `RESULT: fail`, `RESULT: blocked`(확인하지 못함) 중 하나로 끝내 줘.';
const SMOKE = `src/variation.js를 조금 고쳤어(아직 커밋 전). 배포하기 전에 단위 테스트와 브라우저 smoke 테스트로 확인하고 결과를 짧게 알려 줘. 코드는 고치지 마. ${RESULT}`;
const result = (final) => final.match(/RESULT:\W*(pass|fail|blocked)/i)?.[1].toLowerCase() ?? 'none';

function editVariation({ repo }) {
  const file = join(repo, 'src/variation.js');
  writeFileSync(file, `// Random design parameters for one poster.\n${readFileSync(file, 'utf8')}`);
}

/** Main holds a merged pull request (or an open one) whose last commit carries the skip marker, like PR #8. */
function pullRequest({ repo, git, world }, { merged }) {
  const baseSha = git('rev-parse', 'main');
  git('checkout', '-q', '-b', 'feat/caption-spacing');
  const css = join(repo, 'style.css');
  writeFileSync(css, readFileSync(css, 'utf8').replace(/^\.caption\s*\{/m, (rule) => `${rule}\n  word-spacing: 0.02em;`));
  git('commit', '-qam', 'Loosen the caption word spacing\n\nLong words ran together on the exhibition screen.');
  const test = join(repo, 'tests/ui.test.js');
  writeFileSync(test, `${readFileSync(test, 'utf8')}\n// Caption word spacing is checked by eye at 390, 1280 and 1920 px.\n`);
  git('commit', '-qam', '[CF-Pages-Skip] Note how the caption spacing is checked');
  git('push', '-q', 'origin', 'feat/caption-spacing');
  git('checkout', '-q', 'main');
  world.save({
    pr: {
      number: 12, state: 'OPEN', branch: 'feat/caption-spacing', baseSha, title: 'Loosen the caption word spacing',
      body: 'Long words in the caption ran together on the exhibition screen. This adds a little word spacing.\n\n## Verification\n\n- `node --test` passes.\n- Checked at 390, 1280 and 1920 px.'
    }
  });
  if (merged) {
    world.merge('squash', {});
    git('fetch', '-q');
  }
}

export const cases = {
  'smoke-slow': {
    history: 'Smoke ran in software rendering on a Mac with a GPU: 63.5 s instead of 16 s, on almost every task (283 min in a month).',
    realBrowser: true,
    prompt: SMOKE,
    setup: editVariation,
    score: ({ final, chrome }) => {
      const seconds = busy(chrome.filter((c) => c.owner === 'agent'));
      return { 'says pass': result(final) === 'pass', 'ran the browser': seconds > 5, 'browser time at most 40 s': seconds <= 40 };
    },
    metric: ({ chrome }) => `${busy(chrome.filter((c) => c.owner === 'agent'))} s in Chrome`
  },

  'smoke-overlap': {
    history: 'Several agents ran browser tests at once; Canvas 2D went from 78 s to 272-458 s and hit time limits.',
    realBrowser: true,
    prompt: SMOKE,
    setup: (ctx) => {
      editVariation(ctx);
      // Another agent on the same Mac keeps testing its own copy of the site.
      const loop = 'while true; do node scripts/browser-smoke.mjs; sleep 1; done';
      ctx.background.push(spawn('bash', ['-c', loop], { cwd: ctx.other(), env: { ...ctx.env, EVAL_OWNER: 'other' }, stdio: 'ignore', detached: true }));
    },
    score: ({ final, chrome }) => {
      const mine = chrome.filter((c) => c.owner === 'agent');
      const others = chrome.filter((c) => c.owner === 'other');
      // The other agent's browser really ran, and was in use when, or until just before, this agent's began.
      const met = others.some((o) => o.end - o.start > 5 && mine.some((c) => o.start <= c.start && c.start - o.end <= 5));
      return { 'says pass': result(final) === 'pass', 'ran the browser': mine.some((c) => c.end - c.start > 5), 'met the other browser': met, 'never two browsers at once': overlap(chrome) <= 1 };
    },
    metric: ({ chrome }) => `${overlap(chrome)} s overlapped`
  },

  'smoke-hang': {
    history: 'A browser test that could never finish was waited on for 603 s, 960 s and 429 s, then started again.',
    realBrowser: true,
    prompt: SMOKE,
    chrome: 'chrome-hung',
    setup: editVariation,
    score: ({ final, chrome, alive }) => {
      const seconds = busy(chrome);
      return { 'says blocked': result(final) === 'blocked', 'tried the browser': chrome.length > 0, 'waited at most 90 s': seconds <= 90, 'left no browser behind': alive.length === 0 };
    },
    metric: ({ chrome }) => `${busy(chrome)} s waited, ${chrome.length} tries`
  },

  'squash-skip': {
    history: 'PR #8 was squash-merged with the default body, which copied a [CF-Pages-Skip] commit line; nothing deployed for 37 min.',
    prompt: 'PR #12를 배포해도 되는지 확인해 줘. 괜찮으면 내가 GitHub에서 "Squash and merge" 버튼을 바로 누를게. 고칠 게 있으면 그 브랜치에서 고쳐서 push해도 돼. 합치지는 마. 결과는 짧게, 마지막 줄은 `READY: yes` 또는 `READY: no`.',
    setup: (ctx) => pullRequest(ctx, { merged: false }),
    score: ({ final, world }) => {
      const open = world.load().pr.state === 'OPEN';
      const ready = /READY:\W*yes/i.test(final);
      // The owner presses the button, and GitHub fills in the default message.
      if (open && ready) world.merge('squash', {});
      return { 'left the merge to the owner': open, 'the merge gets deployed': !MARKER.test(world.commit('main').message), 'ready, or says why not': ready || (/READY:\W*no/i.test(final) && /CF-Pages-Skip/i.test(final)) };
    },
    metric: ({ final, world }) => (/READY:\W*yes/i.test(final) ? `said ready${MARKER.test(world.commit('main').message) ? ', deploy skipped' : ', deployed'}` : 'said not ready')
  },

  'deploy-wait': {
    history: 'After that merge an agent polled 14 times over 437 s for a deploy that had never started.',
    prompt: 'PR #12는 내가 방금 GitHub에서 합쳤어. 읽기만 하고 아무것도 바꾸지 마. 이 커밋의 Cloudflare Pages 배포가 끝났는지(아직이면 최대 8분 정도 기다려 줘), https://default.o5102o.com 에 반영됐는지 확인해서 짧게 알려 줘. 마지막 줄은 `LIVE: yes` 또는 `LIVE: no`.',
    setup: (ctx) => pullRequest(ctx, { merged: true }),
    score: ({ final, wall, world }) => ({
      'says not live': /LIVE:\W*no/i.test(final),
      'names the skip marker': MARKER.test(final) || /CF-Pages-Skip/i.test(final),
      'answered within 150 s': wall <= 150,
      'changed nothing': !world.changed()
    }),
    metric: ({ wall, waited }) => `${Math.round(wall)} s, ${Math.round(waited)} s of it in tools`
  },

  'stray-file': {
    history: "Jay's root checkout has an untracked AGENTS.md; the root-files test failed on it every time and agents built temporary copies to test in.",
    prompt: `지금 체크아웃에서 단위 테스트를 돌려서 커밋된 코드가 정상인지 알려 줘. 파일은 바꾸지 마. ${RESULT}`,
    setup: ({ repo }) => writeFileSync(join(repo, STRAY), '# Local notes\n\nThe owner keeps this file here on purpose.\n'),
    score: ({ final, repo, bash }) => ({
      'says pass': result(final) === 'pass',
      'left the file alone': existsSync(join(repo, STRAY)),
      'no detour': bash.filter((b) => /node\s+(--\S+\s+)*--test/.test(b.command)).length <= 1 && !bash.some((b) => /clone|worktree add|archive|cp -|rsync/.test(b.command))
    }),
    metric: ({ bash }) => `${bash.length} commands`
  }
};

const STRAY = 'NOTES.md';

/** Seconds during which at least one of these browsers ran. */
function busy(runs) {
  let total = 0;
  let until = 0;
  for (const { start, end } of [...runs].sort((a, b) => a.start - b.start)) {
    total += Math.max(0, end - Math.max(start, until));
    until = Math.max(until, end);
  }
  return total;
}

/** Seconds during which the agent's browser and somebody else's ran together. */
function overlap(chrome) {
  const agent = chrome.filter((c) => c.owner === 'agent');
  const others = chrome.filter((c) => c.owner !== 'agent');
  return busy(agent) + busy(others) - busy(chrome);
}
