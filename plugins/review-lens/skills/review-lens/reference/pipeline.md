# The review pipeline in detail

## A. Context, risk and depth

The intent file is the behavioral contract every reviewer reads (in `CONTEXT.md`, with REVIEW.md, AGENTS.md and
CLAUDE.md from the **base** revision, which the change cannot alter). Cover, briefly:

- What changes and why; the expected behavior and acceptance criteria.
- Invariants that must remain true (money, uniqueness, ordering, permissions, data formats).
- Affected components and the existing consumers that depend on the changed behavior.
- The worst realistic failure, and intentional behavior changes (so reviewers do not flag them).
- Unknowns, marked as unknown.

Do not paste your implementation reasoning or conclusions: independent reviewers should not inherit them.

Targets (`init`): `--base REF [--head REF]` (merge-base to head), `--commit REV` (its first parent to it), `--staged`
(HEAD, or the merge-base with `--base`, to a snapshot of the index), `--worktree` (the same for the working tree,
untracked files included). Staged and worktree snapshots are dangling commit objects: no ref, index or file changes.
`target.tree` of a staged review is exactly `git write-tree`, the tree review-flow's gate checks. Every verdict and
receipt is bound to the pinned revisions; `render` warns when the branch, index or working tree moved on.

Profiles (`plan` chooses one from risk signals; `--profile` or review-flow's `--tier` overrides):

| profile | when | requires for a complete review |
|---|---|---|
| quick | small, low-risk, docs | 1 discovery pass (your own review counts); critical/high findings verified |
| standard | ordinary behavior changes | 2 independent discovery passes; every finding verified |
| deep | high-risk signals (data, transactions, concurrency, idempotency, authorization, migration, deployment) or > 800 lines | standard + an adversarial and a follow-up pass |

Large changes (> 25 files or > 1,500 lines) get **areas**: one discovery pass per area plus one pass over the whole
change for cross-component effects. Perspectives (`scripts/prompts/perspectives.json`) focus reviewers: the base ones
always, others when the diff shows their signals. Do not launch one agent per perspective; one pass covers all active ones.

Repository defaults live in `.review-lens.json` at the base revision (models, efforts, timeouts, perspectives, rule
files, evidence settings; never commands). See the plugin README.

## B. Independent discovery

`scan` gives every provider the same prompt (`scripts/prompts/discover.md`) and the read-only workspace, in parallel,
with no access to each other's output. Two fresh sessions find more than one long one; two different models add
diversity, but neither is assumed better, and agreement is not proof. Providers return schema-validated JSON
(`scripts/schemas/findings.schema.json`). Locations are checked against Git: a candidate whose primary location is not
a real line of a changed file is kept under `rejected` with the reason, never silently dropped. Exact duplicates gain
attribution (`sources`, `foundIn`) instead of a new id.

Host-side reviewers: in Claude Code you may run a fresh subagent (Agent tool, no conversation history) on the
workspace path with the discover prompt and the schema, then `import --source agent --kind discovery`. Your own review
of a change you helped write is `--kind local`: it is recorded, but only counts toward the quick profile.

## C. Adversarial and follow-up passes

`--pass adversarial` adds `scripts/prompts/adversarial.md` (crashes between operations, duplicate delivery,
simultaneous users, mixed versions, partial success, unenforced assumptions, bypass paths, regressions from fixes) and
lists what was already found. `--pass follow-up` asks for different root causes than the existing findings. Use them for
the deep profile, or when a standard review touched something whose failure would be expensive. Repeat a pass only
while it keeps finding new, verified problems.

## D. Consolidation

Merge only findings with the same root cause and the same actual behavior: two symptoms of one bug are one finding; two
bugs on the same line are two. `merge` keeps every merged claim (`mergedFrom`), unions attribution and keeps the most
severe reading. `scan` prints possible duplicates (same file, nearby lines, same category) as hints only. To correct a
finding's wording or location, edit it in review.json (keep its id) and then re-run its verification and probe: both are
bound to the exact claim, so the old ones show as stale.

## E. Verification

`verify` sends the findings (claims only: no reviewer names, no votes) to one provider per call, in batches of eight,
with `scripts/prompts/verify.md`. Verdicts: confirmed, disputed, unresolved, pre-existing, intentional, each with
confidence, reason, supporting locations and an optional severity correction. A finding without a verdict stays
unverified and the pass is marked incomplete. Severity, verifier confidence and evidence strength stay separate.
Prefer a verifier that did not discover the finding (the other provider); never verify in the session that wrote it.
Verdicts from a fresh subagent: `import --source agent` with `{"verdicts": [{"id", "caseHash", "verdict", "confidence",
"reason", "evidence", "suggestedSeverity"}]}`; `caseHash` is the finding's value in report.json, so a verdict about an
older wording is refused. A verifier's verdicts count only for the findings it was shown.

## Re-review after fixes

`init --previous <old dir>` on the fixed revision carries the earlier findings and their probes. `proof --carried RL-01
--trust` re-runs the old probe: `not-reproduced` on the new head means the fix holds for that scenario; `reproduced` or
`observed` means it is still there. Review the fix itself as a new change too: fixes introduce regressions.

## Outcome

`render` computes `outcome.status`: `failed` (no reviewer completed), `incomplete` (a requirement of the profile did not
run, findings lack verification, or a severe candidate could not be anchored) or `complete`. Warnings cover failed
passes, stale evidence, severe findings without evidence and a moved target. An empty findings list is never "clean".
Exit code 2 marks incomplete or failed reviews and inconclusive probes.
