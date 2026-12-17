# Review Lens examples

Real outputs from one live run (Claude Code 2.1.351, `claude-opus-5-5`, 2026-12-17) on the blind benchmark cases in
`evals/review-lens/cases/`, plus the bundled demo. Codex was not signed in on the test machine, so no Codex run is
included.

| file | what it is | how it was made |
|---|---|---|
| `report.html`, `report.json` | the review of `warehouse-defective` (seeded defects; reviewers never saw the answer key) | `run.mjs --providers claude --verify claude`: deep profile, 2 discovery + adversarial + follow-up + verification passes, 17 findings. Then the agent steps: 7 duplicate pairs merged by root cause (`merge`), two probes written and run (`proof`: RL-01 and RL-06 reproduced) |
| `probes/` | the probes behind the evidence | written for this review from the reviewers' proposed tests; `healthy-*` ran on the healthy twin (both `failing`) |
| `feedback.json`, `feedback-healthy.json` | feedback exports for both reviews | entered through the report UI in a real browser; **the rater was Claude acting as the developer** (using the probes, the code and the answer key), not a person |
| `feedback-sanitized.json` | the shareable variant | the UI's "Export sanitized" |
| `feedback-summary.md` | `review-lens learn feedback.json feedback-healthy.json` | deterministic counts |
| `improvement-analysis.md` | the improvement workflow of `reference/learn.md` applied to the above | agent analysis; proposals only, nothing applied |
| `benchmark-summary.json` | the scorer's summary of the live run | `evals/review-lens/score.mjs` |
| `demo-report.html`, `demo-report.json` | `review-lens demo` | hand-written sample findings on a tiny repository, real probes; not evidence of discovery |

Open the HTML files directly in a browser; they work offline.
