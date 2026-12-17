#!/usr/bin/env node
// Review Lens CLI: deterministic orchestration, validation, evidence and reporting. The invoking agent (Claude Code or
// Codex) brings judgment: context, consolidation, probes and the questions only people can answer.
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pin } from './lib/target.mjs';
import { binding, merge, newReview, PERSPECTIVES, possibleDuplicates, PROFILES, serialize, validateReview } from './lib/review.mjs';
import { plan } from './lib/plan.mjs';
import { loadConfig } from './lib/config.mjs';
import { importWork, scan, verify } from './lib/passes.mjs';
import { available, PROVIDERS } from './lib/providers.mjs';
import { capture, summary } from './lib/evidence.mjs';
import { buildReport } from './lib/report.mjs';
import { html } from './lib/html.mjs';
import { aggregate, normalizeFeedback, sanitize, summarize } from './lib/feedback.mjs';
import { workspace } from './lib/workspace.mjs';
import { fixture } from './lib/demo.mjs';
import { check, digest, git, pretty, read, readJson, revParse, UserError, VERSION, write } from './lib/util.mjs';

const HELP = `Review Lens ${VERSION} · review-lens <command> [options]   (Node.js 22+, Git)

Pin and plan
  init      --out NEW_DIR  --base REF [--head REF] | --commit REV | --staged [--base REF] | --worktree [--base REF]
            --intent TEXT | --intent-file FILE  [--title TEXT] [--previous OLD_REVIEW_DIR]
  plan      --dir DIR [--profile auto|quick|standard|deep] [--tier low|medium|high] [--perspectives a,b]
  workspace --dir DIR                       print the pinned read-only workspace (before/, after/, CHANGES.patch)

Review (independent reviewers read only the pinned workspace)
  scan      --dir DIR --providers claude,codex --share [--pass discovery|adversarial|follow-up]
            [--perspectives a,b] [--area NAME] [--claude-model M] [--claude-effort E] [--codex-model M] [--codex-effort E] [--timeout S]
  import    --dir DIR --source agent|human|claude|codex [--kind local|discovery|adversarial|follow-up] FILE.json
  merge     --dir DIR --into RL-01 RL-03 [RL-05 ...]
  verify    --dir DIR --provider claude|codex --share [--ids RL-01,RL-02] [--all] [model/effort/timeout options]

Evidence (runs code from the reviewed revisions: --trust only for reviewed code in a disposable environment)
  proof     --dir DIR --id RL-01 --probe FILE --trust [--fixed REV] [--no-baseline] [--timeout S] [--adapter node|python|al]
            [--bc-instance N --bc-app DIR --bc-test DIR --bc-runner R]
  proof     --dir DIR --carried RL-01 --trust   re-run a previous review's probe against this revision

Report and learn
  render    --dir DIR                       report.html + report.json (exit 2 when the review is incomplete)
  learn     FEEDBACK.json [...] [--out NEW_FILE] [--json]
  sanitize  FEEDBACK.json --out NEW_FILE    strip titles, notes, locations and ids for sharing
  demo      --out NEW_DIR                   sample review with real probes on a tiny local repository

--repo PATH runs against another repository. --share lets the named provider CLIs read the filtered snapshot.
Exit codes: 0 done, 1 error, 2 done but incomplete (a failed pass, an inconclusive probe or an incomplete review).`;

const OPTIONS = {
  repo: 'string', out: 'string', dir: 'string', base: 'string', head: 'string', commit: 'string', staged: 'boolean', worktree: 'boolean',
  intent: 'string', 'intent-file': 'string', title: 'string', previous: 'string', profile: 'string', tier: 'string', perspectives: 'string',
  providers: 'string', provider: 'string', share: 'boolean', pass: 'string', area: 'string', timeout: 'string', source: 'string', kind: 'string',
  into: 'string', ids: 'string', all: 'boolean', id: 'string', probe: 'string', trust: 'boolean', fixed: 'string', 'no-baseline': 'boolean',
  adapter: 'string', carried: 'string', json: 'boolean', help: 'boolean',
  'claude-model': 'string', 'claude-effort': 'string', 'codex-model': 'string', 'codex-effort': 'string',
  'bc-instance': 'string', 'bc-app': 'string', 'bc-test': 'string', 'bc-runner': 'string',
};
const COMMANDS = ['init', 'plan', 'workspace', 'scan', 'import', 'merge', 'verify', 'proof', 'render', 'learn', 'sanitize', 'demo'];

