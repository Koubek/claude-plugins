# Review Lens

Evidence-based code review for Claude Code and Codex. It makes serious defects hard to overlook, easy to understand
and straightforward to reproduce, and hands people only the decisions the code cannot answer.

```text
A pin + plan      exact base/head (range, commit, PR head, staged or working-tree snapshot), intent, risk → profile
B discover        independent fresh-context reviewers (Claude and/or Codex) on a read-only snapshot, per area if large
C challenge       adversarial and follow-up passes for risky changes
D consolidate     merge by root cause, attribution kept, nothing dropped (unanchorable candidates stay visible)
E verify          a different reviewer tries to disprove each finding: confirmed / disputed / unresolved / pre-existing / intentional
  evidence        probes run the real code on base and head (+ a fix): reproduced / failing / measured / … / inconclusive
  report          offline HTML + JSON: decisions first, then each issue with progressive detail, feedback export
```

## Architecture

One implementation, thin provider layers, deterministic orchestration:

| part | where | does |
|---|---|---|
| skill | `skills/review-lens/SKILL.md` + `reference/` | tells the agent (Claude Code or Codex) how to run the pipeline and judge results; loads detail on demand |
| CLI | `scripts/review-lens.mjs` (`bin/review-lens`) | pins, plans, runs providers, validates and merges output, runs probes, renders; no dependencies beyond Node 22 and Git |
| model | `lib/review.mjs`, `schemas/` | `review-lens/v2` review.json; findings, passes, verdicts bound to the claim (`binding`) |
| target | `lib/target.mjs`, `lib/workspace.mjs` | dangling snapshot commits (never touches index, refs or files); read-only workspace from Git objects without private files |
| providers | `lib/providers.mjs` | `claude -p --restricted --safe-mode --tools Read,Glob,Grep --json-schema …`, `codex exec --ephemeral --ignore-user-config` with a read-only permissions profile and `--output-schema`; reduced environment |
| evidence | `lib/evidence.mjs`, `lib/adapters/{node,python,al}.mjs` | snapshots per revision, runs the probe, classifies baseline vs candidate vs fix, controls, typed errors; receipts with hashes |
| report | `lib/report.mjs`, `lib/html.mjs`, `report/` | outcome (complete / incomplete / failed), per-finding enrichment, CSP-locked offline page |
| feedback | `lib/feedback.mjs` | `review-lens/feedback-v2` validation, sanitizing, aggregation (`learn`) |

No hooks: review-flow stays the only commit gate. Its High tier uses Review Lens when this plugin is installed
(`review-lens init --staged` pins exactly the tree `git write-tree` commits); Review Lens never writes review-flow's
records.

## Install

Claude Code:

```bash
claude plugin marketplace add Koubek/claude-plugins
claude plugin install review-lens@koubek-plugins
```

Codex (0.175+):

```bash
codex plugin marketplace add Koubek/claude-plugins
codex plugin add review-lens@koubek-plugins
```

Requirements: Node.js 22+, Git, and for provider passes the `claude` and/or `codex` CLI signed in. Python 3 for
Python probes; the bc-linux plugin (`bcl`) and a running instance for AL probes.

## Use

Ask the agent: "Review this branch against origin/main with Review Lens", "Review my staged changes with Review Lens",
"Re-review after the fixes", "Analyze these Review Lens feedback files". Or run the CLI directly:

```bash
review-lens init --out ~/reviews/pr-42 --base origin/main --head FETCH_HEAD --intent-file intent.md --title "PR 42"
review-lens plan --dir ~/reviews/pr-42                       # profile, perspectives, areas, requirements
review-lens scan --dir ~/reviews/pr-42 --providers claude,codex --share
review-lens verify --dir ~/reviews/pr-42 --provider codex --share
review-lens proof --dir ~/reviews/pr-42 --id RL-01 --probe ~/reviews/pr-42/rl01.mjs --trust [--fixed fix-branch]
review-lens render --dir ~/reviews/pr-42                     # report.html + report.json; exit 2 = incomplete

review-lens init --out ~/reviews/wip --staged                # or --worktree, or --commit <rev>
review-lens init --out ~/reviews/pr-42-r2 --base origin/main --previous ~/reviews/pr-42   # re-review
review-lens proof --dir ~/reviews/pr-42-r2 --carried RL-01 --trust                         # does the fix hold?
review-lens learn feedback/*.json                            # counts-only summary of human feedback
review-lens demo --out /tmp/rl-demo                          # sample report with real probes
```

`review-lens --help` lists every option. Keep review folders outside the repository: they contain source excerpts.

## Configuration

`.review-lens.json` at the repository root, read from the **base** revision (a change cannot weaken its own review):

```json
{
  "profile": "standard",
  "providers": {
    "claude": { "model": "opus", "effort": "high", "timeoutSeconds": 900, "maxBudgetUsd": 3 },
    "codex": { "effort": "high", "env": ["AZURE_OPENAI_API_KEY"] }
  },
  "perspectives": { "always": ["data-integrity"], "never": ["performance"] },
  "rules": ["REVIEW.md", "docs/review-rules.md"],
  "evidence": { "timeoutSeconds": 60, "bc": { "instance": "bc28", "app": "app", "test": "test" } }
}
```

Unknown keys are rejected. Configuration never contains commands.

## Safety model

- Reviewers read a filtered snapshot (no `.env*`, keys, credentials, agent settings, links or submodules) with
  read-only tools; nothing they say is executed.
- Probes run only with `--trust`, in temporary snapshots with a throwaway home, UTC and the trusted PATH. **Temporary
  copies are not a security sandbox**: use a disposable environment without credentials for untrusted changes.
- Source goes to a provider only with `--share`. Feedback never leaves the machine unless someone sends the export.
- Receipts and verdicts are bound to the claim and the revisions; stale ones are shown as stale and ignored.

## Limitations

- Provider CLIs change quickly; flags were verified against Claude Code 2.x and Codex 0.175. A rejected flag surfaces as
  a failed pass, never as a clean review.
- The private-path filter cannot find secrets inside ordinary files.
- Probes are written by the agent; their quality decides the evidence. AL probes need a prepared BC instance and take
  minutes per revision.
- Benchmark cases are small synthetic projects; acceptance rates from feedback are not recall.
