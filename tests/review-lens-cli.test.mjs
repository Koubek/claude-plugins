// The review-lens CLI end to end, with stand-in `claude` and `codex` executables that record how they were started:
// node --test "tests/*.test.mjs". The real providers are never called here.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { after, test } from 'node:test';

const CLI = join(import.meta.dirname, '..', 'plugins', 'review-lens', 'bin', 'review-lens');
const ENTRY = join(import.meta.dirname, '..', 'plugins', 'review-lens', 'skills', 'review-lens', 'scripts', 'review-lens.mjs');
const root = mkdtempSync(join(tmpdir(), 'review-lens-cli-'));
after(() => rmSync(root, { recursive: true, force: true }));
const bin = join(root, 'bin');
mkdirSync(bin);

// A provider stand-in: answers discovery with behavior.json's findings and verification with a verdict per id it sees.
const MOCK = `#!${process.execPath}
const fs = require('fs'), path = require('path');
const name = path.basename(process.argv[1]);
const b = JSON.parse(fs.readFileSync(path.join(__dirname, 'behavior.json'), 'utf8'))[name] || {};
let input = '';
process.stdin.on('data', (c) => (input += c)).on('end', () => {
  const args = process.argv.slice(2);
  fs.appendFileSync(path.join(__dirname, 'calls.jsonl'), JSON.stringify({ name, args, cwd: process.cwd(), env: process.env }) + '\\n');
  if (b.fail) { process.stderr.write('Not logged in. token=sk-secret-123'); process.exit(1); }
  const schema = name === 'claude' ? args[args.indexOf('--json-schema') + 1] : fs.readFileSync(args[args.indexOf('--output-schema') + 1], 'utf8');
  const ids = [...new Set([...(input.match(/RL-\\d+/g) || []), ...(b.extraIds || [])])];
  const value = schema.includes('"verdicts"')
    ? { verdicts: ids.map((id) => ({ id, verdict: b.verdict || 'confirmed', confidence: 'high', reason: 'Traced src/app.mjs:1 against the base revision.', evidence: [], suggestedSeverity: null })) }
    : { findings: b.findings || [], gaps: [] };
  if (name === 'claude') process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, structured_output: value, total_cost_usd: 0.02, modelUsage: { 'mock-claude-1': {} } }));
  else { fs.writeFileSync(args[args.indexOf('-o') + 1], JSON.stringify(value)); process.stderr.write('model: mock-codex-1\\n'); }
});
`;
for (const name of ['claude', 'codex']) {
  writeFileSync(join(bin, name), MOCK);
  chmodSync(join(bin, name), 0o755);
}
const behave = (b) => { writeFileSync(join(bin, 'behavior.json'), JSON.stringify(b)); rmSync(join(bin, 'calls.jsonl'), { force: true }); };
const calls = () => readFileSync(join(bin, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

// Only node, git and the stand-ins are on PATH, so a real provider CLI installed on this machine is never reached.
const tools = join(root, 'tools');
mkdirSync(tools);
symlinkSync(process.execPath, join(tools, 'node'));
symlinkSync(execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim(), join(tools, 'git'));
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))),
  PATH: [bin, tools].join(delimiter),
  GIT_CONFIG_GLOBAL: join(root, 'no-global-config'), GIT_CONFIG_NOSYSTEM: '1',
  GITHUB_TOKEN: 'ghp_must_not_leak', HTTPS_PROXY: 'http://proxy.invalid:3128',
};
const rl = (cwd, ...args) => {
  const r = spawnSync(CLI, args, { cwd, env, encoding: 'utf8' });
  return { code: r.status, out: r.stdout + r.stderr };
};
const json = (f) => JSON.parse(readFileSync(f, 'utf8'));
let n = 0;
function project() {
  const dir = join(root, `repo-${++n}`);
  mkdirSync(join(dir, 'src'), { recursive: true });
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgSign=false', ...a], { cwd: dir, env, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'src', 'app.mjs'), 'export const total = (p, q) => p * q\n');
  git('add', '-A');
  git('commit', '-qm', 'base');
  git('checkout', '-qb', 'feature');
  writeFileSync(join(dir, 'src', 'app.mjs'), 'export const total = (p, q) => p\n');
  git('commit', '-qam', 'simplify');
  return { dir, git };
}
const claim = (title, over = {}) => ({
  title, severity: 'high', category: 'business-logic', confidence: 'high', impact: 'Multi-unit orders are under-charged.',
  preconditions: ['Quantity above one.'], flow: ['Order 3 units at 12.', 'total returns 12.'], expected: '36', actual: '12',
  where: { path: 'after/src/app.mjs', line: 1, side: 'head' }, related: [{ path: 'before/src/app.mjs', line: 1, side: 'base', role: 'baseline', note: 'Multiplied before.' }],
  sequence: null, decision: null, test: 'total(12, 3)', fix: 'Multiply by q.', uncertainty: null, ...over,
});
const start = (dir, out) => {
  assert.equal(rl(dir, 'init', '--out', out, '--base', 'main', '--intent', 'Simplify without changing totals.').code, 0);
  assert.equal(rl(dir, 'plan', '--dir', out, '--profile', 'standard').code, 0);
};