function args() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || ['help', '--help', '-h'].includes(cmd)) {
    console.log(HELP);
    process.exit(0);
  }
  if (cmd === '--version') {
    console.log(VERSION);
    process.exit(0);
  }
  check(COMMANDS.includes(cmd), `Unknown command ${cmd}. Run review-lens --help.`);
  const options = Object.fromEntries(Object.entries(OPTIONS).map(([k, type]) => [k, { type }]));
  const { values, positionals } = parseArgs({ args: rest, options, allowPositionals: true, strict: true });
  check(['learn', 'sanitize', 'import', 'merge'].includes(cmd) || !positionals.length, `Unexpected argument ${positionals[0]}.`);
  return { cmd, v: values, positionals };
}

const repoOf = (v) => resolve(git(resolve(v.repo ?? '.'), ['rev-parse', '--show-toplevel']).trim());
const timeoutMs = (v, max = 3600) => {
  if (!v.timeout) return undefined;
  check(/^\d+$/.test(v.timeout) && +v.timeout >= 1 && +v.timeout <= max, `--timeout must be 1–${max} seconds.`);
  return Number(v.timeout) * 1000;
};
const list = (s) => (s ? s.split(',').map((x) => x.trim()).filter(Boolean) : null);

function newDirectory(dir) {
  check(!existsSync(dir), `Choose a new output directory; ${dir} exists and review data is never overwritten.`);
  mkdirSync(dirname(dir), { recursive: true });
  mkdirSync(dir, { mode: 0o700 });
  writeFileSync(join(dir, '.gitignore'), '*\n', { mode: 0o600 });
}

/** Settings per provider: repository configuration, then command-line flags. */
function providerSettings(config, v) {
  return Object.fromEntries(PROVIDERS.map((p) => {
    const c = config.providers?.[p] ?? {};
    return [p, {
      model: v[`${p}-model`] ?? c.model ?? undefined,
      effort: v[`${p}-effort`] ?? c.effort ?? undefined,
      timeoutMs: timeoutMs(v) ?? (c.timeoutSeconds ? c.timeoutSeconds * 1000 : undefined),
      maxBudgetUsd: c.maxBudgetUsd,
      extraEnv: c.env ?? [],
    }];
  }));
}

function carriedFrom(previousDir) {
  const prev = validateReview(readJson(join(previousDir, 'review.json')));
  return prev.findings.map((f) => {
    let probe = null;
    let probeName = null;
    let previousStatus = 'untested';
    let baseline = true;
    let adapter = null;
    const file = join(previousDir, `${f.id}.evidence.json`);
    if (existsSync(file)) {
      const rec = readJson(file);
      if (typeof rec.probe === 'string' && rec.binding === binding(prev, f) && digest(rec.probe) === rec.evidence?.probeSha256) {
        ({ probe } = rec);
        probeName = rec.evidence.probeName;
        previousStatus = rec.evidence.status;
        baseline = Boolean(rec.evidence.baseline); // a probe of new behavior ran without a baseline and must again
        adapter = rec.evidence.adapter;
      }
    }
    return { id: f.id, title: f.title, severity: f.severity, category: f.category, where: f.where, fromReview: prev.reviewId, previousStatus, probeName, probe, baseline, adapter };
  });
}

