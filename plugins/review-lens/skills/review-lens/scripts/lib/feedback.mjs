// Human feedback on findings: validation of exports, sanitization for sharing, and aggregation across reviews.
// Feedback is untrusted data. The aggregate holds only counts, fixed labels and ratios: no notes, titles, paths or code.
import { CATEGORIES, SEVERITIES, SOURCES } from './review.mjs';
import { check, text } from './util.mjs';

export const FEEDBACK_SCHEMA = 'review-lens/feedback-v2';
export const OUTCOMES = ['open', 'confirmed', 'false-positive', 'fixed', 'accepted-risk', 'intentional', 'duplicate',
  'incorrect-severity', 'insufficient-evidence', 'unclear-explanation', 'unsure'];
const VALID = ['confirmed', 'fixed', 'accepted-risk', 'incorrect-severity'];
const INVALID = ['false-positive', 'intentional', 'duplicate'];
const STAGES = ['discovery', 'adversarial', 'follow-up', 'local', 'verification', 'unknown'];
const EVIDENCE = ['reproduced', 'failing', 'measured', 'observed', 'not-reproduced', 'inconclusive', 'untested'];
const DISPOSITIONS = ['confirmed', 'disputed', 'unresolved', 'pre-existing', 'intentional', 'contested', 'unverified'];
const severe = (s) => s === 'critical' || s === 'high';

const isoDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(s) && Number.isFinite(Date.parse(s));
const pick = (v, allowed, fallback) => (allowed.includes(v) ? v : fallback);

/** Validates and normalizes one export. Throws with the input position on a structural problem. */
export function normalizeFeedback(f, index = 0) {
  const where = `feedback input ${index + 1}`;
  check(f?.schema === FEEDBACK_SCHEMA, `${where}: expected ${FEEDBACK_SCHEMA}${f?.schema ? ` (found ${f.schema})` : ''}.`);
  check(typeof f.reviewId === 'string' && /^[a-f0-9-]{36}$/.test(f.reviewId) && isoDate(f.exportedAt), `${where}: invalid review id or export time.`);
  check(Array.isArray(f.issues) && Array.isArray(f.misses ?? []), `${where}: issues and misses must be lists.`);
  const ids = new Set();
  const issues = f.issues.slice(0, 2000).map((i) => {
    check(typeof i?.id === 'string' && /^RL-\d{2,6}$/.test(i.id) && !ids.has(i.id), `${where}: invalid or repeated issue id.`);
    ids.add(i.id);
    check(SEVERITIES.includes(i.severity) && OUTCOMES.includes(i.outcome), `${where}: ${i.id} has an invalid severity or outcome.`);
    return {
      id: i.id, caseHash: typeof i.caseHash === 'string' && /^[a-f0-9]{64}$/.test(i.caseHash) ? i.caseHash : null,
      title: text(i.title, 180), severity: i.severity, category: pick(i.category, CATEGORIES, 'other'),
      sources: (Array.isArray(i.sources) ? i.sources : []).filter((s) => SOURCES.includes(s)),
      stages: (Array.isArray(i.stages) ? i.stages : []).filter((s) => STAGES.includes(s)),
      evidence: pick(i.evidence, EVIDENCE, 'untested'), disposition: pick(i.disposition, DISPOSITIONS, 'unverified'),
      attention: i.attention === true, outcome: i.outcome,
      correctedSeverity: SEVERITIES.includes(i.correctedSeverity) ? i.correctedSeverity : null,
      duplicateOf: typeof i.duplicateOf === 'string' && /^RL-\d{2,6}$/.test(i.duplicateOf) ? i.duplicateOf : null,
      note: text(i.note, 2000),
    };
  });
  const misses = (f.misses ?? []).slice(0, 500).map((m) => {
    check(SEVERITIES.includes(m?.severity), `${where}: a missed defect needs a severity.`);
    return { category: pick(m.category, CATEGORIES, 'other'), severity: m.severity, location: text(m.location, 300), note: text(m.note, 2000) };
  });
  const rv = f.review ?? {};
  return {
    schema: FEEDBACK_SCHEMA, reviewId: f.reviewId, exportedAt: f.exportedAt, sanitized: f.sanitized === true,
    review: {
      toolVersion: text(rv.toolVersion, 20), profile: text(rv.profile, 20), tier: text(rv.tier, 20), targetKind: text(rv.targetKind, 20),
      outcome: text(rv.outcome, 20), changedFiles: Number.isSafeInteger(rv.changedFiles) ? rv.changedFiles : null,
      changedLines: Number.isSafeInteger(rv.changedLines) ? rv.changedLines : null, title: text(rv.title, 240),
      passes: (Array.isArray(rv.passes) ? rv.passes : []).slice(0, 200).map((p) => ({
        kind: pick(p?.kind, STAGES, 'unknown'), provider: pick(p?.provider, SOURCES, 'agent'), model: text(p?.model, 80), effort: text(p?.effort, 20),
        ok: p?.ok === true, durationMs: Number.isSafeInteger(p?.durationMs) ? p.durationMs : null,
        costUsd: typeof p?.costUsd === 'number' ? p.costUsd : null,
      })),
    },
    issues,
    misses,
  };
}

