// Business Central probes (.al): an AL test codeunit, compiled into the project's test app and run on a real BC server
// through the bc-linux plugin's `bcl` CLI. Per revision: snapshot → bcl workcopy (stamped for the instance) → compile app
// and test app → publish → bcl test --codeunit <probe id> → JUnit. Test methods whose name starts with "Control" are
// negative controls; every other method is the defect check (all must pass for "pass").
// Isolation: AL test isolation rolls back each test codeunit's database changes; the instance itself is shared and
// should be a disposable development instance (never production or customer data).
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { devNull, homedir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { failure } from './common.mjs';
import { findProgram, gitBinary, UserError } from '../util.mjs';

const run = (file, args, { cwd, timeoutMs, env = process.env }) => new Promise((done) => {
  execFile(file, args, { cwd, env, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
    done({ code: error ? (error.killed ? 'timeout' : error.code ?? 1) : 0, stdout: String(stdout), stderr: String(stderr) });
  });
});
const lastLine = (s) => s.trim().split('\n').filter(Boolean).pop() ?? '';
const firstError = (s) => (s.split('\n').find((l) => /error/i.test(l)) ?? lastLine(s)).replace(/\s+/g, ' ').trim().slice(0, 400);
const xmlText = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, '&');

/** Test cases from a JUnit file: [{ name, failed, message }]. */
export function junitCases(xml) {
  const cases = [];
  for (const m of xml.matchAll(/<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const name = xmlText(/\bname="([^"]*)"/.exec(m[1])?.[1] ?? '');
    const body = m[3] ?? '';
    const fail = /<(failure|error)\b([^>]*)/.exec(body);
    const skipped = /<skipped\b/.test(body);
    if (skipped) continue;
    cases.push({ name, failed: !!fail, message: fail ? xmlText(/\bmessage="([^"]*)"/.exec(fail[2])?.[1] ?? 'failed') : null });
  }
  return cases;
}

const EXPECTED = 'every probe test method passes';

export default {
  id: 'al',
  match: (file) => /\.al$/i.test(file),
  runtime: (context) => `Business Central via bcl (instance ${context.instance}, ${context.runner} runner)`,
  fileName: () => 'ReviewLensProbe.Codeunit.al',

  prepare({ settings, source }) {
    const bc = settings.bc ?? {};
    const missing = ['instance', 'app', 'test'].filter((k) => !bc[k]);
    if (missing.length) {
      throw new UserError(`The AL adapter needs evidence.bc.${missing.join(', evidence.bc.')} in .review-lens.json or --bc-${missing[0]} (the bcl instance and the app and test app folders).`);
    }
    const bcl = findProgram('bcl');
    if (!bcl) throw new UserError('bcl is not on PATH: install the bc-linux plugin (or its skill) to run AL probes.');
    const id = /\bcodeunit\s+(\d+)\s/i.exec(source)?.[1];
    if (!id) throw new UserError('The AL probe must declare a test codeunit with a numeric id inside the test app\'s idRanges.');
    if (!/Subtype\s*=\s*Test\s*;/i.test(source)) throw new UserError('The AL probe codeunit needs Subtype = Test;');
    return { bcl, codeunit: id, instance: bc.instance, app: bc.app, test: bc.test, runner: bc.runner ?? 'websocket' };
  },

  place({ cwd, source, name, context }) {
    const dir = join(cwd, context.test, 'ReviewLensProbe');
    if (!existsSync(join(cwd, context.test, 'app.json'))) throw new UserError(`No app.json in the test app folder ${context.test} on this revision.`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), source, { flag: 'wx', mode: 0o600 });
    return join(context.test, 'ReviewLensProbe', name);
  },

  async observe({ cwd, timeoutMs, context, label }) {
    const { bcl, instance } = context;
    const longMs = Math.max(timeoutMs, 20 * 60_000);
    // GIT_DIR, GIT_INDEX_FILE and friends (set inside hooks or rebase -x) would aim these commands at the user's repository.
    const gitEnv = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1' };
    const g = (args) => run(gitBinary(), ['-c', `core.hooksPath=${devNull}`, '-c', 'commit.gpgSign=false', '-c', 'user.name=review-lens', '-c', 'user.email=review-lens@localhost', ...args], { cwd, timeoutMs: 120_000, env: gitEnv });
    // bcl workcopy copies a git working tree; the snapshot becomes a throwaway repository (never the user's).
    for (const args of [['init', '-q'], ['add', '-A'], ['commit', '-qm', 'review-lens snapshot']]) {
      const r = await g(args);
      if (r.code !== 0) return failure('setup', `Could not prepare the ${label} snapshot for bcl: ${firstError(r.stderr)}`);
    }
    const tag = `rl-${randomUUID().slice(0, 8)}-${label}`;
    const home = resolve(process.env.BCL_HOME || join(homedir(), '.bc-linux'));
    let work = null;
    try {
      const wc = await run(bcl, ['workcopy', cwd, context.app, context.test, '--as', tag, '--name', instance], { cwd, timeoutMs: longMs });
      if (wc.code !== 0) return failure('setup', `bcl workcopy failed on the ${label} revision: ${firstError(wc.stderr)}`);
      work = lastLine(wc.stdout);
      const inside = relative(join(home, 'work'), work);
      if (!inside || inside.startsWith('..') || inside.includes(sep)) return failure('setup', `bcl returned an unexpected work copy path: ${work}`);
      const app = await run(bcl, ['compile', join(work, context.app), '--name', instance], { cwd, timeoutMs: longMs });
      if (app.code !== 0) return failure('setup', `The app does not compile on the ${label} revision: ${firstError(app.stderr)}`);
      const appFile = lastLine(app.stdout);
      const test = await run(bcl, ['compile', join(work, context.test), '--name', instance, '--extra', appFile], { cwd, timeoutMs: longMs });
      if (test.code !== 0) return failure('setup', `The test app with the probe does not compile on the ${label} revision (on a baseline this often means the behavior is new: use --no-baseline): ${firstError(test.stderr)}`);
      const pub = await run(bcl, ['publish', '--name', instance, appFile], { cwd, timeoutMs: longMs });
      if (pub.code !== 0) return failure('setup', `Publishing the app failed on the ${label} revision: ${firstError(pub.stderr)}`);
      const junit = join(work, `${tag}.junit.xml`);
      const minutes = String(Math.max(1, Math.ceil(timeoutMs / 60_000)));
      const t = await run(bcl, ['test', '--name', instance, '--app', lastLine(test.stdout), '--codeunit', context.codeunit, '--runner', context.runner, '--junit-output', junit, '--timeout', minutes], { cwd, timeoutMs: longMs });
      if (t.code === 'timeout') return failure('timeout', `The AL test run exceeded ${Math.round(longMs / 60_000)} minutes on the ${label} revision.`);
      let cases = [];
      try {
        cases = junitCases(readFileSync(junit, 'utf8'));
      } catch {
        return failure('crash', `The AL test run produced no JUnit results on the ${label} revision: ${firstError(t.stderr || t.stdout)}`);
      }
      if (!cases.length) return failure('invalid-output', `No probe test method ran on the ${label} revision (check the codeunit id and Subtype = Test).`);
      const controls = cases.filter((c) => /^control/i.test(c.name)).map((c) => ({ name: c.name, expected: 'pass', actual: c.failed ? `fail: ${c.message}`.slice(0, 900) : 'pass', outcome: c.failed ? 'fail' : 'pass' }));
      const checks = cases.filter((c) => !/^control/i.test(c.name));
      if (!checks.length) return failure('invalid-output', 'The AL probe has only Control methods; add at least one defect check method.');
      const failed = checks.find((c) => c.failed);
      return {
        outcome: failed ? 'fail' : 'pass', expected: EXPECTED,
        actual: failed ? `${failed.name} failed: ${failed.message}`.slice(0, 900) : EXPECTED,
        detail: `${checks.length} check method(s) and ${controls.length} control(s) of codeunit ${context.codeunit} on instance ${instance}.`,
        exitCode: 0, controls,
      };
    } finally {
      if (work && relative(join(home, 'work'), work).startsWith(tag)) rmSync(work, { recursive: true, force: true, maxRetries: 3 });
    }
  },
};
