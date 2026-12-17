# Improvement analysis: first live run

Inputs: the benchmark run (`benchmark-summary.json`, 2 dev cases, Claude only, deep profile), two feedback exports
(18 findings; rated by Claude acting as the developer, see README), and the review folders. Small sample: one
repetition per case. Every proposal below is a hypothesis to measure, not a change to apply.

## What the numbers say

| measure | value | reading |
|---|---|---|
| seeded defects found (strict match) | 7 / 7, high and critical 5 / 5 | every scenario, including the defect that needs unchanged code and the human-decision case |
| human decision raised for the policy defect | yes (RL-07) | the report puts it under "Needs your decision" |
| findings on the healthy twin | 8, none high or critical | scored as false positives, but see finding 1 |
| traps flagged | 0 | no intended change was reported as a defect |
| findings per matched defect | 2.1 before consolidation | see finding 2 |
| acceptance among rated findings | 9 / 13 (69 %); severe 6 / 6 | the 4 "invalid" are 2 duplicates and 2 intentional behaviors, all verifier-consistent |
| cost, duration | $5.56, 13.7 min for both cases (10 provider calls) | adversarial + follow-up are 45 % of the cost |

Acceptance is not recall. Recall here comes from the answer key; it says nothing about defects the key does not list.

## Findings and their causes

1. **The healthy case is not healthy.** Two of its eight findings reproduce on its head with real probes (`failing`,
   controls pass): concurrent v2 requests with one key both report `replayed: false` (intent item 1), and repeated SKU
   lines bypass the new 10,000 cap (intent item 5). Cause: the fixture, not the reviewer. Its "8 false positives per
   healthy run" overstates the false-positive rate; at least 2 are true positives the key does not list.

2. **Independent passes report the same root cause under different titles.** 7 pairs in the defective review. Exact
   duplicates merge automatically only with the same normalized title, by design; the `scan` hint (same file, ±8 lines,
   same category) flagged 6 of the 7 pairs. The seventh (partial import) carried two categories (business-logic,
   data-integrity). The skill assigns merging to the agent; the benchmark has no agent step, so its finding counts are
   inflated.

3. **One missed defect.** The quantity-cap bypass exists in the defective head too (checked with the same probe) but
   no pass reported it there, while the healthy review did. Cause: run-to-run variance on a low-severity issue, with a
   sample of one.

4. **One severity too low.** The cap bypass was rated low although it breaks an explicit requirement of the intent.

5. **Late stages add little here.** Of the findings first raised by the adversarial and follow-up passes, 1 of 3 rated
   findings was valid (the redelivery overwrite stays unsure); they cost $2.52 of $5.56.

## Proposals (smallest effective change first)

| # | change | catches (known failing case) | must not flag (healthy counterexample) | measure |
|---|---|---|---|---|
| A | Fix the fixture: make `warehouse-healthy/head` truly healthy (sequence the in-flight replay, validate merged quantities), or list those two issues in its key as known extras | the 2 reproduced findings stop counting as false positives | the remaining healthy findings | rerun `--self-check` (controls must still pass) and the benchmark; FP per healthy run should drop by 2 |
| B | Project rule for the warehouse code (REVIEW.md): **when** lines are merged or totals are derived, **what** must hold: every limit applies to the merged value; **failure**: a per-line check passes, the sum exceeds it; **verify**: a probe with two lines summing past the limit | finding 3 on both heads | single-line limit checks (control in `probes/healthy-rl06.mjs`) | the miss reappears as a finding in 3 of 3 repetitions |
| C | Discovery prompt, severity rule: "a violated explicit requirement of the intent is at least medium" | finding 4 | intent-conforming low-impact notes stay low | severity corrections in feedback; no rise in serious false positives on healthy cases |
| D | Consolidation step in the benchmark harness: a fresh agent applies `merge` to the `scan` hints before verification, as the skill does | finding 2 (7 pairs) | distinct bugs on one line (keep both) | findings per matched defect → ~1.0 with unchanged strict recall |
| E | Keep adversarial + follow-up for deep, but track unique valid findings per stage across ≥3 repetitions before cutting them | — | — | `learn` "By stage" and `uniqueByProvider`; cut only if the stage adds no unique valid severe finding over the holdout |

Not proposed: narrowing prompts to reduce healthy-case findings. Two of those findings are real, and the verifier already
labels intentional behavior correctly (2 of 2).

## Next measurement

Run `node evals/review-lens/run.mjs --providers claude --verify claude --repeat 3` after A, then the same with
`--providers claude,codex --verify codex` once Codex is signed in. Use `ratelimit-holdout` only for the final check of
B–E.
