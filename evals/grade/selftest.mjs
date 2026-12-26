// Proves the graders: the code before each original task must fail, the real solution must pass.
//   node evals/grade/selftest.mjs [case,case]
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cases } from '../effort-cases.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');
const only = process.argv[2]?.split(',');
for (const [name, { base, solution, graded }] of Object.entries(cases)) {
  if (!graded || !solution || (only && !only.includes(name))) continue;
  for (const [what, ref] of [['before', base], ['solution', solution]]) {
    const box = mkdtempSync(join(tmpdir(), 'selftest-'));
    const repo = join(box, 'repo');
    execFileSync('git', ['clone', '-q', '--shared', '--no-checkout', ROOT, repo]);
    execFileSync('git', ['checkout', '-q', ref], { cwd: repo });
    cpSync(HERE, join(box, 'grade'), { recursive: true });
    cpSync(join(ROOT, 'scripts/cdp.mjs'), join(box, 'grade/cdp.mjs'));
    const run = spawnSync(process.execPath, [join(box, 'grade/grade.mjs'), name, repo], { encoding: 'utf8', maxBuffer: 1 << 26 });
    const line = run.stdout.split('\n').find((l) => l.startsWith('GRADE '));
    const result = line && JSON.parse(line.slice(6));
    const failed = result ? Object.keys(result.checks).filter((k) => !result.checks[k]) : ['grader crashed: ' + run.stderr.slice(-600)];
    console.log(`${name} ${what}: ${result ? Object.keys(result.checks).length - failed.length : 0}/${result ? Object.keys(result.checks).length : 0}`);
    for (const f of failed) console.log(`   - ${f} ${JSON.stringify(result?.notes[f] ?? '').slice(0, 200)}`);
    rmSync(box, { recursive: true, force: true });
  }
}
