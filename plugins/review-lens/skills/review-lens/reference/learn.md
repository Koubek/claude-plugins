# Learning from feedback and evaluating the reviewer

## Feedback

People rate findings in report.html (confirmed, false positive, fixed, accepted risk, intentional, duplicate, wrong
severity, insufficient evidence, unclear explanation, unsure), add notes and report missed defects, then export:

- `review-feedback-<id>.json`: full, local (titles and notes may contain project details);
- `review-feedback-<id>-sanitized.json`: no titles, notes, locations, finding ids or case hashes; it keeps the random
  review id (to deduplicate exports), counts, categories, outcomes and the provider/model of each pass.
  `review-lens sanitize <full.json> --out <new.json>` does the same for an existing export.

Each export carries the plugin version, profile, target kind, outcome, every pass (provider, model, effort, stage,
duration, cost, success) and per finding: severity, category, sources, stages, evidence status, verifier disposition,
the human outcome and a corrected severity.

## Analyze feedback (when the user asks)

1. `review-lens learn <exports...>` prints a counts-only Markdown summary; `--json` gives the aggregate for agents.
   The latest export per review wins.
2. If the user allows reading the raw notes, read them for patterns behind the numbers.
3. For each recurring problem, find its cause before proposing a change:
   - **missed defect**: was the code in the workspace? Was the perspective active? Did a reviewer report it but
     verification dispute it (`disputed` but judged valid)? Was it rejected as unanchorable?
   - **false positive**: missing context (the intent or REVIEW.md lacked a fact), a prompt that pushes speculation, or a
     wrong probe expectation?
   - **weak strategy**: a stage or provider whose findings are mostly invalid, a profile that keeps missing severe
     defects, verification that discards real ones, expensive passes that add nothing unique.
4. Propose the smallest effective change, in this order of preference:
   - a deterministic test or static check in the project (it catches the class forever, without a model);
   - a project rule in REVIEW.md, written as: **when** it applies, **what** must stay true, what a **failure** looks
     like, valid **exceptions**, and **how to verify** it — short and drawn from the real incident;
   - a change to a Review Lens prompt, perspective signal or profile, with the reason.
5. For every proposal, name a known failing case it would catch and a healthy counterexample it must not flag, and how
   to measure it with the evaluation below. Present the proposals; never apply them, rewrite project rules, change the
   plugin or send feedback anywhere on your own.

Acceptance rates are not recall: feedback covers only what was rated, and unknown misses stay unknown.

## Evaluation

`evals/review-lens/` in the plugin repository (not shipped) holds blind cases: a base and a head tree, an intent, and
hidden expected defects and traps; healthy variants of the same change measure false positives; some cases are held out.
`node evals/review-lens/run.mjs` builds each case as a fresh repository, runs a chosen strategy (providers, profile,
verification) through the real CLI, and scores findings against the hidden expectations by location and category:
recall of all and of high-severity defects, false findings on healthy cases and traps, unique findings per provider,
cost and duration. Run several repetitions per case: model output varies. Compare strategies on the same cases, keep
the holdout cases for the final check of a change, and track results over time to catch regressions in the reviewer.
