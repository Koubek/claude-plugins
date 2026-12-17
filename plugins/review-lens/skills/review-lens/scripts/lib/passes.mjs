// Phases B–E: independent discovery passes, adversarial and follow-up passes, imports from the host agent, and
// independent verification. Every pass is recorded with its outcome; nothing a reviewer reports is dropped silently.
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { addFinding, addVerdicts, binding, claim, nextPass, PERSPECTIVES, SEVERITIES } from './review.mjs';
import { runProvider } from './providers.mjs';
import { changedFiles, isPrivatePath, workspace } from './workspace.mjs';
import { check, git, pretty, text, UserError, write } from './util.mjs';

const asset = (name) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
const FINDINGS_SCHEMA = JSON.parse(asset('schemas/findings.schema.json'));
const VERDICTS_SCHEMA = JSON.parse(asset('schemas/verdicts.schema.json'));
for (const s of [FINDINGS_SCHEMA, VERDICTS_SCHEMA]) delete s.$schema;
const VERIFY_BATCH = 8;

/** Line counts of files at a revision, cached per review run. */
export function lineCounter(repo) {
  const cache = new Map();
  return (rev, path) => {
    const key = `${rev}:${path}`;
    if (!cache.has(key)) {
      let n = null;
      try {
        const size = Number(git(repo, ['cat-file', '-s', key]).trim());
        if (size <= 8 * 1024 * 1024) {
          const body = git(repo, ['cat-file', 'blob', key]);
          if (!body.includes('\0')) n = body.split(/\r?\n/).length - (body.endsWith('\n') ? 1 : 0);
        }
      } catch { /* missing file */ }
      cache.set(key, n);
    }
    return cache.get(key);
  };
}

/** Checks a claim's locations. Returns the claim (bad related locations removed) or throws with the reason. */
export function anchorClaim(r, c, lines, changed) {
  const where = (p) => {
    if (isPrivatePath(p.path)) return 'private path';
    const n = lines(p.side === 'base' ? r.target.base : r.target.head, p.path);
    if (n === null) return `${p.path} does not exist on the ${p.side} side`;
    if (p.line > n) return `${p.path} has ${n} lines on the ${p.side} side, not ${p.line}`;
    return null;
  };
  const problem = where(c.where);
  if (problem) throw new UserError(problem);
  if (!changed.has(c.where.path)) throw new UserError(`primary location ${c.where.path} is not a changed file`);
  return { ...c, related: c.related.filter((p) => !where(p)) };
}

/** Reviewers read after/ and before/ in the workspace; maps those paths back to the repository (unless the repository really has that folder). */
export const repoPath = (r, lines) => (p) => {
  const m = typeof p?.path === 'string' && /^(after|before)\/(.+)$/.exec(p.path);
  if (!m || lines(p.side === 'base' ? r.target.base : r.target.head, p.path) !== null) return p;
  return { ...p, path: m[2] };
};

const MAX_FINDINGS = 200;

function ingestFindings(r, value, { source, passId, lines, changed }) {
  const stats = { returned: 0, accepted: 0, merged: 0, rejected: 0 };
  const findings = Array.isArray(value?.findings) ? value.findings : null;
  check(findings, 'The response has no findings list.');
  const path = repoPath(r, lines);
  for (const [n, raw] of findings.slice(0, 1000).entries()) {
    stats.returned++;
    try {
      check(n < MAX_FINDINGS, `only the first ${MAX_FINDINGS} findings of one response are read`);
      check(raw && typeof raw === 'object', 'not a finding object');
      const c = anchorClaim(r, claim({ ...raw, where: path(raw.where), related: Array.isArray(raw.related) ? raw.related.map(path) : raw.related }), lines, changed);
      const { id, merged } = addFinding(r, c, source, passId);
      stats[merged ? 'merged' : 'accepted']++;
      // A re-anchored candidate resolves its earlier rejection.
      for (const x of r.rejected) if (!x.resolvedBy && x.title && x.title.toLowerCase() === c.title.toLowerCase()) x.resolvedBy = id;
    } catch (e) {
      stats.rejected++;
      r.rejected.push({
        pass: passId, title: text(raw?.title, 180) ?? '(untitled)', severity: SEVERITIES.includes(raw?.severity) ? raw.severity : null,
        path: text(raw?.where?.path, 512), line: Number.isSafeInteger(raw?.where?.line) ? raw.where.line : null, reason: text(e.message, 400),
      });
    }
  }
  for (const g of (Array.isArray(value.gaps) ? value.gaps : []).slice(0, 50)) {
    const gap = text(g, 1200);
    if (gap) r.gaps.push(`${source} (${passId}): ${gap}`);
  }
  return stats;
}

