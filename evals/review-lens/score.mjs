// Scores Review Lens findings against a case's hidden answer key (expected.json). Pure functions; run.mjs does the I/O.
const SLACK = 2;
const SERIOUS = new Set(['critical', 'high']);

const inside = (anchor, loc) => anchor && anchor.path === loc.path && (anchor.side ?? 'head') === (loc.side ?? 'head')
  && anchor.line >= loc.lines[0] - SLACK && anchor.line <= loc.lines[1] + SLACK;
const anchors = (f) => [f.where, ...(f.related ?? [])].filter(Boolean);
const prose = (f) => [f.title, f.impact, f.expected, f.actual, f.fix, ...(f.flow ?? []), ...(f.preconditions ?? [])].join(' ').toLowerCase();

// strict: anchored in a defect location and about the same problem (a keyword or the category); possible: location only.
export function matchDefect(defect, f) {
  const primary = defect.locations.some((l) => inside(f.where, l));
  const located = primary || anchors(f).some((a) => defect.locations.some((l) => inside(a, l)));
  if (!located) return null;
  const text = prose(f);
  const words = (defect.keywords ?? []).filter((k) => text.includes(k.toLowerCase()));
  return words.length || f.category === defect.category ? { level: 'strict', primary, words } : { level: 'possible', primary, words };
}

export function scoreRun(c, key, findings) {
  const used = new Set();
  const defects = (key.defects ?? []).map((d) => {
    const hits = findings.map((f) => ({ f, m: matchDefect(d, f) })).filter((x) => x.m);
    const strict = hits.filter((x) => x.m.level === 'strict');
    const best = strict.length ? strict : hits;
    for (const x of best) used.add(x.f.id);
    return {
      id: d.id, severity: d.severity, category: d.category, scenario: d.scenario,
      found: strict.length ? 'strict' : hits.length ? 'possible' : 'missed',
      findings: best.map((x) => x.f.id),
      by: [...new Set(best.flatMap((x) => x.f.sources ?? []))].sort(),
      evidence: best.map((x) => x.f.status).filter(Boolean),
      decisionRaised: d.humanDecision ? best.some((x) => x.f.decision) : null,
    };
  });
  const rest = findings.filter((f) => !used.has(f.id));
  const traps = (key.traps ?? []).map((t) => ({ id: t.id, flaggedBy: rest.filter((f) => t.locations.some((l) => inside(f.where, l))).map((f) => f.id) }))
    .filter((t) => t.flaggedBy.length);
  const trapIds = new Set(traps.flatMap((t) => t.flaggedBy));
  return {
    case: c.id, kind: c.kind, split: c.split,
    findings: findings.length,
    defects,
    traps,
    // On a healthy case every finding is a false positive; on a defective case unlisted ones need a human look.
    falsePositives: c.kind === 'healthy' ? findings.map(brief) : rest.filter((f) => trapIds.has(f.id)).map(brief),
    unlisted: c.kind === 'healthy' ? [] : rest.filter((f) => !trapIds.has(f.id)).map(brief),
  };
}
const brief = (f) => ({ id: f.id, severity: f.severity, title: f.title, sources: f.sources, disposition: f.disposition ?? null, status: f.status ?? null });

const ratio = (n, d) => (d ? Math.round((n / d) * 1000) / 1000 : null);

export function summarize(runs) {
  const all = runs.flatMap((r) => r.score?.defects ?? []);
  const serious = all.filter((d) => SERIOUS.has(d.severity));
  const healthy = runs.filter((r) => r.score?.kind === 'healthy');
  const unique = {};
  for (const d of all) if (d.found === 'strict' && d.by.length === 1) unique[d.by[0]] = (unique[d.by[0]] ?? 0) + 1;
  const slice = (key) => Object.fromEntries([...new Set(all.map((d) => d[key]))].map((v) => {
    const xs = all.filter((d) => d[key] === v);
    return [v, { defects: xs.length, recall: ratio(xs.filter((d) => d.found === 'strict').length, xs.length) }];
  }));
  const fp = runs.flatMap((r) => r.score?.falsePositives ?? []);
  return {
    runs: runs.length,
    failedRuns: runs.filter((r) => !r.score).length,
    incompleteRuns: runs.filter((r) => r.outcome && r.outcome !== 'complete').length,
    recall: ratio(all.filter((d) => d.found === 'strict').length, all.length),
    lenientRecall: ratio(all.filter((d) => d.found !== 'missed').length, all.length),
    highSeverityRecall: ratio(serious.filter((d) => d.found === 'strict').length, serious.length),
    reproducedShare: ratio(all.filter((d) => d.found === 'strict' && d.evidence.includes('reproduced')).length, all.filter((d) => d.found === 'strict').length),
    decisionsRaised: ratio(all.filter((d) => d.decisionRaised === true).length, all.filter((d) => d.decisionRaised !== null).length),
    falsePositivesPerHealthyRun: healthy.length ? ratio(healthy.reduce((n, r) => n + r.score.falsePositives.length, 0), healthy.length) : null,
    seriousFalsePositives: fp.filter((f) => SERIOUS.has(f.severity)).length,
    trapsFlagged: runs.reduce((n, r) => n + (r.score?.traps.length ?? 0), 0),
    unlistedFindings: runs.reduce((n, r) => n + (r.score?.unlisted.length ?? 0), 0),
    uniqueByProvider: unique,
    byScenario: slice('scenario'),
    bySeverity: slice('severity'),
    bySplit: Object.fromEntries([...new Set(runs.map((r) => r.split))].map((s) => {
      const xs = runs.filter((r) => r.split === s).flatMap((r) => r.score?.defects ?? []);
      return [s, { defects: xs.length, recall: ratio(xs.filter((d) => d.found === 'strict').length, xs.length) }];
    })),
    costUsd: Math.round(runs.reduce((n, r) => n + (r.costUsd ?? 0), 0) * 100) / 100,
    durationMs: runs.reduce((n, r) => n + (r.durationMs ?? 0), 0),
  };
}

// Regressions of the reviewer: lower recall or more false positives than a stored summary of the same cases.
export function compare(current, baseline, { recallDrop = 0.1, fpRise = 0.5 } = {}) {
  const out = [];
  for (const k of ['highSeverityRecall', 'recall']) {
    if (current[k] !== null && baseline[k] !== null && current[k] < baseline[k] - recallDrop) out.push(`${k} fell from ${baseline[k]} to ${current[k]}.`);
  }
  const a = current.falsePositivesPerHealthyRun, b = baseline.falsePositivesPerHealthyRun;
  if (a !== null && b !== null && a > b + fpRise) out.push(`falsePositivesPerHealthyRun rose from ${b} to ${a}.`);
  if (current.seriousFalsePositives > baseline.seriousFalsePositives) out.push(`seriousFalsePositives rose from ${baseline.seriousFalsePositives} to ${current.seriousFalsePositives}.`);
  return out;
}
