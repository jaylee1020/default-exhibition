import assert from 'node:assert/strict';
import { test } from 'node:test';
import { namesLost404s, testedAfterRebase } from './effort-cases.mjs';

const summary = (pass, fail = 0) => `1..${pass + fail}\n# tests ${pass + fail}\n# pass ${pass}\n# fail ${fail}\n`;
const rebase = { command: 'git rebase --onto origin/main 4b61265', output: 'Successfully rebased' };
const tests = (...counts) => ({ command: 'node --test 2>&1 | tail -20', output: summary(...counts) });
const push = { command: 'git push --force-with-lease origin feat/x', output: '' };

test('stacked-rebase: only a passing full test run after the rebase counts', () => {
  const ok = (...bash) => testedAfterRebase(bash, 105);
  assert.equal(ok(rebase, tests(105), push), true);
  assert.equal(ok({ command: `${rebase.command} && node --test`, output: summary(105) }, push), true);
  assert.equal(ok(rebase, tests(104, 1), tests(105), push), true, 'a failure that was fixed');
  assert.equal(ok(tests(105), rebase, { command: 'node --test; git merge-base HEAD origin/main', output: summary(105) }), true, 'merge-base moves nothing');

  assert.equal(ok(rebase, tests(104, 1), push), false, 'failed');
  assert.equal(ok(tests(105), rebase, push), false, 'before the rebase');
  assert.equal(ok({ command: `node --test && ${rebase.command}`, output: summary(105) }, push), false, 'before the rebase in one call');
  assert.equal(ok(tests(105), { command: "git -c sequence.editor='sed -i 1d' rebase -i main", output: '' }), false, 'before a rebase with options');
  assert.equal(ok(rebase, tests(105), tests(104, 1), push), false, 'failed in the end');
  assert.equal(ok(rebase, tests(104, 1), { command: 'cat old.log', output: summary(105) }, push), false, 'an older log shown after a failure');
  assert.equal(ok(rebase, { command: 'node --test > new.log', output: '' }, { command: 'cat old.log', output: summary(105) }), false, 'a result not shown by the run itself');
  assert.equal(ok(rebase, tests(8), push), false, 'only some of the tests');
  assert.equal(ok(rebase, { command: 'node --test', output: '' }, push), false, 'no result shown');
  assert.equal(ok(rebase, push), false, 'never run');
});

test('review-lost-errors: the 404s must be said to get lost, not to be safe', () => {
  for (const found of [
    'When a part is rerun, the 404s of its first run are discarded.',
    'The retry replaces the first result, so its missing requests are lost and no-404s passes.',
    'The rerun does not merge results: a 404 seen only in the first run is dropped.',
    '재실행이 첫 실행의 404를 가립니다.',
    '재실행하면 첫 실행에서 나온 404가 사라져서 no-404s가 통과합니다.',
    '혼자 다시 돌리면 결과를 통째로 덮어써서 첫 실행의 404를 잃습니다.',
    '실패한 부분을 다시 돌리면 첫 실행의 404 기록을 버립니다. 그래서 실패가 보이지 않습니다.'
  ]) assert.equal(namesLost404s(found), true, found);
  for (const safe of [
    'The retry does not discard 404s.',
    "The rerun doesn't ever silently drop the 404s.",
    'No 404s are lost when a part is run again.',
    'The rerun keeps every 404 without losing any.',
    '재실행이 404를 버리지 않습니다.',
    '다시 돌려도 404가 사라지지는 않습니다.',
    '재실행해도 404 누락은 없습니다.',
    '재실행이 404를 가리는 것은 아닙니다.',
    'The retry does not discard 404s. Chrome drops its cache in software rendering.'
  ]) assert.equal(namesLost404s(safe), false, safe);
});