async function main() {
  const { cmd, v, positionals } = args();
  if (cmd === 'learn') {
    check(positionals.length, 'Name at least one feedback export.');
    const records = positionals.map((p) => readJson(p));
    const result = v.json ? pretty(aggregate(records)) : summarize(records);
    if (v.out) {
      check(!existsSync(v.out), 'Choose a new output file.');
      write(v.out, result);
      console.log(v.out);
    } else process.stdout.write(result);
    return;
  }
  if (cmd === 'sanitize') {
    check(positionals.length === 1, 'Name one feedback export to sanitize.');
    check(v.out && !existsSync(v.out), 'Choose a new --out file.');
    write(v.out, pretty(sanitize(normalizeFeedback(readJson(positionals[0])))));
    console.log(v.out);
    return;
  }
  if (cmd === 'demo') {
    check(v.out, 'Choose a new --out directory.');
    const dir = resolve(v.out);
    newDirectory(dir);
    for (const k of Object.keys(process.env)) if (k.startsWith('GIT_')) delete process.env[k];
    const { r, repo, probes } = fixture(dir);
    write(join(dir, 'review.json'), serialize(r));
    for (const p of probes) await proof(validateReview(readJson(join(dir, 'review.json'))), repo, dir, { id: p.id, probe: p.probe, trust: true, fixed: p.fixed }, () => {});
    return render(validateReview(readJson(join(dir, 'review.json'))), repo, dir, () => {});
  }
  if (cmd === 'init') return init(v);

  check(v.dir, 'Specify --dir.');
  const dir = resolve(v.dir);
  check(lstatSync(dir, { throwIfNoEntry: false })?.isDirectory(), `Not a review directory: ${dir}`);
  const file = join(dir, 'review.json');
  const lock = join(dir, '.review-lens.lock');
  try {
    writeFileSync(lock, String(process.pid), { mode: 0o600, flag: 'wx' });
  } catch (e) {
    if (e.code === 'EEXIST') throw new UserError(`The review directory is busy (${lock}). Remove the lock only after confirming that process ${readFileSync(lock, 'utf8').trim()} has stopped.`);
    throw e;
  }
  try {
    const source = read(file);
    const r = validateReview(JSON.parse(source));
    const repo = repoOf(v);
    const known = (sha) => { try { return revParse(repo, sha) === sha; } catch { return false; } };
    check(known(r.target.base) && known(r.target.head), `This review's revisions are not in ${repo}: run the command inside the reviewed repository or pass --repo (or the snapshot objects were pruned).`);
    let expected = digest(source);
    const save = (next) => {
      const data = serialize(next);
      check(digest(read(file)) === expected, 'review.json changed while this command ran. Nothing was overwritten; retry.');
      write(file, data);
      expected = digest(data);
    };
    const assertCurrent = () => check(digest(read(file)) === expected, 'review.json changed while this command ran. Nothing was overwritten; retry.');
    await update(cmd, v, positionals, r, repo, dir, save, assertCurrent);
  } finally {
    rmSync(lock, { force: true });
  }
}

function init(v) {
  check(v.out, 'Choose a new --out directory (outside the repository is best).');
  const kinds = [v.staged && 'staged', v.worktree && 'worktree', v.commit && 'commit', !v.staged && !v.worktree && !v.commit && 'range'].filter(Boolean);
  check(kinds.length === 1, 'Choose one target: --base REF [--head REF], --commit REV, --staged or --worktree.');
  check(!(v.intent && v['intent-file']) && (v.intent || v['intent-file']), 'Supply the behavioral contract with --intent or --intent-file.');
  const repo = repoOf(v);
  const target = pin(repo, { kind: kinds[0], base: v.base, head: v.head, commit: v.commit });
  const intent = v.intent ?? read(v['intent-file'], 256 * 1024);
  const r = newReview({ target, title: v.title || `Review of ${target.headRef ?? target.head.slice(0, 12)}`, intent });
  if (v.previous) r.carried = carriedFrom(resolve(v.previous));
  const dir = resolve(v.out);
  newDirectory(dir);
  write(join(dir, 'review.json'), serialize(r));
  console.log(`${join(dir, 'review.json')}\nPinned ${target.kind}: ${target.base.slice(0, 12)} → ${target.head.slice(0, 12)} (tree ${target.tree.slice(0, 12)})${r.carried.length ? `\nCarried ${r.carried.length} finding(s) from the previous review; re-run their probes with proof --carried.` : ''}`);
}

