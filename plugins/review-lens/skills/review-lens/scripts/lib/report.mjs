// Builds the report model (report.json and the data inside report.html): code excerpts from Git at the pinned
// revisions, receipts checked against their claims, derived dispositions and the review outcome.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { binding, PERSPECTIVES, SEVERITIES } from './review.mjs';
import { summary, validateEvidence } from './evidence.mjs';
import { changedFiles, isPrivatePath } from './workspace.mjs';
import { freshness } from './target.mjs';
import { REQUIREMENTS } from './plan.mjs';
import { digest, git, readJson, VERSION } from './util.mjs';

function excerpt(repo, r, point, cache) {
  if (isPrivatePath(point.path)) return { ...point, error: 'private path' };
  const rev = point.side === 'base' ? r.target.base : r.target.head;
  const key = `${rev}:${point.path}`;
  if (!cache.has(key)) {
    try {
      const size = Number(git(repo, ['cat-file', '-s', key]).trim());
      const body = size < 5 * 1024 * 1024 ? git(repo, ['cat-file', 'blob', key]) : null;
      cache.set(key, body && !body.includes('\0') ? body.split(/\r?\n/) : null);
    } catch {
      cache.set(key, null);
    }
  }
  const lines = cache.get(key);
  if (!lines || point.line > lines.length) return { ...point, error: 'location not found at the pinned revision' };
  const start = Math.max(1, point.line - 6);
  const end = Math.min(lines.length, point.line + 6);
  return { ...point, start, lines: lines.slice(start - 1, end).map((l) => (l.length > 400 ? l.slice(0, 400) + '…' : l)) };
}

function receipt(dir, r, f) {
  const file = join(dir, `${f.id}.evidence.json`);
  if (!existsSync(file)) return { evidence: null, probe: null, evidenceState: 'none' };
  try {
    const rec = readJson(file);
    const e = validateEvidence(rec.evidence);
    const current = e.id === f.id && e.base === r.target.base && e.head === r.target.head && rec.binding === binding(r, f) &&
      typeof rec.probe === 'string' && digest(rec.probe) === e.probeSha256;
    return { evidence: e, probe: rec.probe, evidenceState: current ? 'current' : 'stale' };
  } catch (err) {
    return { evidence: null, probe: null, evidenceState: 'invalid', evidenceError: err.message };
  }
}

/** One verdict per verifier (the latest current one); stale verdicts are listed separately. */
function dispositionOf(r, f) {
  const bind = binding(r, f);
  const current = f.verification.filter((v) => v.binding === bind);
  const latest = [...new Map(current.map((v) => [v.by, v])).values()];
  const stale = f.verification.filter((v) => v.binding !== bind);
  const verdicts = [...new Set(latest.map((v) => v.verdict))];
  const disposition = !latest.length ? 'unverified' : verdicts.length > 1 ? 'contested' : verdicts[0];
  return { disposition, verdicts: latest, staleVerdicts: stale.length };
}

