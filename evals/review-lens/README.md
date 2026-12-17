# Review Lens benchmark

Measures whether the reviewer finds serious defects without crying wolf, on blind cases whose answers reviewers never
see (`cases/README.md` explains the case format). Not shipped with the plugin.

```bash
node evals/review-lens/run.mjs --self-check --split all                 # evidence runner vs reference probes, no providers
node evals/review-lens/run.mjs --providers claude --verify claude       # one strategy on the dev cases
node evals/review-lens/run.mjs --providers claude,codex --verify codex --repeat 3 --label both/standard
node evals/review-lens/run.mjs --providers claude --split holdout --baseline results/<earlier>/summary.json
```

Each run builds the case as a fresh Git repository (base commit, head commit), drives the real CLI (`init`, `plan`,
`scan`, adversarial/follow-up when the profile asks, `verify`, `render`) and scores `report.json` against the hidden
`expected.json` (`score.mjs`):

- a finding **matches** a defect when it is anchored in one of the defect's locations and is about the same problem (a
  keyword or the category); location-only matches count as `possible` (lenient recall);
- **false positives**: every finding on a healthy case, and findings that flag a trap (an intended change);
- **unlisted** findings on defective cases are left for a human: they may be real issues the key does not list;
- the summary reports recall, high-severity recall, false positives per healthy run, serious false positives, unique
  defects per provider, recall by scenario, severity and split, failed and incomplete runs, cost and duration;
- `--baseline` flags regressions in the reviewer (recall drop > 0.1, more false positives).

Provider runs send the case source to the named providers and spend their quota. Use `--repeat` (model output varies),
iterate only on `dev` cases and keep `holdout` for the final check of a change. Recall here is measured against known
defects; acceptance rates from user feedback (`review-lens learn`) are a different number. Results go to
`evals/review-lens/results/` (git-ignored).

**Known issue:** the first live run showed that `warehouse-healthy/head` contains at least two real defects (concurrent
v2 duplicates both report `replayed: false`; repeated SKU lines bypass the 10,000 cap), reproduced with the probes in
`examples/review-lens/probes/healthy-*`. Until the fixture is fixed, its false-positive count includes them
(`examples/review-lens/improvement-analysis.md`, proposal A).
