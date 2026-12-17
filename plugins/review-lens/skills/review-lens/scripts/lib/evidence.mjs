// Executable evidence: one probe runs against fresh snapshots of the baseline and the candidate (and optionally a fixed
// revision) through a technology adapter. Temporary copies are NOT a security sandbox: --trust is required.
// A crash, timeout, missing dependency or setup failure is "inconclusive", never proof of the suspected defect.
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import { snapshot } from './workspace.mjs';
import { check, isSha, revParse, trustedPath } from './util.mjs';
import { clean, failure } from './adapters/common.mjs';
import node from './adapters/node.mjs';
import python from './adapters/python.mjs';
import al from './adapters/al.mjs';

export const ADAPTERS = [node, python, al];
export const STATUSES = ['reproduced', 'failing', 'measured', 'observed', 'not-reproduced', 'inconclusive'];
const OUTCOMES = ['pass', 'fail', 'measured', 'error'];
const REASONS = ['timeout', 'crash', 'invalid-output', 'output-limit', 'setup'];

export const adapterFor = (file, id) => {
  const a = id ? ADAPTERS.find((x) => x.id === id) : ADAPTERS.find((x) => x.match(file));
  check(a, id ? `Unknown adapter ${id}. Available: ${ADAPTERS.map((x) => x.id).join(', ')}.` : `No adapter for ${basename(file)}. Use .mjs/.cjs/.js (node), .py (python) or .al (Business Central).`);
  return a;
};

/** The environment probe processes get: a throwaway home, UTC, the trusted PATH and nothing else. */
export function probeEnv(home) {
  const env = { HOME: home, USERPROFILE: home, TMPDIR: home, TMP: home, TEMP: home, TZ: 'UTC', LANG: 'C.UTF-8', PATH: trustedPath().join(delimiter) };
  for (const name of ['SystemRoot', 'SYSTEMROOT', 'WINDIR', 'PATHEXT']) if (process.env[name]) env[name] = process.env[name];
  return env;
}

/** Derives the evidence status from the observations. Controls that fail on the baseline make a run inconclusive. */
export function classify(a, b) {
  if (!a) {
    if (b.outcome === 'error') return 'inconclusive';
    return { measured: 'measured', fail: 'failing', pass: 'not-reproduced' }[b.outcome];
  }
  if (a.outcome === 'error' || b.outcome === 'error' || a.expected !== b.expected) return 'inconclusive';
  if ((a.controls ?? []).some((c) => c.outcome === 'fail')) return 'inconclusive';
  if (a.outcome === 'measured') return 'measured';
  if (b.outcome === 'pass') return 'not-reproduced';
  return a.outcome === 'pass' ? 'reproduced' : 'observed';
}

function validObservation(o) {
  check(o && OUTCOMES.includes(o.outcome) && clean(o.detail, 2000), 'Invalid observation.');
  if (o.outcome === 'error') check(REASONS.includes(o.reason), 'Invalid error reason.');
  else if (o.outcome === 'measured') check(o.expected === null && clean(o.actual), 'Invalid measurement.');
  else check(clean(o.expected) && clean(o.actual) && o.outcome === (o.expected === o.actual ? 'pass' : 'fail'), 'Observation outcome disagrees with its values.');
  for (const c of o.controls ?? []) check(clean(c.name, 160) && c.outcome === (c.expected === c.actual ? 'pass' : 'fail'), 'Invalid control.');
}

/** Consistency check of a stored receipt (not a signature: a local file can be edited). */
export function validateEvidence(e) {
  check(e && /^RL-\d{2,6}$/.test(e.id) && isSha(e.base) && isSha(e.head), 'Invalid evidence identity.');
  check(ADAPTERS.some((a) => a.id === e.adapter) && clean(e.probeName, 255) && /^[a-f0-9]{64}$/.test(e.probeSha256), 'Invalid evidence probe.');
  check(clean(e.runtime, 200) && Number.isFinite(Date.parse(e.capturedAt)), 'Invalid capture metadata.');
  if (e.baseline) validObservation(e.baseline);
  validObservation(e.candidate);
  check(e.status === classify(e.baseline, e.candidate), 'Evidence status disagrees with its observations.');
  if (e.fixedRun) {
    check(isSha(e.fixed), 'Invalid fixed revision.');
    validObservation(e.fixedRun);
  }
  return e;
}