/** Removes what can reveal source or project details (titles, notes, locations, finding ids, case hashes). The random review id stays (it deduplicates exports), as do model names. */
export function sanitize(f) {
  return {
    ...f,
    sanitized: true,
    review: { ...f.review, title: null },
    issues: f.issues.map((i, n) => ({ ...i, id: `RL-${String(n + 1).padStart(2, '0')}`, caseHash: null, title: null, note: null, duplicateOf: null })),
    misses: f.misses.map((m) => ({ ...m, location: null, note: null })),
  };
}

const ratio = (n, d) => (d ? `${n}/${d} (${Math.round((1000 * n) / d) / 10}%)` : 'n/a');
const tally = (rows, key, keys) => Object.fromEntries(keys.map((k) => [k, rows.filter((r) => r[key] === k).length]));

/** Aggregates exports (the latest export per review wins) into a JSON summary. */
export function aggregate(records) {
  check(Array.isArray(records) && records.length, 'Supply at least one feedback export.');
  const latest = new Map();
  records.map(normalizeFeedback).forEach((r) => {
    const prev = latest.get(r.reviewId);
    if (!prev || Date.parse(r.exportedAt) >= Date.parse(prev.exportedAt)) latest.set(r.reviewId, r);
  });
  const reviews = [...latest.values()];
  const issues = reviews.flatMap((r) => r.issues.map((i) => ({ ...i, profile: r.review.profile ?? 'unknown' })));
  const misses = reviews.flatMap((r) => r.misses.map((m) => ({ ...m, profile: r.review.profile ?? 'unknown' })));
  const valid = (i) => VALID.includes(i.outcome);
  const invalid = (i) => INVALID.includes(i.outcome);
  const rated = issues.filter((i) => valid(i) || invalid(i));
  const group = (rows, keyFn, keys) => Object.fromEntries(keys.map((k) => {
    const g = rows.filter((i) => keyFn(i).includes(k));
    return [k, { rated: g.filter((i) => valid(i) || invalid(i)).length, valid: g.filter(valid).length, invalid: g.filter(invalid).length }];
  }).filter(([, v]) => v.rated));
  const passes = reviews.flatMap((r) => r.review.passes);
  return {
    reviews: reviews.length,
    exports: records.length,
    findings: issues.length,
    outcomes: tally(issues, 'outcome', OUTCOMES),
    precision: { all: [rated.filter(valid).length, rated.length], severe: [rated.filter((i) => valid(i) && severe(i.severity)).length, rated.filter((i) => severe(i.severity)).length] },
    severityCorrections: {
      raised: issues.filter((i) => i.correctedSeverity && SEVERITIES.indexOf(i.correctedSeverity) < SEVERITIES.indexOf(i.severity)).length,
      lowered: issues.filter((i) => i.correctedSeverity && SEVERITIES.indexOf(i.correctedSeverity) > SEVERITIES.indexOf(i.severity)).length,
    },
    byCategory: Object.fromEntries(CATEGORIES.map((c) => [c, {
      valid: issues.filter((i) => i.category === c && valid(i)).length,
      invalid: issues.filter((i) => i.category === c && invalid(i)).length,
      misses: misses.filter((m) => m.category === c).length,
      severeMisses: misses.filter((m) => m.category === c && severe(m.severity)).length,
    }]).filter(([, v]) => v.valid + v.invalid + v.misses)),
    bySource: Object.fromEntries(Object.entries(group(issues, (i) => i.sources, SOURCES)).map(([k, v]) => [k, {
      ...v, uniqueValid: issues.filter((i) => valid(i) && i.sources.length === 1 && i.sources[0] === k).length,
      uniqueValidSevere: issues.filter((i) => valid(i) && severe(i.severity) && i.sources.length === 1 && i.sources[0] === k).length,
    }])),
    byStage: group(issues, (i) => i.stages, STAGES),
    byEvidence: group(issues, (i) => [i.evidence], EVIDENCE),
    byDisposition: group(issues, (i) => [i.disposition], DISPOSITIONS),
    byProfile: Object.fromEntries([...new Set([...issues, ...misses].map((x) => x.profile))].map((p) => [p, {
      valid: issues.filter((i) => i.profile === p && valid(i)).length, invalid: issues.filter((i) => i.profile === p && invalid(i)).length,
      misses: misses.filter((m) => m.profile === p).length,
    }])),
    disagreements: {
      reproducedButInvalid: issues.filter((i) => ['reproduced', 'failing'].includes(i.evidence) && invalid(i)).length,
      disputedButValid: issues.filter((i) => i.disposition === 'disputed' && valid(i)).length,
      confirmedButInvalid: issues.filter((i) => i.disposition === 'confirmed' && invalid(i)).length,
      validButNotReproduced: issues.filter((i) => i.evidence === 'not-reproduced' && valid(i)).length,
    },
    quality: { insufficientEvidence: issues.filter((i) => i.outcome === 'insufficient-evidence').length, unclear: issues.filter((i) => i.outcome === 'unclear-explanation').length },
    misses: { total: misses.length, severe: misses.filter((m) => severe(m.severity)).length },
    passes: Object.fromEntries(SOURCES.map((s) => {
      const p = passes.filter((x) => x.provider === s);
      return [s, { runs: p.length, failed: p.filter((x) => !x.ok).length, costUsd: Math.round(p.reduce((n, x) => n + (x.costUsd ?? 0), 0) * 100) / 100,
        models: [...new Set(p.map((x) => x.model).filter(Boolean))].slice(0, 6) }];
    }).filter(([, v]) => v.runs)),
  };
}

