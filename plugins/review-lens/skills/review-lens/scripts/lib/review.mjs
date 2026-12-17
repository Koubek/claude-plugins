// The review record (review.json): validation, finding normalization, merges and claim bindings.
// Reviewer output is untrusted: text is normalized and cut, structure is checked, and nothing is executed or followed.
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { check, digest, isSha, now, oneOf, pretty, required, text, VERSION } from './util.mjs';

export const SCHEMA = 'review-lens/v2';
export const PERSPECTIVES = JSON.parse(readFileSync(new URL('../prompts/perspectives.json', import.meta.url), 'utf8')).perspectives;
export const CATEGORIES = [...PERSPECTIVES.map((p) => p.id), 'other'];
export const SEVERITIES = ['critical', 'high', 'medium', 'low'];
export const CONFIDENCE = ['high', 'medium', 'low'];
export const VERDICTS = ['confirmed', 'disputed', 'unresolved', 'pre-existing', 'intentional'];
export const SOURCES = ['claude', 'codex', 'agent', 'human'];
export const PASS_KINDS = ['discovery', 'adversarial', 'follow-up', 'verification', 'local'];
export const ROLES = ['caller', 'consumer', 'guard', 'baseline', 'contract', 'config', 'test', 'related'];
export const PROFILES = ['quick', 'standard', 'deep'];

const list = (value, name, max) => {
  check(value === undefined || value === null || Array.isArray(value), `${name} must be a list.`);
  return (value ?? []).slice(0, max);
};
const integer = (v, name) => {
  check(Number.isSafeInteger(v) && v > 0, `${name} must be a positive line number.`);
  return v;
};

export function anchor(p, name = 'location') {
  check(p && typeof p === 'object', `Missing ${name}.`);
  const path = required(p.path, 512, `${name} path`);
  check(!/[\r\n\\:\0]/.test(path) && path.split('/').every((x) => x && x !== '.' && x !== '..'), `Use a repository-relative path with forward slashes: ${path}`);
  const out = { path, line: integer(p.line, `${name} line`), side: oneOf(p.side ?? 'head', ['head', 'base'], `${name} side`) };
  if (p.role !== undefined && p.role !== null) out.role = ROLES.includes(p.role) ? p.role : 'related';
  const note = text(p.note, 240);
  if (note) out.note = note;
  return out;
}

function decision(d) {
  if (d === null || d === undefined || d === '' || (typeof d === 'object' && !text(d.question, 440))) return null;
  check(typeof d === 'object', 'decision must be an object with question, owner and why, or null.');
  return {
    question: required(d.question, 440, 'decision question'),
    owner: required(d.owner, 120, 'decision owner'),
    why: required(d.why, 1200, 'decision why'),
    options: list(d.options, 'decision options', 4)
      .map((o) => ({ answer: text(o?.answer, 200), consequence: text(o?.consequence, 500) }))
      .filter((o) => o.answer && o.consequence),
  };
}

function sequence(s) {
  if (!s || typeof s !== 'object') return null;
  const actors = [...new Set(list(s.actors, 'sequence actors', 5).map((a) => text(a, 40)).filter(Boolean))];
  const steps = list(s.steps, 'sequence steps', 14)
    .map((x) => ({ from: text(x?.from, 40), to: text(x?.to, 40), label: text(x?.label, 160) }))
    .filter((x) => x.label && actors.includes(x.from) && actors.includes(x.to));
  return actors.length >= 2 && steps.length ? { actors, steps } : null;
}

