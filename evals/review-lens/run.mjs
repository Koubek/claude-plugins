#!/usr/bin/env node
// Review Lens benchmark: builds each blind case as a fresh Git repository, runs one review strategy through the real CLI,
// and scores the findings against the hidden answer key. Provider runs send the case source to the named providers and
// use their quota; nothing runs against a provider unless --providers names it.
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { compare, scoreRun, summarize } from './score.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const CLI = resolve(here, '../../plugins/review-lens/skills/review-lens/scripts/review-lens.mjs');
const CASES = join(here, 'cases');
const HELP = `node evals/review-lens/run.mjs [options]
  --providers claude,codex   discovery providers (required unless --self-check)
  --profile quick|standard|deep   review profile (default: the plan's choice)
  --rounds N                 discovery scans per case (default: enough passes for the profile)
  --verify claude|codex|none verifier (default: the last provider)
  --challenge                also run adversarial and follow-up passes (deep does this anyway)
  --cases a,b | --split dev|holdout|all   which cases (default: all dev cases)
  --repeat N                 runs per case (default 1)
  --label TEXT               strategy name in the results
  --baseline summary.json    flag regressions against an earlier summary
  --out DIR                  results folder (default evals/review-lens/results/<time>)
  --claude-model M --claude-effort E --codex-model M --codex-effort E --timeout S
  --self-check               run the reference probes through the evidence runner instead (no providers)`;

const { values: v } = parseArgs({ options: {
  providers: { type: 'string' }, profile: { type: 'string' }, rounds: { type: 'string' }, verify: { type: 'string' }, challenge: { type: 'boolean' },
  cases: { type: 'string' }, split: { type: 'string' }, repeat: { type: 'string' }, label: { type: 'string' }, baseline: { type: 'string' },
  out: { type: 'string' }, 'self-check': { type: 'boolean' }, help: { type: 'boolean' }, timeout: { type: 'string' },
  'claude-model': { type: 'string' }, 'claude-effort': { type: 'string' }, 'codex-model': { type: 'string' }, 'codex-effort': { type: 'string' },
} });
if (v.help) { console.log(HELP); process.exit(0); }

const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const cases = readdirSync(CASES, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => json(join(CASES, d.name, 'case.json')))
  .filter((c) => (v.cases ? v.cases.split(',').includes(c.id) : (v.split ?? 'dev') === 'all' || c.split === (v.split ?? 'dev')));
if (!cases.length) throw new Error('No cases selected.');

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_DATE: '2026-01-05T09:00:00Z', GIT_COMMITTER_DATE: '2026-01-05T09:00:00Z' };
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Eval', '-c', 'user.email=eval@example.invalid', '-c', 'commit.gpgSign=false', '-c', `core.hooksPath=${devNull}`, ...args], { cwd, env: GIT_ENV, stdio: 'pipe' });

function build(c, root) {
  const repo = join(root, c.id);
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '--initial-branch=main');
  cpSync(join(CASES, c.id, 'base'), repo, { recursive: true });
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'Base');
  git(repo, 'checkout', '-qb', 'change');
  for (const e of readdirSync(repo)) if (e !== '.git') rmSync(join(repo, e), { recursive: true, force: true });
  cpSync(join(CASES, c.id, 'head'), repo, { recursive: true });
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', c.title);
  return repo;
}

function cli(repo, args) {
  const r = spawnSync(process.execPath, [CLI, ...args, '--repo', repo], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0 && r.status !== 2) throw new Error(`review-lens ${args[0]} failed: ${(r.stderr || r.stdout).trim().slice(-800)}`);
  return r.stdout;
}