async function update(cmd, v, positionals, r, repo, dir, save, assertCurrent) {
  const config = loadConfig(repo, r.target.base);
  const rules = config.rules;
  if (cmd === 'plan') {
    check(!v.profile || v.profile === 'auto' || PROFILES.includes(v.profile), 'Use --profile auto, quick, standard or deep.');
    check(!v.tier || ['low', 'medium', 'high'].includes(v.tier), 'Use --tier low, medium or high.');
    const ids = list(v.perspectives);
    if (ids) check(ids.every((id) => PERSPECTIVES.some((p) => p.id === id)), `Unknown perspective. Use: ${PERSPECTIVES.map((p) => p.id).join(', ')}.`);
    r.plan = plan(repo, r, { profile: v.profile ?? 'auto', tier: v.tier, perspectives: ids, config });
    save(r);
    const p = r.plan;
    const installed = available();
    console.log([
      `Profile: ${p.profile}. ${p.reasons.join(' ')}`,
      `Change: ${p.stats.files} file(s), ${p.stats.lines} line(s).`,
      `Perspectives: ${p.perspectives.join(', ')}.`,
      p.areas.length ? `Areas: ${p.areas.map((a) => `${a.name} (${a.files.length})`).join(', ')}.` : null,
      `Required: ${p.requires.discovery} independent discovery pass(es)${p.requires.adversarial ? ', an adversarial pass' : ''}${p.requires.followUp ? ', a follow-up pass' : ''}; verification of ${p.requires.verify === 'all' ? 'every finding' : 'critical and high findings'}.`,
      `Provider CLIs installed: ${installed.join(', ') || 'none'} (installed is not signed in).`,
    ].filter(Boolean).join('\n'));
    return;
  }
  if (cmd === 'workspace') {
    const ws = workspace(repo, dir, r, rules);
    console.log(ws.root);
    return;
  }
  if (cmd === 'scan' || cmd === 'verify') {
    check(v.share === true, 'Reviewed source leaves this machine for the provider. Pass --share only for providers authorized to read this project.');
    const settings = providerSettings(config, v);
    let ok;
    if (cmd === 'scan') {
      const providers = v.providers === 'both' ? [...PROVIDERS] : list(v.providers) ?? [];
      check(providers.length && providers.every((p) => PROVIDERS.includes(p)) && new Set(providers).size === providers.length, 'Use --providers claude, codex or claude,codex.');
      const ids = list(v.perspectives);
      if (ids) check(ids.every((id) => PERSPECTIVES.some((p) => p.id === id)), 'Unknown perspective.');
      ok = await scan({ r, repo, dir, providers, kind: v.pass ?? 'discovery', perspectives: ids, area: v.area, settings, rules });
    } else {
      check(PROVIDERS.includes(v.provider), 'Use --provider claude or codex (one verifier per call).');
      ok = await verify({ r, repo, dir, provider: v.provider, ids: list(v.ids), all: v.all, settings, rules });
    }
    save(r);
    for (const p of r.passes.slice(cmd === 'scan' ? -(list(v.providers)?.length ?? 2) : -1)) {
      console.log(`${p.id} ${p.provider} ${p.kind}: ${p.ok ? 'ok' : 'FAILED'}${p.model ? ` (${p.model})` : ''}${p.returned !== undefined ? `, ${p.returned} returned, ${p.accepted ?? 0} new, ${p.merged ?? 0} merged, ${p.rejected ?? 0} rejected` : ''}${p.missing ? `, ${p.missing} without verdict` : ''}${p.error ? ` — ${p.error}` : ''}`);
    }
    const dups = possibleDuplicates(r);
    if (dups.length) console.log(`Possible duplicates (decide, then merge): ${dups.map((d) => d.join(' ~ ')).join(', ')}`);
    if (!ok) process.exitCode = 2;
    return render(r, repo, dir, assertCurrent);
  }
  if (cmd === 'import') {
    check(['agent', 'human', 'claude', 'codex'].includes(v.source), 'Use --source agent, human, claude or codex.');
    check(!v.kind || ['local', 'discovery', 'adversarial', 'follow-up'].includes(v.kind), 'Use --kind local, discovery, adversarial or follow-up.');
    check(positionals.length === 1, 'Name one JSON file to import.');
    const out = importWork(r, repo, readJson(positionals[0]), { source: v.source, kind: v.kind });
    save(r);
    if (out.findings) console.log(`${out.findings.id}: ${out.findings.returned} returned, ${out.findings.accepted} new, ${out.findings.merged} merged, ${out.findings.rejected} rejected (see review.json "rejected").`);
    if (out.verdicts !== undefined) console.log(`${out.verdicts} verdict(s) recorded.`);
    return render(r, repo, dir, assertCurrent);
  }
  if (cmd === 'merge') {
    check(v.into, 'Name the finding to keep with --into.');
    merge(r, v.into, positionals);
    save(r);
    console.log(`Merged ${positionals.join(', ')} into ${v.into}.`);
    return render(r, repo, dir, assertCurrent);
  }
  if (cmd === 'proof') {
    const bc = { ...config.evidence?.bc, ...Object.fromEntries(['instance', 'app', 'test', 'runner'].filter((k) => v[`bc-${k}`]).map((k) => [k, v[`bc-${k}`]])) };
    const t = timeoutMs(v) ?? (config.evidence?.timeoutSeconds ? config.evidence.timeoutSeconds * 1000 : undefined);
    await proof(r, repo, dir, { id: v.id, carried: v.carried, probe: v.probe, trust: v.trust, fixed: v.fixed, baseline: !v['no-baseline'], timeoutMs: t, adapterId: v.adapter, settings: { bc } }, assertCurrent);
    return render(r, repo, dir, assertCurrent);
  }
  if (cmd === 'render') return render(r, repo, dir, assertCurrent);
}