const CHECKS = {
  correctness: 'Compare a normal input, a boundary input and an empty input on both revisions; assert the user-visible result.',
  'business-logic': 'Turn the acceptance criterion into a table of inputs and expected outcomes; replay it on both revisions.',
  'data-integrity': 'Write through the changed path, read back through an unchanged consumer, and compare stored values and units.',
  transactions: 'Inject a failure between the two writes and assert the stored state after rollback and retry.',
  concurrency: 'Force two operations to overlap at the suspected step and assert the final state and the number of side effects.',
  idempotency: 'Deliver the same request twice (and once with a new attempt id) and count the side effects.',
  authorization: 'Run the same operation as an allowed user and as a user from another scope or tenant.',
  compatibility: 'Read a record written by the old version with the new code, and call the old client contract.',
  migration: 'Run the migration on a copy with legacy rows, then roll back; compare row counts and values.',
  deployment: 'Run old and new versions against the same data and configuration and compare behavior.',
  performance: 'Replay a representative data size on both revisions and compare query counts or resource use.',
  'error-handling': 'Make the dependency fail and assert the reported status, cleanup and retry behavior.',
  'test-quality': 'Mutate the changed line and check that a test fails.',
  other: 'Ask the owner which guarantee failed and recreate the smallest sequence that violates it.',
};

