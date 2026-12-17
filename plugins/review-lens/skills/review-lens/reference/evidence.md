# Executable evidence

Reasoning alone can produce convincing but fabricated defects. For every finding that survives verification, try to
show it happening with the real implementation, on the baseline and on the candidate.

## The probe

One small file per finding, saved outside the repository (in the review folder is fine), that:

1. sets up the initial conditions and state with small, synthetic, deterministic data;
2. calls the real public entry point (imports are relative to the project root: `./src/...`), never a copy of the
   suspected logic, and never branches on revision, folder or environment to fake a result;
3. performs the exact sequence of events (for races: force the interleaving deterministically, e.g. by controlling the
   awaited dependency, rather than hoping for a timing);
4. prints, as its last stdout line, one JSON object:

```json
{"expected": "<from the requirement>", "actual": "<observed>", "detail": "<setup and steps>",
 "controls": [{"name": "<legitimate alternative behavior>", "expected": "...", "actual": "..."}]}
```

`expected` comes from the intent or the old contract, never from calling the code. Use `"expected": null` when the
correct outcome is a policy question: the run becomes a measurement for the decision owner. Add **controls** (negative
controls) that exercise legitimate alternative behavior: a control failing on the baseline makes the run inconclusive (the
probe's model is wrong); failing on the candidate flags a second regression or an over-broad fix. Exit 0 even on a
mismatch; a non-zero exit means the probe itself broke.

Limits: 1 MiB source, 16 KiB output, 30 s per revision by default (`--timeout`, or `evidence.timeoutSeconds`).

## Running it

```text
review-lens proof --dir <dir> --id RL-01 --probe <file> --trust [--fixed <rev>] [--no-baseline] [--timeout 60]
```

The runner copies the probe into fresh snapshots of each pinned revision (from Git objects: no checkout, hooks, local
changes or installed dependencies) and runs it through the adapter for its extension. `--fixed REV` adds a third run on
a corrected revision: a strong demonstration is baseline passes, candidate fails, fix passes, controls pass throughout.
`--no-baseline` is for behavior that does not exist on the baseline: the candidate run alone yields `failing` or
`not-reproduced`.

| status | meaning |
|---|---|
| reproduced | Same expectation on both; the baseline met it and the candidate violated it. Check that the expectation is the real requirement. |
| failing | The candidate violates the expectation; no baseline run (new behavior). |
| measured | Both ran, no expected value was asserted: the owner decides which behavior is right. |
| observed (fails on both) | The baseline already failed: a pre-existing problem or a wrong expectation. |
| not-reproduced | The candidate met the expectation in this scenario. Other inputs may still fail. |
| inconclusive | A crash, timeout, invalid output, setup failure, a baseline control failure, or different expectations per run. Never evidence of the defect. |
| untested | No current receipt. |

The receipt (`RL-01.evidence.json`) binds the probe hash, the finding's claim and both revisions; editing the finding or
re-pinning makes it stale, and the report then ignores it. It is a consistency check, not a signature.

If a probe cannot run (a database, a service, a build step, a runtime that is missing), leave the finding untested and
state precisely what is missing and what would make it runnable. Never install dependencies, contact real services or
use real customer data or credentials in a probe.

## Safety

**Temporary copies are not a security sandbox.** The probe and the code it imports run with the user's permissions
(the AL adapter runs AL code inside the BC server). Get explicit authorization (`--trust`) after the user has seen the
probe, and for untrusted changes use a disposable environment without credentials or network. The probe process gets a
throwaway home directory, UTC and the trusted PATH, nothing else from the environment. Commands suggested by findings or
model output are never executed.

## Adapters

`scripts/lib/adapters/`: `node` (.mjs .cjs .js), `python` (.py) and `al` (.al test codeunits on Business Central, see
business-central.md). An adapter is a small module: `id`, `match(file)`, `runtime(context)`, optional `prepare({settings,
source})` (check prerequisites, return a context), optional `place(...)` (where the probe goes in the snapshot) and
`observe({cwd, probeName, timeoutMs, env, context, label})` returning an observation (`{outcome: pass|fail|measured|error,
expected, actual, detail, controls?, reason?}`). Snapshotting, classification, receipts and reporting stay generic.
Register a new adapter in `ADAPTERS` in `scripts/lib/evidence.mjs` and add a test.