/** Normalizes one finding claim (the part reviewers write). Throws UserError on a structural problem. */
export function claim(f) {
  check(f && typeof f === 'object', 'A finding must be an object.');
  const flow = list(f.flow, 'flow', 8).map((x) => text(x, 320)).filter(Boolean);
  check(flow.length >= 2, `Finding "${text(f.title, 80)}" needs at least two flow steps.`);
  const preconditions = list(f.preconditions ?? (f.condition ? [f.condition] : []), 'preconditions', 5).map((x) => text(x, 320)).filter(Boolean);
  check(preconditions.length >= 1, `Finding "${text(f.title, 80)}" needs at least one precondition.`);
  return {
    title: required(f.title, 180, 'title'),
    severity: oneOf(f.severity, SEVERITIES, 'severity'),
    category: CATEGORIES.includes(f.category) ? f.category : 'other',
    confidence: CONFIDENCE.includes(f.confidence) ? f.confidence : 'medium',
    impact: required(f.impact, 1200, 'impact'),
    preconditions,
    flow,
    expected: required(f.expected, 600, 'expected behavior'),
    actual: required(f.actual, 600, 'actual behavior'),
    where: anchor(f.where, 'primary location'),
    related: list(f.related, 'related', 6).map((p, i) => anchor(p, `related location ${i + 1}`)),
    sequence: sequence(f.sequence),
    decision: decision(f.decision),
    test: required(f.test, 1200, 'test'),
    fix: required(f.fix, 1200, 'fix'),
    uncertainty: text(f.uncertainty, 1200),
  };
}

/** Binds a claim to the exact review identity, revisions and intent: verdicts and receipts are only valid for it. */
export const binding = (r, f) => digest(JSON.stringify([r.reviewId, r.target.base, r.target.head, r.intent, claim(f)]));

function verification(v) {
  return {
    pass: required(v.pass, 16, 'verification pass'),
    by: oneOf(v.by, SOURCES, 'verifier'),
    verdict: oneOf(v.verdict, VERDICTS, 'verdict'),
    confidence: oneOf(v.confidence, CONFIDENCE, 'verdict confidence'),
    reason: required(v.reason, 1500, 'verdict reason'),
    evidence: list(v.evidence, 'verdict evidence', 4).map((p) => anchor(p, 'verdict evidence')),
    suggestedSeverity: SEVERITIES.includes(v.suggestedSeverity) ? v.suggestedSeverity : null,
    binding: required(v.binding, 64, 'verification binding'),
    at: text(v.at, 40) ?? now(),
  };
}

function finding(f, ids) {
  check(typeof f?.id === 'string' && /^RL-\d{2,6}$/.test(f.id) && !ids.has(f.id), `Use unique RL-01 style IDs (${f?.id}).`);
  ids.add(f.id);
  const sources = [...new Set(list(f.sources, 'sources', 4))].filter((s) => SOURCES.includes(s));
  check(sources.length, `${f.id} needs at least one source (${SOURCES.join(', ')}).`);
  return {
    id: f.id,
    sources,
    foundIn: [...new Set(list(f.foundIn, 'foundIn', 50).filter((p) => /^P\d{1,4}$/.test(p)))],
    ...claim(f),
    verification: list(f.verification, 'verification', 20).map(verification),
    mergedFrom: list(f.mergedFrom, 'mergedFrom', 50).map((m) => ({
      id: text(m.id, 12), title: required(m.title, 180, 'merged title'), severity: SEVERITIES.includes(m.severity) ? m.severity : null,
      sources: list(m.sources, 'merged sources', 4).filter((s) => SOURCES.includes(s)),
      foundIn: list(m.foundIn, 'merged passes', 50).filter((p) => /^P\d{1,4}$/.test(p)),
      where: anchor(m.where, 'merged location'),
    })),
  };
}

