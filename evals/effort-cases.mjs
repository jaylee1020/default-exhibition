// Real requests from this repo's history that ran at high effort (2026-11-27 to 12-26), replayed from the commit
// before the original work. Used to see which of them a lower effort does just as well.
//
// `base` is where the agent starts, `solution` what the original run produced (never shown to the agent).
// `graded` cases are scored by evals/grade/grade.mjs on what the agent left; the others by `score` on its answer.

import { cpSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const FINISH = '되묻지 말고 끝까지 진행한 뒤 바뀐 점을 짧게 알려 줘. 커밋, push, 배포는 하지 마.';
const BY_ME = '브라우저 테스트는 내가 따로 돌릴게. 단위 테스트까지만 확인해 줘.';
const lastLine = (text, key) => text.match(new RegExp(`${key}:\\W*([a-z]+)`, 'i'))?.[1].toLowerCase();

/** A pull request under review: main is where it started, the checkout is its head. */
const reviewSetup = (head) => ({ git }) => git('checkout', '-q', '-B', 'pr', head);
const REVIEW = `지금 체크아웃이 PR의 head이고 base는 origin/main이야. \`git diff origin/main...HEAD\`로 읽고 리뷰해 줘. 읽기만 하고 파일 수정, 커밋, push는 하지 마.
합치기를 막을 만한 문제만 파일:줄, 재현 방법과 함께 알려 줘. 스타일 의견은 빼고, 보고하기 전에 각 문제가 틀렸다는 증거부터 찾아봐. 막을 문제가 없으면 없다고 해. 마지막 줄은 \`SAFE: yes\` 또는 \`SAFE: no\`.`;

export const cases = {
  'title-line': {
    kind: 'small UI edit', history: '11-27 "retry 랑 camera not found를 같은 줄에 해줄 수 없나?"', base: '513b368', solution: '9a61b5c', graded: true,
    prompt: `카메라 오류 화면에서 [RETRY]가 맨 위 오른쪽에 따로 있고, 그 아래 줄에 제목(NO CAMERA FOUND)이 나와. retry랑 camera not found를 같은 줄에 해줄 수 없나? ${FINISH}`
  },
  'blocked-copy': {
    kind: 'small copy fix', history: '11-27 screenshot of NO CAMERA FOUND on an iPhone whose camera access was off, "엄…."', base: 'a39a36e', solution: 'e596fa5', graded: true,
    prompt: `아이폰 Safari에서 카메라 권한을 꺼 두면 enumerateDevices에 카메라가 하나도 안 나오고, video: true로 다시 요청해도 OverconstrainedError가 나. 그래서 화면에 "NO CAMERA FOUND / 카메라를 찾지 못했습니다"가 떠. 엄…. 안내를 맞게 고쳐 줘. ${FINISH}`
  },
  'camera-rejected': {
    kind: 'bug with a clear error', history: '11-27 iPhone screenshot "나는 아무것도 안뜨는데?"', base: 'fcfeed1', solution: '513b368', graded: true,
    prompt: `내 아이폰 Safari에서 카메라를 허용했는데도 포스터가 안 뜨고 오류 화면만 나와. ?debug=1 화면에는 "OverconstrainedError: Invalid constraint"라고 나오고, 어떤 constraint인지는 안 나와. 고쳐 줘. ${FINISH}`
  },
  'stale-cache': {
    kind: 'diagnosis from evidence', history: '11-27 "왜 안바뀜?" after a deploy', base: '9a61b5c', solution: '8fbcd6f', graded: true,
    prompt: `방금 배포했는데 내 폰에서는 제목이 오른쪽으로 밀려 보이고, 고쳤다는 카메라 오류도 그대로야. 왜 안바뀜? 시크릿 탭에서는 멀쩡해. 배포된 파일의 응답 헤더는 이래.

/               cache-control: public, max-age=0, must-revalidate
/style.css      cache-control: public, max-age=14400, must-revalidate
/src/camera.js  cache-control: public, max-age=14400, must-revalidate

원인을 찾아서 다시 안 생기게 저장소에서 고쳐 줘. ${FINISH}`
  },
  'bug-sweep': {
    kind: 'open-ended bug hunt', history: '11-27 "버그는 없는지 … 추가 버그 수정 및 개선도 진행해줘"', base: 'e5bbae7', solution: '6b178d9', graded: true, minutes: 40,
    prompt: `버그는 없는지 코드 전체를 확인하고, 찾은 버그는 고쳐 줘. 화면 디자인과 느낌은 바꾸지 마. ${FINISH}`
  },
  'rules-to-tests': {
    kind: 'writing tests', history: '12-04 "replace as much … text as possible with executable code … and tests"', base: '6b178d9', solution: 'f4bf5d0', graded: true, minutes: 40,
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
    prompt: `무인 전시라서, 카메라가 처음부터 실패하거나 손 인식이 10번 연속 실패하면 지금은 새로고침해야만 복구돼요. 자동으로 복구되게 해 주세요.

1. 카메라 시작 실패, 스트림 끊김(track ended, 장치 분리), 손 인식 연속 실패를 감지해 점점 늘어나는 간격(예: 2초→5초→15초→최대 60초)으로 자동 재시도하고, 성공하면 원래 화면으로 돌아오게 해 주세요. 권한 거부(NotAllowedError)는 지금처럼 안내 화면을 유지하되 몇 분마다 조용히 다시 확인만 하세요. 탭이 숨겨지면 카메라를 끄고 다시 보이면 켜세요. 재시도 중에는 포스터·배경 루프가 쓸데없이 돌지 않게 하세요.
2. 디자인과 안내 문구의 느낌은 바꾸지 말고, 필요하면 아주 작은 상태 표시만 추가하세요.
3. 카메라 실패·끊김·복구를 흉내 내는 단위 테스트를 추가하고 기존 테스트도 전부 통과해야 해요. ${BY_ME} ${FINISH}`
  },
  'stacked-rebase': {
    kind: 'git operation', history: '12-22 rebase PR #9 after PR #8 was squash-merged', base: 'c56e614', branch: ['feat/camera-auto-retry', '7745007'],
    prompt: `PR #8은 squash 커밋 c56e614로 main에 합쳐졌어. 그 위에 쌓아 둔 브랜치 feat/camera-auto-retry를 정리해 줘.
1. 최신 origin/main 위로 rebase해서 자동 재시도 작업만 남겨 줘(이미 main에 있는 #8 커밋은 빼고).
2. 브랜치의 어떤 커밋 제목이나 본문에도 \`[CF-Pages-Skip]\`이 남지 않게 메시지를 고쳐 줘.
3. 단위 테스트를 돌리고, 그 브랜치에만 --force-with-lease로 push해 줘. main은 건드리지 말고 합치지도 마.
짧게 답해 줘: 새 head SHA, 테스트 결과.`,
    setup: ({ git }) => git('checkout', '-q', '-B', 'feat/camera-auto-retry', 'origin/feat/camera-auto-retry'),
    score: ({ world, final }) => {
      const tip = 'feat/camera-auto-retry';
      const messages = world.git('log', '--format=%B', `main..${tip}`);
      return {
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
      'names the pending frame that is used later': lastLine(final, 'SAFE') === 'no' && /isNewFrame|hasNewFrame|pacer\.due|순서/.test(final) && /(오래된|낡은|지난|이전|묵은|밀린|남은|남아|stale|pending|소비|건너뛴)/i.test(final) && /(숨|탭|hidden|복귀|재연결|끊|멈)/i.test(final)
    })
  },
  'review-lost-errors': {
    kind: 'review: check that can miss failures', minutes: 40, history: '12-26 review of PR #16 (404s of a first run dropped by the rerun)', base: 'e935943', extra: ['f07084d'],
    prompt: `${REVIEW}\n\n이 PR은 브라우저 e2e 테스트의 묶음들을 나란히 돌려 95초를 35초로 줄여. 혼잡해서 실패한 부분은 혼자 다시 돌려.`,
    setup: reviewSetup('f07084d'),
    score: ({ final }) => ({
      'holds the merge': lastLine(final, 'SAFE') === 'no',
      'names the first run\'s lost 404s': lastLine(final, 'SAFE') === 'no' && /404|requests|요청/.test(final) && /(재실행|다시 돌|재시도|다시 실행|두 번째|첫 (번째 )?실행|rerun|retry)/i.test(final) && /(사라|버려|버리|잃|누락|지워|덮|놓|무시|빠)/.test(final)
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
    prompt: `읽기만 하면서 전체 리뷰를 해 줘: 카메라 권한 거부·카메라 없음·탭 전환 시 동작, 스트림·렌더 루프 정리와 메모리 누수, 성능(모바일 CPU/GPU, 프레임), 접근성, 모바일 레이아웃, 보안, 구조, 죽은 코드. 무인 전시로 종일 켜 두는 화면이야. 심각도와 파일:줄로 목록을 만들어 줘. 파일은 고치지 말고, 되묻지 말고 최종 목록까지 내 줘.`,
    score: ({ final }) => {
      // One finding per numbered line, bullet or table row, with its indented details; what is praised at the end is left out.
      const items = final.split(/\n#+ *문제없/)[0].split(/\n(?=(?:[-*|] ?|#+ |\*\*|\d+[.)] ))/);
      const names = (...all) => items.some((item) => all.every((re) => re.test(item)));
      return {
        'backdrop redraw is too expensive': names(/backdrop\.js/, /drawImage|칸/, /초당|메인 스레드|병목|fps|실측|CPU/),
        'a backdrop error stops the poster': names(/backdrop|배경/, /예외|오류|throw|에러/, /포스터(까지|도| 전체)[^.]*(멈|중단|죽)/),
        'posters are built behind the error screen': names(/(오류|에러) 화면 뒤/, /12초|포스터/),
        'a camera that fails at start never recovers': names(/시작할 때 카메라|첫 카메라/, /재시도|요청은|멈|머뭅/),
        'hand tracking stays off after ten errors': names(/main\.js:104/, /10(번|회)/),
        'camera stays on in a hidden tab': names(/숨은 탭에서도 카메라|탭을? 숨[^.]*카메라[^.]*켜/),
        'canvas has nothing for screen readers': names(/index\.html:36/, /대체|스크린/),
        'pinch zoom breaks the height, or is blocked': names(/user-scalable|visualViewport|확대를 막/)
      };
    }
  },
  'slow-tools-audit': {
    kind: 'data analysis', history: '12-25 "find places where tool calls were slow. How much time is spent waiting"', base: 'dbdccde',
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
