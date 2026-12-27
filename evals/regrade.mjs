// Scores saved runs again after a grader changed, without asking the model again.
//   node evals/regrade.mjs evals/results/try.json ~/.cache/default-exhibition-evals/<time> [case,case]
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { bashCalls, grade, openBox, tally } from './box.mjs';
import { cases } from './effort-cases.mjs';

const [, , file, logs, only] = process.argv;
const report = JSON.parse(readFileSync(file, 'utf8'));
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(130));

for (const run of report.runs) {
  if (only && !only.split(',').includes(run.case)) continue;
  const { base, graded, score, needsWorld } = cases[run.case];
  const saved = resolve(logs, `${run.case}-${run.effort}-${run.index}`);
  let checks;
  if (graded) {
    const box = openBox({ base });
    try {
      if (readFileSync(`${saved}.diff`, 'utf8')) box.inRepo('apply', '--whitespace=nowarn', copyIn(box.box, `${saved}.diff`));
      ({ checks } = await grade(run.case, base, box));
    } finally {
      rmSync(box.box, { recursive: true, force: true, maxRetries: 5 });
    }
  } else {
    const text = readFileSync(`${saved}.final.md`, 'utf8');
    const end = text.indexOf('\n}\n') + 2;
    const events = readFileSync(`${saved}.jsonl`, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    checks = score({ final: text.slice(end), bash: bashCalls(events) });
    // The pretend GitHub is gone, so what was read from it during the run still counts.
    if (needsWorld) checks = { ...JSON.parse(text.slice(0, end)).checks, ...checks };
  }
  Object.assign(run, tally(checks));
  console.log(run.case, run.effort, run.index, run.metric, run.failed.join('; '), needsWorld ? '(pretend GitHub checks kept from the run)' : '');
}
if (report.score) report.score = `${report.runs.filter((r) => r.pass).length}/${report.runs.length}`;
writeFileSync(file, JSON.stringify(report, null, 2) + '\n');

/** Saved runs cannot be read from inside the sandbox. */
function copyIn(box, path) {
  const copy = join(box, 'saved.diff');
  writeFileSync(copy, readFileSync(path));
  return copy;
}
