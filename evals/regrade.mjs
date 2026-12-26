// Scores saved runs again after a grader changed, without asking the model again.
//   node evals/regrade.mjs evals/results/effort-1.json ~/.cache/default-exhibition-evals/<time> [case,case]
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cases } from './effort-cases.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..');
const [, , file, logs, only] = process.argv;
const report = JSON.parse(readFileSync(file, 'utf8'));
const seen = {};
for (const run of report.runs) {
  const key = `${run.case}-${run.effort}`;
  seen[key] = (seen[key] ?? 0) + 1;
  const { base, graded, score } = cases[run.case];
  if (only && !only.split(',').includes(run.case)) continue;
  const saved = join(logs, `${key}-${run.index ?? seen[key]}`);
  let checks;
  if (graded) {
    const box = mkdtempSync(join(tmpdir(), 'regrade-'));
    const repo = join(box, 'repo');
    execFileSync('git', ['clone', '-q', '--no-checkout', '--shared', ROOT, repo]);
    execFileSync('git', ['checkout', '-q', base], { cwd: repo });
    if (readFileSync(`${saved}.diff`, 'utf8')) execFileSync('git', ['apply', '--whitespace=nowarn', resolve(`${saved}.diff`)], { cwd: repo });
    cpSync(join(HERE, 'grade'), join(box, 'grade'), { recursive: true });
    cpSync(join(ROOT, 'scripts/cdp.mjs'), join(box, 'grade/cdp.mjs'));
    const { stdout, stderr } = spawnSync(process.execPath, [join(box, 'grade/grade.mjs'), run.case, repo], { encoding: 'utf8', maxBuffer: 1 << 26 });
    const line = stdout.split('\n').find((l) => l.startsWith('GRADE '));
    if (!line) throw new Error(stderr.slice(-600));
    checks = JSON.parse(line.slice(6)).checks;
    rmSync(box, { recursive: true, force: true });
  } else {
    const text = readFileSync(`${saved}.final.md`, 'utf8');
    checks = score({ final: text.slice(text.indexOf('\n}\n') + 3) });
  }
  const passed = Object.values(checks).filter(Boolean).length;
  const total = Object.keys(checks).length;
  Object.assign(run, { pass: passed === total, share: Number((passed / total).toFixed(2)), failed: Object.keys(checks).filter((k) => !checks[k]), metric: `${passed}/${total} checks` });
  console.log(run.case, run.effort, run.metric, run.failed.join('; '));
}
report.score = `${report.runs.filter((r) => r.pass).length}/${report.runs.length}`;
writeFileSync(file, JSON.stringify(report, null, 2) + '\n');