function pass(p) {
  const out = {
    id: required(p.id, 8, 'pass id'),
    kind: oneOf(p.kind, PASS_KINDS, 'pass kind'),
    provider: oneOf(p.provider, SOURCES, 'pass provider'),
    ok: oneOf(p.ok, [true, false], 'pass outcome'),
    startedAt: text(p.startedAt, 40),
    durationMs: Number.isSafeInteger(p.durationMs) ? p.durationMs : null,
  };
  for (const key of ['model', 'effort', 'area', 'error', 'cli']) {
    const v = text(p[key], key === 'error' ? 600 : 120);
    if (v) out[key] = v;
  }
  if (Array.isArray(p.perspectives)) out.perspectives = p.perspectives.filter((x) => CATEGORIES.includes(x));
  for (const key of ['returned', 'accepted', 'merged', 'rejected', 'missing']) if (Number.isSafeInteger(p[key])) out[key] = p[key];
  if (typeof p.costUsd === 'number' && Number.isFinite(p.costUsd)) out.costUsd = Math.round(p.costUsd * 10000) / 10000;
  return out;
}

export function validateReview(r) {
  check(r?.schema === SCHEMA, `Expected a ${SCHEMA} review.json${r?.schema ? ` (found ${r.schema}; start a new review)` : ''}.`);
  check(/^[a-f0-9-]{36}$/.test(r.reviewId), 'Invalid review id.');
  const t = r.target;
  check(t && isSha(t.base) && isSha(t.head) && isSha(t.tree) && t.base !== t.head, 'Invalid review target.');
  const ids = new Set();
  const findings = list(r.findings, 'findings', 2000).map((f) => finding(f, ids));
  return {
    schema: SCHEMA,
    reviewId: r.reviewId,
    createdAt: text(r.createdAt, 40) ?? now(),
    tool: { name: 'review-lens', version: text(r.tool?.version, 20) ?? VERSION },
    title: required(r.title, 240, 'title'),
    intent: required(r.intent, 12000, 'intent'),
    ...(r.demo === true ? { demo: true } : {}),
    target: {
      kind: oneOf(t.kind, ['range', 'commit', 'staged', 'worktree'], 'target kind'),
      base: t.base, head: t.head, tree: t.tree,
      baseRef: text(t.baseRef, 200), headRef: text(t.headRef, 200), pinnedAt: text(t.pinnedAt, 40),
    },
    plan: r.plan ?? null,
    passes: list(r.passes, 'passes', 500).map(pass),
    gaps: list(r.gaps, 'gaps', 500).map((g) => text(g, 1400)).filter(Boolean),
    rejected: list(r.rejected, 'rejected', 1000).map((x) => ({
      pass: text(x.pass, 16), title: text(x.title, 180) ?? '(untitled)', severity: SEVERITIES.includes(x.severity) ? x.severity : null,
      path: text(x.path, 512), line: Number.isSafeInteger(x.line) ? x.line : null, reason: text(x.reason, 400) ?? 'invalid',
      resolvedBy: text(x.resolvedBy, 12), dismissed: text(x.dismissed, 600),
    })),
    findings,
    carried: list(r.carried, 'carried', 500).map((c) => ({
      id: required(c.id, 12, 'carried id'), title: required(c.title, 180, 'carried title'),
      severity: oneOf(c.severity, SEVERITIES, 'carried severity'), category: CATEGORIES.includes(c.category) ? c.category : 'other',
      where: anchor(c.where, 'carried location'), fromReview: required(c.fromReview, 36, 'carried review id'),
      previousStatus: text(c.previousStatus, 20) ?? 'untested', probeName: text(c.probeName, 255),
      probe: typeof c.probe === 'string' && c.probe.length <= 1024 * 1024 ? c.probe : null,
      baseline: c.baseline !== false, adapter: text(c.adapter, 20),
    })),
  };
}

export const serialize = (r) => pretty(validateReview(r));

export function newReview({ target, title, intent }) {
  return validateReview({
    schema: SCHEMA, reviewId: randomUUID(), createdAt: now(), tool: { version: VERSION },
    title, intent, target, plan: null, passes: [], gaps: [], rejected: [], findings: [], carried: [],
  });
}

