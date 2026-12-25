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