function focus(r, kind, perspectives, area) {
  const parts = ['## Focus for this pass', ''];
  const list = PERSPECTIVES.filter((p) => perspectives.includes(p.id));
  parts.push('Cover every perspective below; they are where a miss would be costly in this change. Report a serious defect outside them too.', '');
  for (const p of list) parts.push(`- **${p.title}** (${p.id}): ${p.focus}`);
  if (area) {
    parts.push('', `This pass covers one area of a large change: **${area.name}**. Concentrate on these changed files, but follow their callers and consumers anywhere:`, '');
    for (const f of area.files.slice(0, 200)) parts.push(`- ${f}`);
  }
  if (kind === 'adversarial') parts.push('', asset('prompts/adversarial.md').trim());
  if (kind === 'follow-up' || kind === 'adversarial') {
    if (r.findings.length) {
      parts.push('', 'Already reported by earlier passes. Do not repeat them; look for DIFFERENT root causes, including in code paths the earlier passes did not reach:', '');
      for (const f of r.findings) parts.push(`- ${f.title} (${f.where.path}:${f.where.line})`);
    }
  }
  return parts.join('\n');
}

export function discoveryPrompt(r, kind, perspectives, area) {
  return asset('prompts/discover.md').replace('{{FOCUS}}', focus(r, kind, perspectives, area));
}

function record(r, dir, passId, res, base) {
  const p = { id: passId, ...base, provider: res.meta?.provider ?? base.provider, ok: res.ok, startedAt: res.meta?.startedAt, durationMs: res.meta?.durationMs };
  if (res.meta?.model) p.model = res.meta.model;
  if (res.meta?.effort) p.effort = res.meta.effort;
  if (typeof res.meta?.costUsd === 'number') p.costUsd = res.meta.costUsd;
  if (res.raw) {
    // Raw responses stay local for inspection; they are untrusted model output.
    mkdirSync(join(dir, 'raw'), { recursive: true, mode: 0o700 });
    write(join(dir, 'raw', `${passId}-${p.provider}.json`), res.raw);
  }
  r.passes.push(p);
  return p;
}

/** Runs independent provider passes in parallel on the pinned workspace. Returns true when every pass succeeded. */
export async function scan({ r, repo, dir, providers, kind = 'discovery', perspectives, area, settings = {}, rules }) {
  check(['discovery', 'adversarial', 'follow-up'].includes(kind), 'Choose --pass discovery, adversarial or follow-up.');
  const areaPlan = area ? r.plan?.areas?.find((a) => a.name === area) : null;
  check(!area || areaPlan, `Unknown area ${area}. Run plan first; areas: ${(r.plan?.areas ?? []).map((a) => a.name).join(', ') || 'none'}.`);
  const active = perspectives ?? r.plan?.perspectives ?? PERSPECTIVES.filter((p) => p.base).map((p) => p.id);
  const ws = workspace(repo, dir, r, rules);
  if (ws.omitted) {
    const gap = `${ws.omitted} snapshot entries (private paths, links or submodules) were not shown to reviewers.`;
    if (!r.gaps.includes(gap)) r.gaps.push(gap);
  }
  const prompt = discoveryPrompt(r, kind, active, areaPlan);
  const ids = Object.fromEntries(providers.map((p, i) => [p, 'P' + (r.passes.length + 1 + i)]));
  // Reserve pass ids before the parallel calls so attribution stays stable.
  const results = await Promise.all(providers.map((provider) => runProvider({
    provider, cwd: ws.root, prompt, schema: FINDINGS_SCHEMA, ...settings[provider],
  })));
  const lines = lineCounter(repo);
  const changed = new Set(changedFiles(repo, r).map((f) => f.path));
  let ok = true;
  results.forEach((res, i) => {
    const provider = providers[i];
    const passId = ids[provider];
    const p = record(r, dir, passId, res, { kind, provider, perspectives: active, ...(area ? { area } : {}) });
    if (res.ok) {
      try {
        Object.assign(p, ingestFindings(r, res.value, { source: provider, passId, lines, changed }));
      } catch (e) {
        p.ok = false;
        p.error = text(e.message, 600);
      }
    } else {
      p.error = text(res.error, 600);
    }
    if (!p.ok) {
      ok = false;
      r.gaps.push(`${provider} ${kind} pass ${passId} did not complete: ${p.error}`);
    }
  });
  r.gaps = [...new Set(r.gaps)];
  return ok;
}

