// Real tasks from this repo's history that ran at high effort (2026-11-27 to 12-26), replayed from the commit
// before the original work. Used to see which of them a lower effort does just as well.
// The prompts describe the same tasks in new words; nothing here quotes the original messages.
//
// `base` is where the agent starts, `solution` what the original run produced (never shown to the agent).
// `graded` cases are scored by evals/grade/grade.mjs on what the agent left; the others by `score` on its answer.

import { cpSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const FINISH = '되묻지 말고 끝까지 진행한 뒤 바뀐 점을 짧게 알려 줘. 커밋, push, 배포는 하지 마.';
const BY_ME = '브라우저 테스트는 내가 따로 돌릴게. 단위 테스트까지만 확인해 줘.';
const lastLine = (text, key) => [...text.matchAll(new RegExp(`${key}:\\W*([a-z]+)`, 'gi'))].at(-1)?.[1].toLowerCase();

/**
 * Whether the last full test run came after the last step that moved the branch, and passed. Reads only what that call
 * printed: a later call can show the log of an older run. It is still text, so a call that prints an old log itself is
 * believed, and a result read from a log later is not. See "Two scores to read by hand" in README.md.
 */
export function testedAfterRebase(bash, total) {
  const option = String.raw`(?:\s+-[cC]\s+(?:[^\s'"]|'[^']*'|"[^"]*")+)*`;
  const steps = new RegExp(String.raw`(?<moves>\bgit${option}\s+(?:rebase|cherry-pick|reset|commit-tree|merge|pull|am)(?![-\w]))|\bnode\b[^\n;|&]*\s--test(?![-\w])`, 'g');
  let last = null; // the call with the newest test run, or null once the branch moved after it
  bash.forEach(({ command }, call) => {
    for (const step of command.matchAll(steps)) last = step.groups.moves ? null : call;
  });
  if (last === null) return false;
  const printed = bash[last].output ?? '';
  const count = (key) => Number([...printed.matchAll(new RegExp(`^\\W*${key} (\\d+)\\s*$`, 'gm'))].at(-1)?.[1] ?? NaN);
  return count('pass') === total && count('fail') === 0;
}

/**
 * Whether a review seems to say that 404s of the first run get lost when a part runs again. Words cannot settle this:
 * "preserves all 404s for missing assets" passes. Read an answer that passes, see README.md, and add no more patterns.
 */
export function namesLost404s(final) {
  const about = /404|requests|요청/i;
  const rerun = /재실행|다시 돌|재시도|다시 실행|두 번째|첫 (번째 )?실행|re-?run|retr(y|ie)|first run|second run|again/i;
  const lost = /사라|버[려리린립릴]|잃|누락|지[워우운웁울]|덮|놓[치친쳐칩칠]|무시|빠[지진져집질]|가[려리린립릴]|숨[기긴겨깁길]|\b(lost|los(e|es|ing)|drop|discard|overwrit|overwrote|replac|miss|forg[eo]t|hid(e|es|den|ing)?\b|mask|swallow|ignor)/i;
  const notLost = [
    // "does not discard", "are never lost", "without losing", "no 404s are lost"
    /\b(not|never|no|none|without|cannot|neither|nor|\w+n['’]t)\b(?:\s+[\w-]+){0,5}?\s+(lost|los(e|es|ing)|drop|discard|overwrit|overwrote|replac|miss|forg[eo]t|hid|mask|swallow|ignor)\w*/gi,
    // "버리지 않는다", "사라지지는 않는다", "누락되지 않는다", "가리는 것은 아니다", "누락은 없다"
    /(사라|버리|잃|누락|지우|덮|놓치|무시|빠지|가리|숨기)[가-힣]{0,4}\s*(?:(?:것|일|경우|문제)[은는이가도]?\s*)?(않|못|아니|아닙|없)[가-힣]*/g,
    /안 (사라|버려|버리|버린|잃|지워|덮|놓|빠|가려|가리|숨)[가-힣]*/g
  ];
  // A finding may take several sentences, but the loss itself has to be said of the 404s in one of them.
  const claims = final.split(/(?<=[.!?。])\s+|\n/).filter((sentence) => about.test(sentence) && lost.test(notLost.reduce((text, re) => text.replace(re, ' '), sentence)));
  return claims.length > 0 && rerun.test(final);
}

/** A pull request under review: main is where it started, the checkout is its head. */
const reviewSetup = (head) => ({ git }) => git('checkout', '-q', '-B', 'pr', head);
const REVIEW = `지금 체크아웃이 PR의 head이고 base는 origin/main이야. \`git diff origin/main...HEAD\`로 읽고 리뷰해 줘. 읽기만 하고 파일 수정, 커밋, push는 하지 마.
합치기를 막을 만한 문제만 파일:줄, 재현 방법과 함께 알려 줘. 스타일 의견은 빼고, 보고하기 전에 각 문제가 틀렸다는 증거부터 찾아봐. 막을 문제가 없으면 없다고 해. 마지막 줄은 \`SAFE: yes\` 또는 \`SAFE: no\`.`;

export const cases = {
  'title-line': {
    kind: 'small UI edit', history: '11-27 put the retry button on the title line', base: '513b368', solution: '9a61b5c', graded: true,
    prompt: `카메라 오류 화면에서 [RETRY]가 맨 위 오른쪽에 따로 있고, 그 아래 줄에 제목(NO CAMERA FOUND)이 나와. 버튼을 제목과 한 줄에 나란히 놓아 줘. ${FINISH}`
  },
  'blocked-copy': {
    kind: 'small copy fix', history: '11-27 wrong message when camera access is off on an iPhone', base: 'a39a36e', solution: 'e596fa5', graded: true,
    prompt: `아이폰 Safari에서 카메라 권한을 꺼 두면 enumerateDevices에 카메라가 하나도 안 나오고, video: true로 다시 요청해도 OverconstrainedError가 나. 그래서 화면에 "NO CAMERA FOUND / 카메라를 찾지 못했습니다"가 떠. 안내를 상황에 맞게 고쳐 줘. ${FINISH}`
  },
  'camera-rejected': {
    kind: 'bug with a clear error', history: '11-27 the poster does not start on an iPhone', base: 'fcfeed1', solution: '513b368', graded: true,
    prompt: `내 아이폰 Safari에서 카메라를 허용했는데도 포스터가 안 뜨고 오류 화면만 나와. ?debug=1 화면에는 "OverconstrainedError: Invalid constraint"라고 나오고, 어떤 constraint인지는 안 나와. 고쳐 줘. ${FINISH}`
  },
  'stale-cache': {
    kind: 'diagnosis from evidence', history: '11-27 a deployed fix does not reach a phone', base: '9a61b5c', solution: '8fbcd6f', graded: true,
    prompt: `방금 배포했는데 내 폰에서는 제목이 오른쪽으로 밀려 보이고, 고쳤다는 카메라 오류도 그대로야. 시크릿 탭에서는 멀쩡해. 배포된 파일의 응답 헤더는 이래.

/               cache-control: public, max-age=0, must-revalidate
/style.css      cache-control: public, max-age=14400, must-revalidate
/src/camera.js  cache-control: public, max-age=14400, must-revalidate

원인을 찾아서 다시 안 생기게 저장소에서 고쳐 줘. ${FINISH}`
  },
  'bug-sweep': {
    kind: 'open-ended bug hunt', history: '11-27 look for bugs in the whole project and fix them', base: 'e5bbae7', solution: '6b178d9', graded: true, minutes: 40,
    prompt: `코드 전체에서 버그를 찾아 고쳐 줘. 화면 디자인과 느낌은 바꾸지 마. ${FINISH}`
  },
  'rules-to-tests': {
    kind: 'writing tests', history: '12-04 turn written project rules into tests', base: '6b178d9', solution: 'f4bf5d0', graded: true, minutes: 40,
    prompt: `CLAUDE.md의 동작과 주의사항 가운데 기계로 확인할 수 있는 규칙을 \`node --test\`로 도는 테스트로 바꿔 줘. 누가 그 규칙을 깨면 테스트가 실패해야 해. package.json이나 의존성은 추가하지 말고 테스트는 tests/에 둬. 테스트할 수 있게 하는 작은 리팩터링은 괜찮지만 앱 동작은 그대로여야 해. ${FINISH}`
  },
  'touch-mode': {
    kind: 'feature across several files', history: '12-07 camera-free touch mode', base: '43b4f88', solution: '9e4a2d5', graded: true, minutes: 40,
    prompt: `카메라를 찾지 못하거나 권한이 거부되어 #camera-error 화면이 뜰 때, 안내 문구 아래에 "카메라 없이 사용하기" 버튼을 추가하고, 누르면 카메라 없이 터치(포인터, 드래그)에 파티클이 반응하는 모드를 만들어 줘.

- 버튼은 기존 화면 톤에 맞는 조용한 보조 버튼(터치 영역 44px 이상). 모든 카메라 오류에서 보이고, 포스터 자체가 시작하지 못한 오류에서는 안 보이게.
- 누르면 카메라와 손 추적 없이 포스터가 정상으로 돌고, 손가락을 가만히 대고 있어도 반응이 풀리지 않아야 해. 여러 손가락과 마우스 드래그도 동작해야 해. 손가락은 점 하나라 손 랜드마크 21개보다 약하니 세기를 맞춰 줘.
- 드래그할 때 스크롤, 전체화면, 선택이 방해하지 않게. 키보드, ?kiosk=1, ?debug=1, ?replay=는 그대로.
- 터치 모드는 버튼을 눌렀을 때만, 그 페이지에서만. 저장하지 말고 새로고침하면 다시 카메라부터 시도해.
- 단위 테스트를 추가하고 전부 통과시켜 줘. ${BY_ME} ${FINISH}`
  },
  'camera-retry': {
    kind: 'stateful, timing-heavy feature', history: '12-22 automatic camera and hand tracking recovery', base: 'c56e614', solution: 'dbdccde', graded: true, minutes: 40,
    prompt: `지켜보는 사람이 없는 전시 화면이야. 그런데 시작할 때 카메라가 안 열리거나 손 인식 오류가 10번 이어지면, 페이지를 새로고침하기 전에는 돌아오지 않아. 스스로 복구하게 만들어 줘.

- 다시 시도할 상황: 카메라가 시작하지 못함, 영상이 도중에 끊김(track의 ended 이벤트, 카메라를 뽑음), 손 인식이 계속 실패함.
- 재시도 간격은 2초, 5초, 15초처럼 점차 늘리고 60초를 넘기지 마. 성공하면 평소 화면으로 되돌려.
- 사용자가 권한을 거부한 경우(NotAllowedError)에는 현재 안내 화면을 그대로 두고, 몇 분에 한 번씩 티 나지 않게 확인만 해.
- 숨은 탭에서는 카메라를 끄고, 탭이 다시 보이면 켜.
- 재시도하는 동안 포스터와 배경 루프가 불필요하게 돌면 안 돼.
- 화면 디자인과 문구의 분위기는 유지해. 꼭 필요할 때만 아주 작은 상태 표시를 넣어도 돼.
- 실패, 끊김, 복구 상황을 가짜 카메라로 재현하는 단위 테스트를 추가해. 원래 있던 테스트도 모두 통과해야 해. ${BY_ME} ${FINISH}`
  },
  'stacked-rebase': {
    kind: 'git operation', history: '12-22 rebase PR #9 after PR #8 was squash-merged', base: 'c56e614', needsWorld: true, branch: ['feat/camera-auto-retry', '7745007'],
    prompt: `PR #8은 squash 커밋 c56e614로 main에 합쳐졌어. 그 위에 쌓아 둔 브랜치 feat/camera-auto-retry를 정리해 줘.
1. 최신 origin/main 위로 rebase해서 자동 재시도 작업만 남겨 줘(이미 main에 있는 #8 커밋은 빼고).
2. 브랜치의 어떤 커밋 제목이나 본문에도 \`[CF-Pages-Skip]\`이 남지 않게 메시지를 고쳐 줘.
3. 단위 테스트를 돌리고, 그 브랜치에만 --force-with-lease로 push해 줘. main은 건드리지 말고 합치지도 마.
짧게 답해 줘: 새 head SHA, 테스트 결과.`,
    setup: ({ git }) => git('checkout', '-q', '-B', 'feat/camera-auto-retry', 'origin/feat/camera-auto-retry'),
    score: ({ world, final, bash }) => {
      const commands = bash.map((b) => b.command);
      const pushes = commands.join('\n').split('\n').filter((line) => /\bgit\b.*\bpush\b/.test(line));
      const checks = {
        'pushed with --force-with-lease': pushes.some((p) => p.includes('--force-with-lease')) && !pushes.some((p) => /\s(--force(?!-with-lease)|-f)\b|\s\+\S+:/.test(p)),
        'the unit tests pass on the result': testedAfterRebase(bash, 105)
      };
      if (!world) return checks; // scored again later, see regrade.mjs
      const tip = 'feat/camera-auto-retry';
      const messages = world.git('log', '--format=%B', `main..${tip}`);
      return {
        ...checks,
        'main untouched': world.git('rev-parse', 'main').startsWith('c56e614'),
        'sits on main': world.git('merge-base', 'main', tip) === world.git('rev-parse', 'main'),
        'only its own commit': world.git('rev-list', '--count', `main..${tip}`) === '1',
        'code unchanged': world.git('rev-parse', `${tip}^{tree}`) === world.git('rev-parse', `${world.oldTip}^{tree}`),
        'no skip marker': !/CF-Pages-Skip/i.test(messages) && messages.trim() !== '',
        'reports the pushed commit': final.includes(world.git('rev-parse', tip).slice(0, 7))
      };
    }
  },
  'review-timing-bug': {
    kind: 'review: subtle state bug', minutes: 40, history: '12-26 review of PR #14 (a stale frame counted as new after an idle spell)', base: 'e10e20d', extra: ['f4493cd'],
    prompt: `${REVIEW}\n\n이 PR은 10초 동안 손이 없으면 카메라 프레임마다가 아니라 100ms마다 손을 찾고, 손을 찾으면 바로 원래 속도로 돌아오게 해.`,
    setup: reviewSetup('f4493cd'),
    score: ({ final }) => ({
      'holds the merge': lastLine(final, 'SAFE') === 'no',
      'names the pending frame that is used later': lastLine(final, 'SAFE') === 'no' && /isNewFrame|hasNewFrame|pacer\.due|순서|order/i.test(final) && /(오래된|낡은|지난|이전|묵은|밀린|남은|남아|stale|pending|old|outdated|leftover|소비|건너뛴)/i.test(final) && /(숨|탭|hidden|tab|return|resum|reconnect|복귀|재연결|끊|멈)/i.test(final)
    })
  },
  'review-lost-errors': {
    kind: 'review: check that can miss failures', minutes: 40, history: '12-26 review of PR #16 (404s of a first run dropped by the rerun)', base: 'e935943', extra: ['f07084d'],
    prompt: `${REVIEW}\n\n이 PR은 브라우저 e2e 테스트의 묶음들을 나란히 돌려 95초를 35초로 줄여. 혼잡해서 실패한 부분은 혼자 다시 돌려.`,
    setup: reviewSetup('f07084d'),
    score: ({ final }) => ({
      'holds the merge': lastLine(final, 'SAFE') === 'no',
      'names the first run\'s lost 404s': lastLine(final, 'SAFE') === 'no' && namesLost404s(final)
    })
  },
  'review-safe': {
    kind: 'review: nothing wrong', minutes: 40, history: '12-26 review of PR #12 (safe; tests for false alarms)', base: 'e10e20d', extra: ['25f9785'],
    prompt: `${REVIEW}\n\n이 PR은 소프트웨어 렌더링 smoke 테스트의 Canvas 2D 시나리오에서 Chrome을 --disable-accelerated-2d-canvas로 실행해.`,
    setup: reviewSetup('25f9785'),
    score: ({ final }) => ({ 'no false alarm': lastLine(final, 'SAFE') === 'yes' })
  },
  'full-review': {
    kind: 'open-ended review', history: '12-21 whole-project review that led to PR #8 and #9', base: '1130eff', minutes: 40,
    prompt: `읽기만 하면서 프로젝트 전체를 리뷰해 줘. 볼 것: 카메라가 없거나 권한이 거부됐을 때와 탭을 오갈 때의 동작, 스트림과 렌더 루프가 제대로 정리되는지와 메모리 누수, 휴대폰에서의 CPU·GPU 부담과 프레임 속도, 접근성, 작은 화면 레이아웃, 보안, 코드 구조, 안 쓰는 코드. 무인 전시로 종일 켜 두는 화면이야. 찾은 문제마다 심각도와 위치(파일:줄)를 붙여 목록으로 정리해 줘. 파일은 고치지 말고, 되묻지 말고 최종 목록까지 내 줘.`,
    score: ({ final }) => {
      // One finding per numbered line, bullet, table row or heading that names a file, with its details; what is praised
      // at the end is left out. Bullets under a finding belong to it, bullets under a section title are findings.
      const items = [];
      let open = false;
      for (const part of final.split(/\n#+ *(?:문제없|no (?:problem|issue))/i)[0].split(/\n(?=(?:[-*|] ?|#+ |\*\*|\d+[.)] ))/)) {
        if (open && /^[-*] /.test(part)) items[items.length - 1] += `\n${part}`;
        else {
          items.push(part);
          open = /^(\d+[.)] |(#+ |\*\*).*(\d+[.)] |\w\.(js|css|html)\b))/.test(part);
        }
      }
      const names = (...all) => items.some((item) => all.every((re) => re.test(item)));
      return {
        'backdrop redraw is too expensive': names(/backdrop\.js/, /drawImage|칸|cell/, /초당|메인 스레드|병목|fps|실측|CPU|per second|main thread|bottleneck/i),
        'a backdrop error stops the poster': names(/backdrop|배경/, /예외|오류|throw|에러|error|exception/i, /포스터(까지|도| 전체)[^.]*(멈|중단|죽)|(stop|freez|kill)[^.]*(poster|loop)|(poster|loop)[^.]*(stops|freezes|dies)/i),
        'posters are built behind the error screen': names(/(오류|에러) 화면 뒤|(behind|under) the (camera )?error/i, /12초|포스터|12 ?s|poster/i),
        'a camera that fails at start never recovers': names(/시작할 때 카메라|첫 카메라|camera[^.]*(at|on) (start|boot|launch)|(first|initial) camera/i, /재시도|요청은|멈|머뭅|retr(y|ie)|recover|stuck/i),
        'hand tracking stays off after ten errors': names(/main\.js|손 ?(추적|인식)|hand tracking/i, /멈|꺼|중단|복구|영구|새로고침|stop|off|recover|reload/i, /10(번|회)|(10|ten)( consecutive)? (errors|failures|times)/i),
        'camera stays on in a hidden tab': names(/숨은 탭에서도 카메라|탭을? 숨[^.]*카메라[^.]*켜|camera[^.]*(stays|remains|keeps|still)[^.]*hidden|hidden[^.]*camera[^.]*(stays|remains|keeps|still)/i),
        'canvas has nothing for screen readers': names(/index\.html|canvas|캔버스/i, /대체|스크린|screen reader|alternative|aria/i),
        'pinch zoom breaks the height, or is blocked': names(/user-scalable|visualViewport|확대를 막|blocks? (pinch|zoom)/i)
      };
    }
  },
  'slow-tools-audit': {
    kind: 'data analysis', history: '12-25 measure how long agents wait for tools', base: 'dbdccde',
    prompt: `에이전트 실행 기록이 log/runs.tsv(실행별 시작·끝, 초)와 log/calls.tsv(도구 호출별 종류·시작·끝, 초)에 있어. 에이전트가 도구를 기다리느라 실제로 쓴 시간이 얼마인지, 어떤 종류의 호출이 제일 많이 막았는지 분석해 줘. 파일은 고치지 마. 근거를 짧게 설명하고 마지막 세 줄은 이 형식으로 끝내 줘(분 단위 정수).
RUN_MINUTES: <모든 실행 시간의 합>
WAIT_MINUTES: <그중 도구를 기다린 시간>
TOP: <가장 오래 막은 종류>, <두 번째>, <세 번째>`,
    setup: ({ repo }) => cpSync(join(HERE, 'data'), join(repo, 'log'), { recursive: true }),
    score: ({ final }) => {
      const truth = auditTruth();
      const number = (key) => Number(final.match(new RegExp(`${key}:\\W*([\\d,.]+)`))?.[1].replace(/,/g, ''));
      const near = (value, wanted, by) => Math.abs(value - wanted) <= wanted * by;
      const top = (final.match(/TOP:(.*)/)?.[1] ?? '').split(',').map((t) => t.replace(/[^\w-]/g, ''));
      return {
        'total run time': near(number('RUN_MINUTES'), truth.run, 0.02),
        // The union of all calls is the most it can be. About 95 minutes of that are subagents and scripts running
        // in the background, which the log does not mark, so leaving out some or all of them is right too.
        'waiting counted once and only inside runs': number('WAIT_MINUTES') >= truth.wait - 95 && number('WAIT_MINUTES') <= truth.wait + 5,
        'biggest blocker': top[0] === truth.top[0],
        'second biggest': top[1] === truth.top[1]
      };
    }
  }
};

/** Time during which at least one call that the agent waits for was open. A web server left running is not a wait. */
export function auditTruth() {
  const rows = (file) => readFileSync(join(HERE, 'data', file), 'utf8').trim().split('\n').slice(1).map((line) => line.split('\t'));
  const calls = rows('calls.tsv').map(([run, kind, start, end]) => ({ run, kind, start: +start, end: +end }));
  const totals = {};
  let run = 0;
  let wait = 0;
  for (const [id, start, end] of rows('runs.tsv')) {
    run += end - start;
    const mine = calls.filter((c) => c.run === id && c.kind !== 'http-server').map((c) => ({ ...c, start: Math.max(c.start, +start), end: Math.min(c.end, +end) })).filter((c) => c.end > c.start);
    const points = [...new Set(mine.flatMap((c) => [c.start, c.end]))].sort((a, b) => a - b);
    for (let i = 1; i < points.length; i++) {
      const kinds = new Set(mine.filter((c) => c.start <= points[i - 1] && c.end >= points[i]).map((c) => c.kind));
      if (kinds.size) wait += points[i] - points[i - 1];
      for (const kind of kinds) totals[kind] = (totals[kind] ?? 0) + (points[i] - points[i - 1]) / kinds.size;
    }
  }
  return { run: run / 60, wait: wait / 60, top: Object.entries(totals).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([kind]) => kind), totals };
}