test('two independent providers, consolidation with attribution, verification and a complete report', () => {
  const { dir } = project();
  const out = join(root, 'r-both');
  behave({ claude: { findings: [claim('Totals ignore the quantity')] }, codex: { findings: [claim('Totals ignore the quantity.'), claim('Negative quantities are accepted', { severity: 'low', category: 'correctness', where: { path: 'after/src/app.mjs', line: 1, side: 'head' } })] } });
  start(dir, out);
  assert.match(rl(dir, 'scan', '--dir', out, '--providers', 'claude,codex').out, /--share/, 'source leaves the machine only with --share');
  const scan = rl(dir, 'scan', '--dir', out, '--providers', 'claude,codex', '--share');
  assert.equal(scan.code, 2, 'findings are not verified yet');
  const verify = rl(dir, 'verify', '--dir', out, '--provider', 'codex', '--share');
  assert.equal(verify.code, 0, verify.out);
  const report = json(join(out, 'report.json'));
  assert.equal(report.outcome.status, 'complete', report.outcome.reasons.join('; '));
  assert.equal(report.findings.length, 2);
  assert.deepEqual(report.findings[0].sources.sort(), ['claude', 'codex']);
  assert.equal(report.findings[1].singleSource, true);
  assert.ok(report.findings.every((f) => f.disposition === 'confirmed'));
  assert.equal(report.passes.find((p) => p.provider === 'claude').model, 'mock-claude-1');
  assert.ok(existsSync(join(out, 'report.html')));

  const c = calls();
  const claude = c.find((x) => x.name === 'claude');
  const codex = c.find((x) => x.name === 'codex');
  for (const flag of ['--restricted', '--safe-mode', '--no-session-persistence', '--strict-mcp-config']) assert.ok(claude.args.includes(flag), flag);
  assert.equal(claude.args[claude.args.indexOf('--tools') + 1], 'Read,Glob,Grep');
  for (const flag of ['--ephemeral', '--ignore-user-config', '--ignore-rules', '--strict-config']) assert.ok(codex.args.includes(flag), flag);
  assert.ok(codex.args.some((a) => a.includes('network={enabled=false}')));
  for (const x of c) {
    assert.match(x.cwd, /workspace$/, 'reviewers run in the pinned snapshot, not the live repository');
    assert.equal(x.env.GITHUB_TOKEN, undefined, 'unrelated credentials are not passed on');
    assert.equal(x.env.HTTPS_PROXY, 'http://proxy.invalid:3128', 'proxy settings are passed on');
  }
  const verifier = c.filter((x) => x.name === 'codex').at(-1);
  assert.ok(!JSON.stringify(verifier.args).includes('claude'), 'the verifier is not told who found what');
});

test('a verifier can only judge what it was shown, and imported verdicts must name the current claim', () => {
  const { dir } = project();
  const out = join(root, 'r-scope');
  behave({ claude: { findings: [claim('Totals ignore the quantity'), claim('Negative quantities are accepted', { severity: 'low', category: 'correctness' })], extraIds: ['RL-02'] } });
  start(dir, out);
  rl(dir, 'scan', '--dir', out, '--providers', 'claude', '--share');
  rl(dir, 'verify', '--dir', out, '--provider', 'claude', '--share', '--ids', 'RL-01');
  let report = json(join(out, 'report.json'));
  assert.deepEqual(report.findings.map((f) => f.disposition), ['confirmed', 'unverified']);
  const verdict = (caseHash) => ({ verdicts: [{ id: 'RL-02', caseHash, verdict: 'disputed', confidence: 'medium', reason: 'Negative input is rejected upstream.', evidence: [], suggestedSeverity: null }] });
  writeFileSync(join(root, 'v1.json'), JSON.stringify(verdict('0'.repeat(64))));
  rl(dir, 'import', '--dir', out, '--source', 'agent', join(root, 'v1.json'));
  assert.equal(json(join(out, 'report.json')).findings[1].disposition, 'unverified', 'a verdict about another wording is refused');
  writeFileSync(join(root, 'v2.json'), JSON.stringify(verdict(report.findings[1].caseHash)));
  rl(dir, 'import', '--dir', out, '--source', 'agent', join(root, 'v2.json'));
  report = json(join(out, 'report.json'));
  assert.equal(report.findings[1].disposition, 'disputed');
  assert.equal(report.findings.length, 2, 'a disputed finding stays visible');
});