/** Whether the planned review actually ran. Failed and incomplete reviews never read as clean. */
export function outcome(r, findings, fresh) {
  const reasons = [];
  const warnings = [];
  const req = r.plan?.requires ?? REQUIREMENTS.quick;
  if (!r.plan) warnings.push('No review plan was recorded; the quick-profile minimum applies.');
  const ok = (kind, extra = () => true) => r.passes.filter((p) => p.ok && p.kind === kind && extra(p));
  const full = (p) => !p.area;
  // The host agent's own review ("local") is not independent of the change: it only counts for the quick profile.
  const local = ok('local');
  const discovery = [...ok('discovery'), ...((r.plan?.profile ?? 'quick') === 'quick' ? local : [])];
  if (!discovery.length && !local.length) reasons.push('No discovery pass completed.');
  else if (discovery.filter(full).length < req.discovery && !req.areas?.length) {
    reasons.push(`The ${r.plan?.profile ?? 'quick'} profile needs ${req.discovery} independent discovery pass(es); ${discovery.filter(full).length} completed.`);
  }
  for (const area of req.areas ?? []) if (!discovery.some((p) => p.area === area)) reasons.push(`Area ${area} has no completed discovery pass.`);
  if (req.areas?.length && !discovery.some(full)) reasons.push('No cross-component pass over the whole change completed.');
  if (req.adversarial && !ok('adversarial').length) reasons.push('The adversarial pass required by this profile did not run.');
  if (req.followUp && !ok('follow-up').length) reasons.push('The follow-up pass required by this profile did not run.');
  const failed = r.passes.filter((p) => !p.ok);
  if (failed.length) warnings.push(`${failed.length} pass(es) failed: ${failed.map((p) => `${p.id} ${p.provider} ${p.kind}`).join(', ')}.`);
  const needs = (f) => req.verify === 'all' || (req.verify === 'high' && ['critical', 'high'].includes(f.severity));
  const unverified = findings.filter((f) => needs(f) && f.disposition === 'unverified');
  if (unverified.length) reasons.push(`${unverified.length} finding(s) need independent verification: ${unverified.map((f) => f.id).join(', ')}.`);
  const severeRejected = r.rejected.filter((x) => ['critical', 'high'].includes(x.severity) && !x.resolvedBy && !x.dismissed);
  if (severeRejected.length) reasons.push(`${severeRejected.length} high-severity candidate(s) could not be anchored to the code and need a manual look.`);
  const staleEvidence = findings.filter((f) => f.evidenceState === 'stale' || f.evidenceState === 'invalid');
  if (staleEvidence.length) warnings.push(`Stale or invalid evidence ignored for ${staleEvidence.map((f) => f.id).join(', ')}.`);
  const severeUntested = findings.filter((f) => ['critical', 'high'].includes(f.severity) && !['disputed', 'intentional'].includes(f.disposition) && ['untested', 'inconclusive'].includes(f.status));
  if (severeUntested.length) warnings.push(`${severeUntested.length} high-severity finding(s) have no executable evidence (untested or inconclusive).`);
  if (!fresh.current) warnings.push(`Stale target: ${fresh.detail}`);
  const status = !discovery.length && !local.length ? 'failed' : reasons.length ? 'incomplete' : 'complete';
  const headline = {
    failed: 'Review failed: no reviewer completed. This is not a clean result.',
    incomplete: 'Review incomplete: the planned review did not fully run. Do not treat the result as clean.',
    complete: findings.length ? `Review complete: ${findings.length} finding(s).` : `Review complete: no findings from ${discovery.length} discovery pass(es). This is not proof of correctness.`,
  }[status];
  return { status, headline, reasons, warnings, stale: !fresh.current };
}

export function buildReport(repo, dir, r) {
  const cache = new Map();
  const files = changedFiles(repo, r);
  const passesById = Object.fromEntries(r.passes.map((p) => [p.id, p]));
  const findings = r.findings.map((f) => {
    const rec = receipt(dir, r, f);
    const disp = dispositionOf(r, f);
    const status = rec.evidenceState === 'current' ? rec.evidence.status : 'untested';
    const stages = [...new Set(f.foundIn.map((p) => passesById[p]?.kind).filter(Boolean))];
    return {
      ...f,
      caseHash: binding(r, f),
      code: [{ ...f.where, role: 'primary' }, ...f.related].map((p) => excerpt(repo, r, p, cache)),
      ...rec,
      status,
      evidenceSummary: summary(rec.evidenceState === 'current' ? rec.evidence : null),
      ...disp,
      stages,
      // One reviewer session: one provider and one pass, counting the passes of merged duplicates.
      singleSource: f.sources.length === 1 && new Set([...f.foundIn, ...f.mergedFrom.flatMap((m) => m.foundIn)]).size <= 1,
      attention: !!f.decision || disp.disposition === 'contested' || disp.disposition === 'unresolved' || status === 'measured',
    };
  }).sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || Number(b.attention) - Number(a.attention) || a.id.localeCompare(b.id));
  const fresh = freshness(repo, r.target);
  const providers = [...new Set(r.passes.map((p) => p.provider))];
  const count = (pred) => findings.filter(pred).length;
  return {
    ...r,
    generatedAt: new Date().toISOString(),
    generator: { name: 'review-lens', version: VERSION },
    changedFiles: files,
    perspectiveTitles: Object.fromEntries(PERSPECTIVES.map((p) => [p.id, p.title])),
    outcome: outcome(r, findings, fresh),
    stats: {
      bySeverity: Object.fromEntries(SEVERITIES.map((s) => [s, count((f) => f.severity === s)])),
      byStatus: Object.fromEntries(['reproduced', 'failing', 'measured', 'observed', 'not-reproduced', 'inconclusive', 'untested'].map((s) => [s, count((f) => f.status === s)])),
      byDisposition: Object.fromEntries(['confirmed', 'disputed', 'unresolved', 'pre-existing', 'intentional', 'contested', 'unverified'].map((s) => [s, count((f) => f.disposition === s)])),
      attention: count((f) => f.attention),
      providers: Object.fromEntries(providers.map((p) => [p, {
        passes: r.passes.filter((x) => x.provider === p).length,
        failed: r.passes.filter((x) => x.provider === p && !x.ok).length,
        findings: count((f) => f.sources.includes(p)),
        unique: count((f) => f.sources.length === 1 && f.sources[0] === p),
        costUsd: Math.round(r.passes.filter((x) => x.provider === p).reduce((n, x) => n + (x.costUsd ?? 0), 0) * 100) / 100,
      }])),
    },
    findings,
  };
}
