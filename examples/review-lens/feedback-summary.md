# Review Lens feedback summary

Reviews: 2 (from 2 export(s); the latest export per review wins). Findings: 18.

## Outcomes

| outcome | count |
| --- | ---: |
| confirmed | 8 |
| intentional | 2 |
| duplicate | 2 |
| incorrect-severity | 1 |
| unsure | 5 |

Accepted among rated findings: 9/13 (69.2%); high or critical: 6/6 (100%).
Rated means valid (confirmed, fixed, accepted risk, incorrect severity) or invalid (false positive, intentional, duplicate). Open, unsure, insufficient evidence and unclear explanation are not rated.
Severity corrections: 1 raised, 0 lowered. Missed defects reported: 1 (0 high or critical).

## By category

| category | valid | invalid | misses | severe misses |
| --- | ---: | ---: | ---: | ---: |
| correctness | 2 | 0 | 1 | 0 |
| business-logic | 1 | 2 | 0 | 0 |
| data-integrity | 1 | 1 | 0 | 0 |
| transactions | 1 | 0 | 0 | 0 |
| concurrency | 1 | 0 | 0 | 0 |
| idempotency | 2 | 1 | 0 | 0 |
| migration | 1 | 0 | 0 | 0 |

## By reviewer

| source | rated | valid | invalid | unique valid | unique valid severe |
| --- | ---: | ---: | ---: | ---: | ---: |
| claude | 13 | 9 | 4 | 9 | 6 |

## By stage that found it

| stage | rated | valid | invalid |
| --- | ---: | ---: | ---: |
| discovery | 10 | 8 | 2 |
| adversarial | 2 | 1 | 1 |
| follow-up | 1 | 0 | 1 |

## By evidence

| evidence | rated | valid | invalid |
| --- | ---: | ---: | ---: |
| reproduced | 2 | 2 | 0 |
| failing | 2 | 2 | 0 |
| untested | 9 | 5 | 4 |

## By verification

| verifier said | rated | valid | invalid |
| --- | ---: | ---: | ---: |
| confirmed | 11 | 9 | 2 |
| intentional | 2 | 0 | 2 |

## Provider runs

| provider | runs | failed | cost USD | models |
| --- | ---: | ---: | ---: | ---: |
| claude | 10 | 0 | 5.56 | claude-opus-5-5 |

## Next steps

- **correctness**: 1 missed (0 severe). Add a regression probe for each miss: Compare a normal input, a boundary input and an empty input on both revisions; assert the user-visible result. Then check whether a REVIEW.md rule would have pointed a reviewer there.
- **business-logic**: 2 invalid vs 1 valid. Sample the notes: missing context (add it to the intent or REVIEW.md "Not a problem here") or a prompt problem? Keep a known true positive as a counterexample before narrowing anything.
- Before adopting any change, replay known defective revisions and matched healthy ones (evals/review-lens) with and without it, keep a holdout set, and compare severe-defect recall and false findings on healthy controls.

Acceptance is not recall: feedback only covers what people rated, and unknown misses stay unknown. Measure recall with the evaluation cases.
This summary holds counts only (no notes, titles, paths or code). Small counts can still reveal patterns; check before sharing.