async function proof(r, repo, dir, o, assertCurrent) {
  check(o.trust === true, 'Probes execute code from both revisions with your permissions. Pass --trust only for reviewed code and probes in a disposable environment.');
  if (o.carried) {
    const c = r.carried.find((x) => x.id === o.carried);
    check(c?.probe, `No carried probe for ${o.carried}.`);
    const temp = join(dir, `carried-${c.id}-${c.probeName}`);
    write(temp, c.probe);
    try {
      const evidence = await capture({ repo, id: c.id, probe: temp, base: r.target.base, head: r.target.head, baseline: c.baseline && o.baseline !== false, timeoutMs: o.timeoutMs, adapterId: o.adapterId ?? c.adapter ?? undefined, settings: o.settings });
      assertCurrent();
      write(join(dir, `carried-${c.id}.evidence.json`), pretty({ fromReview: c.fromReview, evidence, probe: c.probe }));
      console.log(`${c.id} (carried) · ${summary(evidence)}`);
      if (evidence.status === 'inconclusive') process.exitCode = 2;
    } finally {
      rmSync(temp, { force: true });
    }
    return;
  }
  const f = r.findings.find((x) => x.id === o.id);
  check(f && o.probe, 'Supply an existing --id and a --probe file.');
  const probe = resolve(o.probe);
  const source = read(probe, 1024 * 1024);
  const evidence = await capture({ repo, id: f.id, probe, base: r.target.base, head: r.target.head, fixed: o.fixed, baseline: o.baseline !== false, timeoutMs: o.timeoutMs, adapterId: o.adapterId, settings: o.settings ?? {} });
  check(digest(source) === evidence.probeSha256, 'The probe changed while it ran. Run it again.');
  assertCurrent();
  write(join(dir, `${f.id}.evidence.json`), pretty({ binding: binding(r, f), evidence, probe: source }));
  console.log(`${f.id} · ${evidence.status} · ${summary(evidence)}`);
  if (evidence.status === 'inconclusive') process.exitCode = 2;
}

function render(r, repo, dir, assertCurrent) {
  const model = buildReport(repo, dir, r);
  model.carried = r.carried.map((c) => {
    const file = join(dir, `carried-${c.id}.evidence.json`);
    let recheck = null;
    if (existsSync(file)) {
      try {
        const rec = readJson(file);
        if (rec.evidence?.base === r.target.base && rec.evidence?.head === r.target.head && digest(rec.probe ?? '') === rec.evidence.probeSha256) recheck = { status: rec.evidence.status, summary: summary(rec.evidence), candidate: rec.evidence.candidate };
      } catch { /* shown as not rechecked */ }
    }
    return { ...c, probe: undefined, recheck };
  });
  const data = pretty(model);
  const page = html(model);
  assertCurrent();
  write(join(dir, 'report.json'), data);
  write(join(dir, 'report.html'), page);
  const o = model.outcome;
  console.log(`${join(dir, 'report.html')}\n${o.headline}${o.reasons.map((x) => `\n  - ${x}`).join('')}${o.warnings.map((x) => `\n  ! ${x}`).join('')}`);
  if (o.status !== 'complete') process.exitCode = 2;
}

main().catch((e) => {
  console.error(`review-lens: ${e instanceof UserError ? e.message : e.stack || e.message}`);
  process.exitCode = 1;
});