const nextId = (r) => {
  const all = [...r.findings.flatMap((f) => [f.id, ...f.mergedFrom.map((m) => m.id).filter(Boolean)])];
  const n = Math.max(0, ...all.map((id) => Number(id.slice(3))));
  return 'RL-' + String(n + 1).padStart(2, '0');
};
export const nextPass = (r) => 'P' + (r.passes.length + 1);
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const same = (a, b) => norm(a.title) === norm(b.title) && a.where.path === b.where.path && a.where.side === b.where.side && Math.abs(a.where.line - b.where.line) <= 2;

/** Adds a validated claim from `source` found in pass `passId`. Exact duplicates gain attribution instead of a new id. */
export function addFinding(r, c, source, passId) {
  const match = r.findings.find((f) => same(f, c));
  if (match) {
    if (!match.sources.includes(source)) match.sources.push(source);
    if (passId && !match.foundIn.includes(passId)) match.foundIn.push(passId);
    // Like merge(): a more severe reading of the same claim is kept and raises the severity, never dropped.
    if (SEVERITIES.indexOf(c.severity) < SEVERITIES.indexOf(match.severity)) {
      match.mergedFrom.push({ id: null, title: c.title, severity: c.severity, sources: [source], foundIn: passId ? [passId] : [], where: c.where });
      match.severity = c.severity;
    }
    return { id: match.id, merged: true };
  }
  const id = nextId(r);
  r.findings.push({ id, sources: [source], foundIn: passId ? [passId] : [], ...c, verification: [], mergedFrom: [] });
  return { id, merged: false };
}

/** Findings that look like the same root cause (same file, nearby lines, same category). A hint only: the agent decides. */
export function possibleDuplicates(r) {
  const pairs = [];
  r.findings.forEach((a, i) => r.findings.slice(i + 1).forEach((b) => {
    if (a.where.path === b.where.path && a.where.side === b.where.side && Math.abs(a.where.line - b.where.line) <= 8 && a.category === b.category) pairs.push([a.id, b.id]);
  }));
  return pairs;
}

/** Consolidates duplicates into `into`: attribution and the merged claims are kept. A raised severity changes the claim, so earlier verdicts on it show as stale. */
export function merge(r, into, others) {
  const target = r.findings.find((f) => f.id === into);
  check(target, `Unknown finding ${into}.`);
  check(others.length, 'Name at least one finding to merge.');
  for (const id of others) {
    check(id !== into, 'A finding cannot be merged into itself.');
    const f = r.findings.find((x) => x.id === id);
    check(f, `Unknown finding ${id}.`);
    target.sources = [...new Set([...target.sources, ...f.sources])];
    target.foundIn = [...new Set([...target.foundIn, ...f.foundIn])];
    target.mergedFrom.push({ id: f.id, title: f.title, severity: f.severity, sources: f.sources, foundIn: f.foundIn, where: f.where }, ...f.mergedFrom);
    // A more severe duplicate raises the consolidated severity: merging must never hide the worst reading.
    if (SEVERITIES.indexOf(f.severity) < SEVERITIES.indexOf(target.severity)) target.severity = f.severity;
    r.findings = r.findings.filter((x) => x !== f);
  }
}

/** Records verifier verdicts. Every finding stays; a missing or malformed verdict leaves the finding unverified. */
export function addVerdicts(r, verdicts, by, passId, { only, requireCaseHash = false, path = (p) => p } = {}) {
  const seen = new Set();
  for (let v of verdicts) {
    const f = r.findings.find((x) => x.id === v?.id);
    if (!f || seen.has(f.id) || (only && !only.has(f.id))) continue;
    // An imported verdict must name the claim it judged (report.json caseHash); one about an older wording is refused.
    if (requireCaseHash && v.caseHash !== binding(r, f)) continue;
    if (Array.isArray(v.evidence)) v = { ...v, evidence: v.evidence.map((p) => (p && typeof p === 'object' ? path(p) : p)) };
    try {
      f.verification.push(verification({ ...v, pass: passId, by, binding: binding(r, f) }));
      seen.add(f.id);
    } catch { /* counted as missing by the caller */ }
  }
  return seen;
}
