# Writing and consolidating findings

A finding is one defect with one root cause, written so that someone who does not know the code understands what goes
wrong, can see it happen, and knows whether they must decide anything. The shape is
`scripts/schemas/findings.schema.json`; `import` accepts `{"findings": [...], "gaps": [...]}` in that shape.

| field | write |
|---|---|
| `title` | The consequence in one sentence ("Two overlapping requests can both pass the balance check"), not the code change. |
| `severity` | Impact if it happens. critical: broad, severe or hard to recover (data loss, breach, money). high: should block a merge. medium: narrower or recoverable. low: limited real impact. Not likelihood, not evidence. |
| `category` | The perspective it belongs to (`scripts/prompts/perspectives.json`), else `other`. |
| `confidence` | How sure you are that it is real and reachable. |
| `impact` | Plain English: who is affected, how badly, how often; numbers when the code supports them. |
| `preconditions` | 1–5 conditions that must hold. |
| `flow` | 2–8 short causal steps from trigger to the failure someone observes. |
| `expected` / `actual` | What should happen (from the intent or the old behavior) and what happens now. |
| `where` | The most relevant line of a changed file (`side: head`, or `base` for removed code). |
| `related` | Up to 6 real locations with a `role` (caller, consumer, guard, baseline, contract, config, test) and a one-line `note`. Include the unchanged code that makes the defect visible and the baseline version. |
| `sequence` | Only when order between participants matters (concurrency, retries, distributed steps): actors and ordered messages. Otherwise null. |
| `decision` | See below. Otherwise null. |
| `test` | A minimal discriminating reproduction against the real code with a requirement-derived expected result. |
| `fix` | A narrow correction, and what it must not break. |
| `uncertainty` | What remains unverified. |

## Human decisions

Ask a person only what the code cannot establish:

- whether the implementation matches the intended business behavior;
- whether an apparent defect is an allowed exception;
- whether a compatibility break, migration or rollback plan is acceptable;
- which business entity is the right identity (for deduplication, ownership, limits);
- whether a risk is acceptable to the organization, or a fix would violate another requirement.

Write one concrete `question`, the `owner` role who knows, `why` (what goes wrong under each reading), and 2–4 `options`
with the consequence of each for the fix. Never ask a person to trace code, calculate, read logs or run a test you
can run yourself; do that work and report the result. A routine bug with a clear contract has no decision.

## Consolidation checklist

- Same root cause and same actual behavior → merge (`review-lens merge`). Same line, different bugs → keep both.
- Keep findings that only one reviewer reported; mark nothing as false because others missed it.
- A finding that is real but already present on the base is `pre-existing`: keep it, say so, lower priority only if the
  change does not make it worse.
- Check every location and claim against the code yourself before verification; correct wording in review.json.
- Re-anchor and import real candidates from `rejected`.