/** Imports host-side work: findings and gaps from the agent's own review or a native subagent, and/or verdicts. */
export function importWork(r, repo, value, { source, kind }) {
  check(value && typeof value === 'object', 'Expected a JSON object with findings, gaps and/or verdicts.');
  check(value.findings || value.verdicts || value.dismiss, 'Nothing to import: supply findings, verdicts and/or dismiss.');
  const out = {};
  // {"dismiss": [{"index": 0, "reason": "..."}]}: a rejected candidate judged not to be a defect stays listed, with the reason.
  for (const d of Array.isArray(value.dismiss) ? value.dismiss : []) {
    const x = r.rejected[d?.index];
    check(x && text(d.reason, 600), `Dismiss needs an existing rejected index (0-${r.rejected.length - 1}) and a reason.`);
    x.dismissed = text(d.reason, 600);
  }
  if (value.dismiss) out.dismissed = value.dismiss.length;
  if (value.findings) {
    const passId = nextPass(r);
    const p = { id: passId, kind: kind ?? 'local', provider: source, ok: true, startedAt: new Date().toISOString(), durationMs: null };
    r.passes.push(p);
    Object.assign(p, ingestFindings(r, value, { source, passId, lines: lineCounter(repo), changed: new Set(changedFiles(repo, r).map((f) => f.path)) }));
    out.findings = p;
  }
  if (value.verdicts) {
    check(Array.isArray(value.verdicts), 'verdicts must be a list.');
    const passId = nextPass(r);
    const seen = addVerdicts(r, value.verdicts, source, passId, { requireCaseHash: true, path: repoPath(r, lineCounter(repo)) });
    const refused = value.verdicts.length - seen.size;
    if (refused) r.gaps.push(`${refused} imported verdict(s) in ${passId} were refused: unknown id, duplicate, malformed, or a caseHash that does not match the current claim (see report.json).`);
    r.passes.push({ id: passId, kind: 'verification', provider: source, ok: true, startedAt: new Date().toISOString(), durationMs: null, returned: value.verdicts.length, accepted: seen.size });
    out.verdicts = seen.size;
  }
  r.gaps = [...new Set(r.gaps)];
  return out;
}

const forVerifier = (f) => ({
  id: f.id, title: f.title, severity: f.severity, category: f.category, impact: f.impact, preconditions: f.preconditions,
  flow: f.flow, expected: f.expected, actual: f.actual, where: f.where, related: f.related, test: f.test,
});

/** Independent verification by one provider. Findings without a verdict stay unverified and the pass is marked incomplete. */
export async function verify({ r, repo, dir, provider, ids, all = false, settings = {}, rules }) {
  const current = (f) => f.verification.some((v) => v.binding === binding(r, f));
  const targets = r.findings.filter((f) => (ids ? ids.includes(f.id) : all || !current(f)));
  check(targets.length, ids ? 'None of those ids exist.' : 'Every finding already has a current verification (use --all to verify again).');
  const ws = workspace(repo, dir, r, rules);
  const batches = [];
  for (let i = 0; i < targets.length; i += VERIFY_BATCH) batches.push(targets.slice(i, i + VERIFY_BATCH));
  const results = await Promise.all(batches.map((batch) => runProvider({
    provider, cwd: ws.root, schema: VERDICTS_SCHEMA, ...settings[provider],
    prompt: asset('prompts/verify.md').replace('{{FINDINGS}}', '```json\n' + JSON.stringify(batch.map(forVerifier), null, 2) + '\n```'),
  })));
  const passId = nextPass(r);
  const failures = results.filter((x) => !x.ok).map((x) => x.error);
  const merged = {
    ok: failures.length === 0,
    meta: { ...results[0].meta, durationMs: Math.max(...results.map((x) => x.meta?.durationMs ?? 0)),
      costUsd: results.reduce((n, x) => n + (x.meta?.costUsd ?? 0), 0) || undefined },
    raw: pretty(results.map((x) => (x.ok ? x.value : { error: x.error }))),
  };
  const p = record(r, dir, passId, merged, { kind: 'verification', provider });
  // Each batch may only judge the findings it was shown.
  const seen = new Set();
  results.forEach((x, i) => {
    if (!x.ok || !Array.isArray(x.value?.verdicts)) return;
    for (const id of addVerdicts(r, x.value.verdicts, provider, passId, { only: new Set(batches[i].map((f) => f.id)), path: repoPath(r, lineCounter(repo)) })) seen.add(id);
  });
  const verdicts = results.flatMap((x) => (x.ok && Array.isArray(x.value?.verdicts) ? x.value.verdicts : []));
  p.returned = verdicts.length;
  p.accepted = seen.size;
  p.missing = targets.filter((f) => !seen.has(f.id)).length;
  if (failures.length || p.missing) {
    p.ok = false;
    p.error = text(failures[0] ?? `${p.missing} finding(s) received no verdict`, 600);
    r.gaps.push(`${provider} verification ${passId} incomplete: ${p.error}`);
  }
  r.gaps = [...new Set(r.gaps)];
  return p.ok;
}
