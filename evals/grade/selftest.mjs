// Proves the graders: the code before each original task must fail, the real solution must score higher.
//   node evals/grade/selftest.mjs [case,case]
import { rmSync } from 'node:fs';
import { git, grade, openBox, ROOT, tally } from '../box.mjs';
import { cases } from '../effort-cases.mjs';

const only = process.argv[2]?.split(',');
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(130));
for (const [name, { base, solution, graded }] of Object.entries(cases)) {
  if (!graded || (only && !only.includes(name))) continue;
  for (const [what, ref] of [['before', base], ['solution', solution]]) {
    const box = openBox({ base });
    try {
      git(box.repo, 'fetch', '-q', ROOT, git(ROOT, 'rev-parse', ref));
      git(box.repo, 'checkout', '-q', 'FETCH_HEAD');
      const { checks, notes } = await grade(name, base, box);
      const { metric, failed } = tally(checks);
      console.log(`${name} ${what}: ${metric}`);
      for (const f of failed) console.log(`   - ${f} ${JSON.stringify(notes[f] ?? '').slice(0, 200)}`);
    } finally {
      rmSync(box.box, { recursive: true, force: true, maxRetries: 5 });
    }
  }
}