/** A shareable Markdown summary (counts only) plus deterministic next steps. */
export function summarize(records) {
  const a = aggregate(records);
  const out = [
    '# Review Lens feedback summary', '',
    `Reviews: ${a.reviews} (from ${a.exports} export(s); the latest export per review wins). Findings: ${a.findings}.`, '',
    '## Outcomes', '',
    '| outcome | count |', '| --- | ---: |',
    ...Object.entries(a.outcomes).filter(([, n]) => n).map(([k, n]) => `| ${k} | ${n} |`), '',
    `Accepted among rated findings: ${ratio(...a.precision.all)}; high or critical: ${ratio(...a.precision.severe)}.`,
    'Rated means valid (confirmed, fixed, accepted risk, incorrect severity) or invalid (false positive, intentional, duplicate). Open, unsure, insufficient evidence and unclear explanation are not rated.',
    `Severity corrections: ${a.severityCorrections.raised} raised, ${a.severityCorrections.lowered} lowered. Missed defects reported: ${a.misses.total} (${a.misses.severe} high or critical).`, '',
  ];
  const table = (title, rows, cols) => {
    const entries = Object.entries(rows);
    if (!entries.length) return;
    out.push(`## ${title}`, '', `| ${cols.join(' | ')} |`, `| ${cols.map((_, i) => (i ? '---:' : '---')).join(' | ')} |`);
    for (const [k, v] of entries) out.push(`| ${k} | ${Object.values(v).map((x) => (Array.isArray(x) ? x.join(', ') || '-' : x)).join(' | ')} |`);
    out.push('');
  };
  table('By category', a.byCategory, ['category', 'valid', 'invalid', 'misses', 'severe misses']);
  table('By reviewer', a.bySource, ['source', 'rated', 'valid', 'invalid', 'unique valid', 'unique valid severe']);
  table('By stage that found it', a.byStage, ['stage', 'rated', 'valid', 'invalid']);
  table('By evidence', a.byEvidence, ['evidence', 'rated', 'valid', 'invalid']);
  table('By verification', a.byDisposition, ['verifier said', 'rated', 'valid', 'invalid']);
  table('Provider runs', a.passes, ['provider', 'runs', 'failed', 'cost USD', 'models']);
  out.push('## Next steps', '');
  const next = [];
  for (const [c, v] of Object.entries(a.byCategory).sort((x, y) => y[1].severeMisses - x[1].severeMisses || y[1].misses - x[1].misses)) {
    if (v.misses) next.push(`**${c}**: ${v.misses} missed (${v.severeMisses} severe). Add a regression probe for each miss: ${CHECKS[c]} Then check whether a REVIEW.md rule would have pointed a reviewer there.`);
  }
  for (const [c, v] of Object.entries(a.byCategory)) {
    if (v.invalid >= 2 && v.invalid >= v.valid) next.push(`**${c}**: ${v.invalid} invalid vs ${v.valid} valid. Sample the notes: missing context (add it to the intent or REVIEW.md "Not a problem here") or a prompt problem? Keep a known true positive as a counterexample before narrowing anything.`);
  }
  const d = a.disagreements;
  if (d.disputedButValid) next.push(`Verification disputed ${d.disputedButValid} finding(s) people judged valid: inspect those verdicts first; a verifier that discards real defects costs recall.`);
  if (d.reproducedButInvalid) next.push(`${d.reproducedButInvalid} finding(s) had executable evidence but were judged invalid: check the probe's expected value against the real requirement.`);
  if (d.validButNotReproduced) next.push(`${d.validButNotReproduced} valid finding(s) were not reproduced by their probe: check the probe's inputs, setup and event order.`);
  if (a.quality.insufficientEvidence) next.push(`${a.quality.insufficientEvidence} finding(s) lacked evidence: make the probe step mandatory for their categories.`);
  if (a.quality.unclear) next.push(`${a.quality.unclear} explanation(s) were unclear: compare them with the finding-writing guidance (plain impact, concrete flow).`);
  if (a.severityCorrections.raised + a.severityCorrections.lowered >= 2) next.push('Severity was corrected more than once: compare the corrected cases with the severity definitions in the prompts.');
  if (a.outcomes.open + a.outcomes.unsure > a.findings / 2) next.push('More than half the findings are open or unsure: record decisions and export again before drawing conclusions.');
  next.push('Before adopting any change, replay known defective revisions and matched healthy ones (evals/review-lens) with and without it, keep a holdout set, and compare severe-defect recall and false findings on healthy controls.');
  out.push(...next.map((n) => `- ${n}`), '',
    'Acceptance is not recall: feedback only covers what people rated, and unknown misses stay unknown. Measure recall with the evaluation cases.',
    'This summary holds counts only (no notes, titles, paths or code). Small counts can still reveal patterns; check before sharing.', '');
  return out.join('\n');
}