/**
 * Captures evidence for one finding. `revisions` = { base, head, fixed? } (full ids). `baseline: false` runs only the
 * candidate (for behavior that does not exist on the baseline). Returns the receipt's evidence object.
 */
export async function capture({ repo, id, probe, base, head, fixed, baseline = true, timeoutMs = 30_000, adapterId, settings = {} }) {
  check(/^RL-\d{2,6}$/.test(id), 'Invalid finding id.');
  const stat = lstatSync(probe, { throwIfNoEntry: false });
  check(stat?.isFile() && stat.size > 0 && stat.size <= 1024 * 1024, 'The probe must be a non-empty regular file up to 1 MiB.');
  const source = readFileSync(probe);
  check(Buffer.from(source.toString('utf8')).equals(source), 'The probe must be UTF-8.');
  const adapter = adapterFor(probe, adapterId);
  const context = await adapter.prepare?.({ settings, source: source.toString('utf8') });
  const root = mkdtempSync(join(tmpdir(), 'review-lens-probe-'));
  const name = adapter.fileName?.(probe) ?? `review_probe_${randomUUID().replaceAll('-', '')}${probe.slice(probe.lastIndexOf('.'))}`;
  try {
    const observe = async (revision, label) => {
      const cwd = mkdtempSync(join(root, `${label}-`));
      const home = mkdtempSync(join(root, `home-${label}-`));
      try {
        snapshot(repo, revision, cwd);
      } catch (e) {
        return failure('setup', `Could not create the ${label} snapshot: ${e.message}`);
      }
      const placed = adapter.place ? adapter.place({ cwd, source, name, settings, context }) : (writeFileSync(join(cwd, name), source, { flag: 'wx', mode: 0o600 }), name);
      try {
        return await adapter.observe({ cwd, home, probeName: placed, timeoutMs, settings, context, label, env: probeEnv(home) });
      } catch (e) {
        return failure('setup', `The ${adapter.id} adapter failed on the ${label} revision: ${e.message}`);
      }
    };
    const evidence = {
      id, adapter: adapter.id, runtime: adapter.runtime(context), base: revParse(repo, base), head: revParse(repo, head),
      probeName: basename(probe), probeSha256: createHash('sha256').update(source).digest('hex'), capturedAt: new Date().toISOString(),
    };
    if (baseline) evidence.baseline = await observe(evidence.base, 'baseline');
    evidence.candidate = await observe(evidence.head, 'candidate');
    if (fixed) {
      evidence.fixed = revParse(repo, fixed);
      evidence.fixedRun = await observe(evidence.fixed, 'fixed');
    }
    evidence.status = classify(evidence.baseline, evidence.candidate);
    return validateEvidence(evidence);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

/** Plain-language reading of a receipt, shared by the CLI output and the report. */
export function summary(e) {
  if (!e) return 'Untested: no execution evidence.';
  const why = (o) => (o?.outcome === 'error' ? `${o.reason}: ${o.detail}` : null);
  const controlFails = (o) => (o?.controls ?? []).filter((c) => c.outcome === 'fail').map((c) => c.name);
  const parts = [{
    reproduced: 'Reproduced: the baseline met the expectation and the candidate violated it.',
    failing: 'Failing: the candidate violates the expectation (no baseline run, new behavior).',
    measured: 'Measured: behavior recorded on both revisions without an established expected outcome.',
    observed: 'Fails on both: the baseline already violated the expectation.',
    'not-reproduced': 'Not reproduced: the candidate met the expectation in this scenario.',
    inconclusive: `Inconclusive: ${why(e.baseline) ?? why(e.candidate) ?? (controlFails(e.baseline).length ? `a control failed on the baseline (${controlFails(e.baseline).join(', ')})` : 'the runs asserted different expectations')}.`,
  }[e.status]];
  if (controlFails(e.candidate).length) parts.push(`Control failed on the candidate: ${controlFails(e.candidate).join(', ')}.`);
  if (e.fixedRun) parts.push(e.fixedRun.outcome === 'pass' && !controlFails(e.fixedRun).length ? 'The fixed revision passes, controls included.' : `The fixed revision does not pass (${e.fixedRun.outcome === 'error' ? e.fixedRun.reason : e.fixedRun.outcome}).`);
  return parts.join(' ');
}

