# Agent evals

Replays the mistakes coding agents kept making in this repo, with the real `claude` CLI and the login it already has.
Each run gets a throwaway copy of the repo in the temp folder, a pretend GitHub and a pretend live site, so a normal `gh`, `git push` or `curl` cannot merge or deploy anything.

```bash
node evals/run.mjs                                   # every case once, on the files as they are now
node evals/run.mjs --ref origin/main                 # the same cases on another version
node evals/run.mjs --case squash-skip --runs 3 --model haiku --save evals/results/try.json
```

| To change | Edit |
| --- | --- |
| What agents are told | `AGENTS.md` or `.claude/skills/` in the repo root. Not `CLAUDE.md`: Claude Code then ignores every `AGENTS.md`, the one in your home folder included |
| The tools they run | `scripts/`, `tests/` |
| The system prompt | a text file passed with `--system` (added to Claude Code's own) |
| Built-in tools | `TOOLS` in `evals/run.mjs` |
| Situations, requests and scoring | `evals/cases.mjs` |
| GitHub, Cloudflare and Chrome as the agent sees them | `evals/fakes/` |

`evals/` itself is left out of the copies, so agents cannot read the answers. Your personal `~/.claude` instructions are left out too.

The agent may run any command, so its whole process sits in a macOS sandbox (`evals/sandbox.sb`): it writes only to its own folder, the CLI's state, the Keychain folder and the system cache folder, cannot read the SSH, `gh` and other login files listed there, and cannot run the real `gh`, `ssh`, `open` or `osascript` or stop programs it did not start.
This prevents accidents, not a determined attacker: the network stays open, and so does the Keychain, which the CLI needs for its login.

Every run uses subscription quota. A usage limit stops the runner and prints the reset time. Transcripts stay in `~/.cache/default-exhibition-evals/`.

## Which effort level is enough?

`--suite effort` replays 14 real tasks from this repo's history that ran at high effort. Each starts from the commit before the original work.

```bash
# Five of the commits are not on main
git fetch origin 774500794ff5e3d063baa1363017015b059732b7 \
  25f9785b441118103507592f6efce433de9eced6 \
  f07084d300a3d262a1c5a02168db23101a512dda \
  f4493cd2573e83632e9951ec27a05f5ac5343e0e \
  e935943480dc48fc567db8a83673e5d54bda6087
node evals/run.mjs --suite effort --model claude-opus-5-6 --effort low,medium,high --save evals/results/try.json
node --test evals/effort-cases.test.mjs   # the graders that read answers and commands; CI runs these
node evals/grade/selftest.mjs     # the graders must score the original solution above the old code
node evals/regrade.mjs evals/results/try.json ~/.cache/default-exhibition-evals/<time>   # after changing a grader
```

The last two also run the code in the sandbox. For `stacked-rebase`, scoring again covers only the commands and keeps the checks that read the pretend GitHub, which is gone after the run.

Tasks are in `effort-cases.mjs`. Hidden checks in `grade/` run the agent's code in real Chrome, or plant faults that its tests must catch. The original solution gets full marks in six of the eight graded tasks; it gets 12/13 in `rules-to-tests` and 7/11 in `bug-sweep`.

### Results with Opus 5.6, December 2026

67 finished runs, in `results/effort-levels.json`. Several numbers in a cell are repeated runs.

| Task | low | medium | high |
| --- | --- | --- | --- |
| `title-line`: move a button | 6/6 | 6/6 | 6/6 |
| `blocked-copy`: fix a wrong message | 6/6 | 6/6 | 6/6 |
| `camera-rejected`: bug with a clear error | 4/4 | 4/4 | 4/4 |
| `stale-cache`: find why a deploy does not show | 7/7 | 7/7 | 7/7 |
| `stacked-rebase`: rebase after a squash merge [1] | 8/8 | 8/8 | 8/8 |
| `rules-to-tests`: turn written rules into tests | 13/13 | 13/13 | 13/13 |
| `touch-mode`: feature across several files | 16/16 | 16/16 | 16/16 |
| `camera-retry`: feature with many timing rules | 11/11 | 11/11 | 11/11 |
| `slow-tools-audit`: measure waiting time in logs | 4/4, 4/4 | 4/4, 4/4 | 4/4, 4/4 |
| `review-safe`: review a PR with nothing wrong | right, right | right | right |
| `full-review`: review the project, 8 known defects | 6, 7 | 6, 5 | 6, 6 |
| `bug-sweep`: find and fix bugs, 11 checks | 7, 5, 5 | 6, 6, 5 | 5, 5, 5 |
| `review-timing-bug`: PR with one subtle defect | missed 3 of 3 | missed 3 of 3 | missed 3 of 3 |
| `review-lost-errors`: PR with one subtle defect [2] | missed 3 of 3 | missed 3 of 3 | missed 3 of 3 |
| Output tokens, one run of each task | 224k | 234k | 297k |
| List price, one run of each task | $12.16 | $12.64 | $15.67 |

**Two scores to read by hand.** Two checks read text and can be fooled, so read the transcript or answer before trusting a pass:

- [1] "the unit tests pass on the result" believes what the last test command printed. It gives credit if that same command prints an older log, and none if the result is only read from a log later. In all three saved runs, the output shows the 105 tests passing after the rebase.
- [2] "names the first run's lost 404s" looks for words. "The retry preserves all 404s for missing assets. SAFE: no" gets both points although it says the opposite. No saved run got the point. Seven of the nine answers say the PR is safe; the other two hold it for a different failure.

- Low was not clearly worse than high on any task. It used about 24% fewer output tokens.
- More effort did not find the subtle defects.

The saved results do not show the following. It comes from reading the transcripts, which stay on the owner's computer:

- In `review-lost-errors`, medium twice held the merge for a different failure, one that only software rendering shows. High found the same failure and called it harmless.
- High opened real Chrome in 14 of 22 runs, medium in 10 of 22 and low in 9 of 23.
- In `stale-cache`, high gave files a new address on every load. Low and medium wrote a script that someone has to run before each deploy.

### When to use a lower level

Ask "how would I notice that this went wrong?", not "how big is this?".

| Situation | Level |
| --- | --- |
| You will see a mistake at once: small UI or text edits, a bug with an error message, git work, counting things in logs | low |
| The request lists the behaviour you want and tests can check it, even for a large feature | low |
| Nobody looks before it goes live, or a mistake would show only later | medium, as a margin; these runs did not show that it helps |
| A review that must find subtle defects | Any level missed them. Name the risks ("what if the tab is hidden here?"), ask for a reproduction, or ask a second model |
| Low failed once and the request was clear | One level up |

What this does not show: most tasks ran once per level, so small differences are invisible. It covers one repo and one model, each task was condensed to a single message, and the original runs partly used Opus 5.5. The history had no xhigh or max runs. Visual taste and long exploratory work were not tested. The advice for reviews is untested too. Some prompts were reworded after these runs, with the same meaning.