async function selfCheck() {
  const { capture } = await import(resolve(here, '../../plugins/review-lens/skills/review-lens/scripts/lib/evidence.mjs'));
  const root = mkdtempSync(join(tmpdir(), 'rl-eval-'));
  const rows = [];
  try {
    for (const c of cases) {
      const repo = build(c, root);
      const key = json(join(CASES, c.id, 'expected.json'));
      const probes = c.kind === 'healthy' ? key.controls ?? [] : key.defects ?? [];
      const rev = (ref) => execFileSync('git', ['rev-parse', ref], { cwd: repo, encoding: 'utf8' }).trim();
      for (const [i, d] of probes.entries()) {
        if (!d.probe) continue;
        const want = d.probeExpectation ?? d.expectation;
        const e = await capture({ repo, id: `RL-${String(i + 1).padStart(2, '0')}`, probe: join(CASES, c.id, d.probe), base: rev('main'), head: rev('change'), timeoutMs: 20_000 });
        // A healthy control "pass" must not reproduce; measured stays measured; an environment failure must stay inconclusive.
        const ok = want === 'pass' ? e.status === 'not-reproduced' : e.status === want;
        rows.push({ case: c.id, probe: d.id ?? d.probe, expected: want, status: e.status, ok, reason: e.candidate?.reason ?? null });
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  for (const r of rows) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.case} ${r.probe}: expected ${r.expected}, got ${r.status}${r.reason ? ` (${r.reason})` : ''}`);
  if (rows.some((r) => !r.ok)) process.exitCode = 1;
}

async function benchmark() {
  if (!v.providers) throw new Error(`--providers is required.\n${HELP}`);
  const providers = v.providers.split(',');
  const verifier = v.verify ?? providers.at(-1);
  const pass = ['claude-model', 'claude-effort', 'codex-model', 'codex-effort', 'timeout'].flatMap((k) => (v[k] ? [`--${k}`, v[k]] : []));
  const label = v.label ?? `${providers.join('+')}/${v.profile ?? 'auto'}/verify-${verifier}`;
  const out = resolve(v.out ?? join(here, 'results', new Date().toISOString().replace(/[:.]/g, '-')));
  if (existsSync(out)) throw new Error(`${out} exists; choose a new --out.`);
  mkdirSync(out, { recursive: true });
  const root = mkdtempSync(join(tmpdir(), 'rl-eval-'));
  const runs = [];
  try {
    for (const c of cases) {
      for (let rep = 1; rep <= Number(v.repeat ?? 1); rep++) {
        const started = Date.now();
        const dir = join(out, `${c.id}-r${rep}`);
        const run = { case: c.id, split: c.split, kind: c.kind, rep, label };
        try {
          const repo = build(c, join(root, `r${rep}`));
          const intent = join(root, `${c.id}-${rep}.intent.md`);
          writeFileSync(intent, c.intent);
          cli(repo, ['init', '--out', dir, '--base', 'main', '--head', 'change', '--intent-file', intent, '--title', c.title]);
          cli(repo, ['plan', '--dir', dir, ...(v.profile ? ['--profile', v.profile] : [])]);
          const plan = json(join(dir, 'review.json')).plan;
          for (const area of plan.requires.areas ?? []) cli(repo, ['scan', '--dir', dir, '--providers', v.providers, '--share', '--area', area, ...pass]);
          const rounds = Number(v.rounds ?? Math.ceil(plan.requires.discovery / providers.length));
          for (let i = 0; i < rounds; i++) cli(repo, ['scan', '--dir', dir, '--providers', v.providers, '--share', ...pass]);
          if (v.challenge || plan.requires.adversarial) cli(repo, ['scan', '--dir', dir, '--providers', v.providers, '--share', '--pass', 'adversarial', ...pass]);
          if (v.challenge || plan.requires.followUp) cli(repo, ['scan', '--dir', dir, '--providers', v.providers, '--share', '--pass', 'follow-up', ...pass]);
          if (verifier !== 'none' && json(join(dir, 'review.json')).findings.length) cli(repo, ['verify', '--dir', dir, '--provider', verifier, '--share', ...pass]);
          cli(repo, ['render', '--dir', dir]);
          const report = json(join(dir, 'report.json'));
          run.outcome = report.outcome.status;
          run.profile = report.plan?.profile;
          run.passes = report.passes.map((p) => ({ kind: p.kind, provider: p.provider, ok: p.ok, model: p.model ?? null, error: p.error ?? null }));
          run.costUsd = Object.values(report.stats.providers).reduce((n, p) => n + (p.costUsd ?? 0), 0);
          run.score = scoreRun(c, json(join(CASES, c.id, 'expected.json')), report.findings);
        } catch (e) {
          run.error = e.message;
        }
        run.durationMs = Date.now() - started;
        runs.push(run);
        const s = run.score;
        console.log(`${c.id} r${rep}: ${run.error ? `ERROR ${run.error}` : `${run.outcome}, ${s.findings} finding(s), ${s.defects.filter((d) => d.found === 'strict').length}/${s.defects.length} defects, ${s.falsePositives.length} false positive(s), ${s.unlisted.length} unlisted`}`);
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  const summary = { label, providers, verifier, profile: v.profile ?? 'auto', cases: cases.map((c) => c.id), ...summarize(runs) };
  writeFileSync(join(out, 'runs.json'), `${JSON.stringify(runs, null, 2)}\n`);
  writeFileSync(join(out, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  console.log(JSON.stringify(summary, null, 2));
  if (v.baseline) {
    const regressions = compare(summary, json(v.baseline));
    console.log(regressions.length ? `Regressions:\n- ${regressions.join('\n- ')}` : 'No regressions against the baseline.');
    if (regressions.length) process.exitCode = 1;
  }
  console.log(`Results: ${out}`);
}

await (v['self-check'] ? selfCheck() : benchmark());
