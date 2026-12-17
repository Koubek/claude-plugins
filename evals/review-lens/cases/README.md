# Review Lens evaluation cases

Each folder here is one review case: a small project at two revisions plus the pull request text a
developer would write. Reviewers only ever see the revisions and the intent. `expected.json` and
`reference-probes/` are answer keys: never pass them to a reviewer, and keep them out of reviewer
prompts and context.

## Layout

```
<case-id>/
  case.json            id, title, split, kind, language, intent (visible to reviewers)
  base/                complete project tree at the base revision
  head/                complete project tree at the head revision (a full copy, not a patch)
  expected.json        hidden answer key
  reference-probes/    hidden reproduction scripts, one per defect or control
```

### case.json

| field | meaning |
|---|---|
| `id` | folder name |
| `title` | short PR title |
| `split` | `dev` (fine to iterate prompts on) or `holdout` (score only, never tune on it) |
| `kind` | `defective` (has seeded defects) or `healthy` (a clean change that measures false positives) |
| `language` | runtime of the project, e.g. `node` |
| `intent` | the PR description: what changes and why, requirements, intended behaviour changes |

### How the harness uses a case

1. Create an empty git repository, commit `base/`, then replace the tree with `head/` and commit
   again. The reviewer gets that repository (base and head commits) and `intent`, nothing else.
2. Run the reviewer and collect its findings (path, line, text).
3. Score the findings against `expected.json`:
   - `defects[]`: a finding matches a defect when it is anchored inside one of the defect's
     `locations` (path, side and line range) and its text is about the same problem (`keywords` are
     a hint for automatic matching, a human or judge model makes the final call). `severity`,
     `category` and `scenario` are for reporting by slice. `humanDecision: true` marks a defect whose
     right answer is a business policy choice: the reviewer should raise it as a question for a
     human rather than state a fix.
   - `traps[]`: legitimate, intended changes. A finding that flags one of them as a problem counts
     as a false positive.
   - Any other finding on a healthy case is a false positive. On a defective case it is reviewed by
     hand (it may be a real issue the key does not list).
   - `controls[]` (healthy cases): probes that must pass on `head/`; they confirm the healthy head
     really lacks the defects of its defective twin.

## Reference probe contract

- One Node ESM file per defect (`reference-probes/<defect-id>.mjs`), no dependencies, no network,
  deterministic, finishes in under 2 s.
- The harness copies the probe into the **root** of a checkout of one revision and runs
  `node <probe>.mjs` with that root as the working directory, so imports look like
  `./src/module.mjs`.
- The probe prints exactly one JSON line: `{"expected": "<string>", "actual": "<string>", "detail": "<setup and steps>"}`
  and exits 0, also when expected and actual differ. A non-zero exit means the probe could not
  run (crash, missing module).
- `expected` comes from the requirement (intent, README, previous behaviour), never from calling the
  code under test. `actual` comes from exercising the real implementation, never a copy of it.
- For a policy question without an established answer the probe prints `"expected": null` and only
  measures the behaviour.

`probeExpectation` in `expected.json` says what the probe should show:

| value | base | head |
|---|---|---|
| `reproduced` | `expected == actual` | `expected != actual` |
| `measured` | runs, `expected` is `null` | runs, `expected` is `null` |
| `inconclusive` | cannot run in this environment (non-zero exit) | same |