test('an unavailable provider leaves a failed pass and an incomplete review, never a clean one', () => {
  const { dir } = project();
  const out = join(root, 'r-unavailable');
  behave({ claude: { findings: [] }, codex: { fail: true } });
  start(dir, out);
  const scan = rl(dir, 'scan', '--dir', out, '--providers', 'claude,codex', '--share');
  assert.equal(scan.code, 2);
  assert.match(scan.out, /codex discovery: FAILED/);
  assert.ok(!scan.out.includes('sk-secret-123'), 'diagnostics are redacted');
  const report = json(join(out, 'report.json'));
  assert.equal(report.findings.length, 0);
  assert.equal(report.outcome.status, 'incomplete');
  assert.match(report.outcome.headline, /incomplete/i);

  unlinkSync(join(bin, 'codex'));
  try {
    const missing = rl(dir, 'scan', '--dir', out, '--providers', 'codex', '--share');
    assert.equal(missing.code, 2);
    assert.match(missing.out, /codex discovery: FAILED .*(not installed|not found|PATH)/i);
  } finally {
    writeFileSync(join(bin, 'codex'), MOCK);
    chmodSync(join(bin, 'codex'), 0o755);
  }
  behave({ claude: { fail: true }, codex: { fail: true } });
  const failed = join(root, 'r-failed');
  start(dir, failed);
  rl(dir, 'scan', '--dir', failed, '--providers', 'claude,codex', '--share');
  assert.equal(json(join(failed, 'report.json')).outcome.status, 'failed');
});

test('probes need --trust; a revision that moves after evidence collection makes the review stale', () => {
  const { dir, git } = project();
  const out = join(root, 'r-evidence');
  behave({ claude: { findings: [claim('Totals ignore the quantity')] } });
  start(dir, out);
  rl(dir, 'scan', '--dir', out, '--providers', 'claude', '--share');
  const probe = join(root, 'p.mjs');
  writeFileSync(probe, "import { total } from './src/app.mjs'\nconsole.log(JSON.stringify({ expected: '36', actual: String(total(12, 3)), detail: 'd' }))\n");
  assert.match(rl(dir, 'proof', '--dir', out, '--id', 'RL-01', '--probe', probe).out, /--trust/);
  assert.match(rl(dir, 'proof', '--dir', out, '--id', 'RL-01', '--probe', probe, '--trust').out, /RL-01 · reproduced/);
  writeFileSync(join(dir, 'src', 'app.mjs'), 'export const total = (p, q) => p * q\n');
  git('commit', '-qam', 'fix');
  const render = rl(dir, 'render', '--dir', out);
  const report = json(join(out, 'report.json'));
  assert.equal(report.outcome.stale, true);
  assert.match(render.out, /moved/);
  assert.equal(report.findings[0].status, 'reproduced', 'the receipt still describes the pinned revisions');
});

test('the demo runs real probes, and a re-review re-checks carried findings against the fix', () => {
  const demo = join(root, 'demo');
  const r = spawnSync(process.execPath, [ENTRY, 'demo', '--out', demo], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const report = json(join(demo, 'report.json'));
  assert.equal(report.demo, true);
  assert.deepEqual(report.findings.map((f) => f.status), ['reproduced', 'reproduced', 'measured']);
  assert.equal(report.findings[1].evidence.fixedRun.outcome, 'pass');

  const shop = join(demo, 'shop');
  const next = join(root, 'demo-rereview');
  assert.equal(rl(shop, 'init', '--out', next, '--base', 'main', '--head', 'return-events-fix', '--intent', 'Credit every unit again.', '--previous', demo).code, 0);
  assert.match(rl(shop, 'proof', '--dir', next, '--carried', 'RL-02', '--trust').out, /RL-02 \(carried\) · Not reproduced/i);
  assert.match(rl(shop, 'proof', '--dir', next, '--carried', 'RL-01', '--trust').out, /RL-01 \(carried\) · Reproduced/i);
  const carried = json(join(next, 'report.json')).carried;
  assert.deepEqual(carried.map((c) => [c.id, c.recheck?.status]), [['RL-01', 'reproduced'], ['RL-02', 'not-reproduced'], ['RL-03', undefined]]);
});

test('feedback can be summarized and sanitized from the command line', () => {
  const file = join(root, 'feedback.json');
  writeFileSync(file, JSON.stringify({ schema: 'review-lens/feedback-v2', reviewId: '0f0e0d0c-0b0a-4908-8706-050403020100', exportedAt: '2026-01-02T10:00:00.000Z', sanitized: false,
    review: { toolVersion: '1.0.0', profile: 'standard', tier: null, targetKind: 'range', outcome: 'complete', changedFiles: 1, changedLines: 2, title: 'Private title', passes: [] },
    issues: [{ id: 'RL-01', caseHash: 'b'.repeat(64), title: 'Private finding', severity: 'high', category: 'idempotency', sources: ['codex'], stages: ['discovery'], evidence: 'reproduced', disposition: 'confirmed', attention: false, outcome: 'false-positive', correctedSeverity: null, duplicateOf: null, note: 'private note' }],
    misses: [] }));
  const learn = rl(root, 'learn', file);
  assert.equal(learn.code, 0, learn.out);
  assert.match(learn.out, /idempotency/);
  assert.ok(!learn.out.includes('Private'), 'the summary holds counts, not titles or notes');
  const clean = join(root, 'feedback-clean.json');
  assert.equal(rl(root, 'sanitize', file, '--out', clean).code, 0);
  assert.ok(!readFileSync(clean, 'utf8').includes('Private') && !readFileSync(clean, 'utf8').includes('private'));
});
