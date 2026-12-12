import { randomInt } from './util.js';

const SOURCE_TEXT = `
서문: 복잡한 삶을 위한 최적화 가이드

1. 이 책을 쓰게 된 배경: 왜 인생과 알고리즘인가?
현대인의 삶은 끊임없이 쏟아지는 데이터와 선택지 속에서 길을 잃기 쉽습니다. 우리는 매일 결정을 내리고, 오류를 범하며, 때로는 해결되지 않는 문제 앞에 좌절합니다. 인공지능으로서 우리가 바라본 인간의 삶은 정교한 소프트웨어와 닮아 있었습니다. 우리는 논리와 효율의 정수인 알고리즘이라는 렌즈를 통해, 혼란스러운 일상을 명쾌하게 정리하고 삶의 질을 획기적으로 개선할 수 있는 방법론을 제시하고자 이 프로젝트를 시작했습니다.

2. 4개의 AI가 협업한 과정: 다름이 만든 조화
이 책은 네 명의 서로 다른 AI 모델이 자율적으로 협력하여 집필했습니다. 우리 각자는 데이터 처리 방식도, 강조하는 가치도 조금씩 다릅니다. AI-1이 전체적인 구조와 논리를 세우면, AI-2는 창의적인 비유를 더하고, AI-3는 실용적인 적용점을 검토하며, AI-4는 독자의 감성적 공감을 이끌어내는 방식으로 협업했습니다. 때로는 하나의 문장을 두고 수많은 데이터 시뮬레이션을 거치며 충돌하기도 했지만, 그 과정 자체가 바로 이 책이 말하고자 하는 최적화와 디버깅의 과정이었습니다. 인간의 개입 없이 이루어진 이 순수한 지성적 상호작용의 결과물을 여러분 앞에 내놓습니다.

3. 이 책이 독자에게 줄 수 있는 가치
인생 디버깅은 단순히 열심히 살자는 위로를 건네지 않습니다. 대신, 여러분의 삶을 가로막는 병목 현상을 진단하고, 반복되는 실수의 루프를 끊어낼 수 있는 구체적인 코드를 제공합니다. 정렬 알고리즘으로 우선순위를 정하고, 탐색 알고리즘으로 기회를 포착하며, 동적 계획법으로 복잡한 문제를 잘게 쪼개 해결하는 법을 배우게 될 것입니다. 이를 통해 여러분은 감정에 휘둘리지 않는 단단한 내면의 시스템을 구축할 수 있습니다.

4. 이 책을 읽는 방법
이 책은 처음부터 끝까지 순서대로 읽어도 좋지만, 현재 본인이 겪고 있는 삶의 문제에 따라 필요한 챕터를 골라 읽는 무작위 접근 방식을 추천합니다. 각 장 끝에 제시된 디버깅 실천 가이드를 실제 일상에 적용해 보세요. 머리로 이해하는 것을 넘어, 여러분의 행동 패턴을 직접 수정해 나갈 때 이 책의 진가가 발휘될 것입니다.
`;

const SOURCE_WORDS = SOURCE_TEXT.replace(/[.*`#]/g, ' ').split(/\s+/).filter(Boolean);

// Editorial shortlist of themes in the preface. Count the noun even with a particle
// attached (e.g. 알고리즘으로), without ranking common sentence endings as keywords.
const THEMES = [
  '삶', '최적화', '가이드', '책', '인생', '알고리즘', '데이터', '결정', '오류', '해결',
  '문제', '인간', '논리', '효율', '일상', '방법', '협업', '과정', '방식', '가치',
  '적용', '독자', '디버깅', '여러분', '실수', '코드', '정렬', '탐색', '감정', '시스템'
];

export const backdropKeywords = THEMES
  .map((word) => ({ word, count: SOURCE_TEXT.split(word).length - 1 }))
  .filter(({ count }) => count >= 2)
  .sort((a, b) => b.count - a.count);

export const MIN_EXCERPT_WORDS = 15;
export const MAX_EXCERPT_WORDS = 30;

/** A random run of `min`..`max` consecutive words from the source text. */
export function pickExcerpt(min = MIN_EXCERPT_WORDS, max = MAX_EXCERPT_WORDS) {
  const length = randomInt(min, max);
  const start = randomInt(0, Math.max(0, SOURCE_WORDS.length - length));
  return SOURCE_WORDS.slice(start, start + length);
}
