# AL probes on Business Central

The `al` adapter runs a probe test codeunit on a real Business Central server through the bc-linux plugin's `bcl` CLI.
Per revision it materializes the snapshot, makes a `bcl workcopy` stamped for the instance, compiles the app, compiles
the test app with the probe added, publishes both and runs only the probe codeunit. Expect one to a few minutes per
revision.

## Prerequisites

- The bc-linux plugin, `bcl` on PATH, and a running instance (`bcl up --name <instance> ...`; `bcl ls`).
- The repository has an app folder and a test app folder that depends on it (with the test framework symbols the
  tests need). Tell Review Lens where they are in `.review-lens.json` at the base revision, or per command:

```json
{ "evidence": { "timeoutSeconds": 900, "bc": { "instance": "bc28", "app": "app", "test": "test", "runner": "websocket" } } }
```

```text
review-lens proof --dir <dir> --id RL-02 --probe <dir>/rl02.al --trust [--bc-instance bc28 --bc-app app --bc-test test]
```

## The probe

One test codeunit (`Subtype = Test`) in a free object id of the test app's range:

```al
codeunit 50150 "RL Probe Line Total"
{
    Subtype = Test;

    [Test]
    procedure LineTotalCountsEveryUnit()
    var
        Pricing: Codeunit "RL Pricing";
    begin
        // Requirement: 3 units at 12 cost 36.
        if Pricing.LineTotal(12, 3) <> 36 then
            Error('Expected 36 for 3 units at 12, got %1', Pricing.LineTotal(12, 3));
    end;

    [Test]
    procedure ControlSingleUnit()  // methods named Control* are negative controls
    var
        Pricing: Codeunit "RL Pricing";
    begin
        if Pricing.LineTotal(12, 1) <> 12 then
            Error('Expected 12 for 1 unit, got %1', Pricing.LineTotal(12, 1));
    end;
}
```

The expected value lives in the test's assertion; a failing check method means the expectation was violated, and the
error message becomes the observed `actual`. Methods whose names start with `Control` are controls. Use the test
isolation the test runner provides (each method rolls back) and create the records the scenario needs inside the test;
never depend on or modify company data you did not create. `expected: null` measurements are not available for AL: write
the probe so that it asserts the requirement, or leave the finding as a decision.

## Reading the result

The run is `inconclusive` when the snapshot does not compile, publishing fails, the probe codeunit does not run, or the
instance is down: a compile error is a broken probe or an incompatible revision, never evidence. Check the receipt's
`stderrTail`. The instance database is shared between the two revisions' runs: probes must not leave data behind
(rely on test isolation), and each run republishes the apps of its revision.

The server executes the reviewed AL code: treat the instance as disposable and never point the adapter at a shared,
production or customer environment.
