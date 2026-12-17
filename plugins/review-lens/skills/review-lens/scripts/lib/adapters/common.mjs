// Shared by process-based adapters: the probe JSON contract and a bounded child process.
import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { text, windows } from '../util.mjs';

export const clean = (s, n = 1000) => typeof s === 'string' && s.trim() !== '' && s.length <= n;
export const failure = (reason, detail, extra = {}) => ({ outcome: 'error', reason, detail: text(detail, 2000) ?? reason, expected: null, actual: null, exitCode: null, ...extra });

/** Parses the probe JSON contract: {expected, actual, detail, controls?: [{name, expected, actual}]}. */
export function parseResult(stdout) {
  let v;
  try {
    v = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(stdout).trim().split('\n').filter(Boolean).pop());
  } catch {
    return failure('invalid-output', 'The probe printed no JSON object as its last output line.');
  }
  const measured = v?.expected === null;
  if (!v || (!measured && !clean(v.expected)) || !clean(v.actual) || !clean(v.detail, 2000)) {
    return failure('invalid-output', 'Expected one JSON object with expected (string or null), actual and detail strings.');
  }
  const controls = (Array.isArray(v.controls) ? v.controls : []).slice(0, 8).map((c) => {
    if (!clean(c?.name, 160) || !clean(c?.expected) || !clean(c?.actual)) return null;
    return { name: c.name, expected: c.expected, actual: c.actual, outcome: c.expected === c.actual ? 'pass' : 'fail' };
  });
  if (controls.includes(null)) return failure('invalid-output', 'Each control needs name, expected and actual strings.');
  return { outcome: measured ? 'measured' : v.expected === v.actual ? 'pass' : 'fail', expected: v.expected, actual: v.actual, detail: v.detail, exitCode: 0, controls };
}

const tail = (buf) => {
  const lines = buf.toString('utf8').split('\n').map((l) => l.trim()).filter(Boolean);
  const pick = lines.filter((l) => /error|exception|cannot|not found|traceback|failed/i.test(l)).slice(-2);
  return text((pick.length ? pick : lines.slice(-2)).join(' | '), 600);
};

/** Runs a probe process with a time and output limit; maps the result to an observation. */
export function runProcess(binary, args, { cwd, env, timeoutMs }) {
  return new Promise((done) => {
    const child = spawn(binary, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: !windows });
    let stopped = null;
    let size = 0;
    const out = [];
    const err = [];
    const stop = (reason) => {
      stopped ??= reason;
      if (windows && child.pid && process.env.SystemRoot && child.exitCode === null) {
        spawnSync(join(process.env.SystemRoot, 'System32', 'taskkill.exe'), ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 3000 });
      } else if (!windows && child.pid) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ }
      }
      child.kill('SIGKILL');
    };
    const timer = setTimeout(() => stop('timeout'), timeoutMs);
    child.stdout.on('data', (c) => { size += c.length; if (size > 16384) stop('output-limit'); else out.push(c); });
    child.stderr.on('data', (c) => { if (err.length < 64) err.push(c); });
    child.on('error', () => { stopped ??= 'setup'; });
    child.on('close', (code) => {
      clearTimeout(timer);
      const stderrTail = tail(Buffer.concat(err));
      const extra = { exitCode: code, ...(stderrTail ? { stderrTail } : {}) };
      if (stopped === 'timeout') return done(failure('timeout', `The probe exceeded its ${Math.round(timeoutMs / 1000)} s time limit.`, extra));
      if (stopped === 'output-limit') return done(failure('output-limit', 'The probe exceeded the 16 KiB output limit.', extra));
      if (stopped) return done(failure('setup', 'The probe process could not start.', extra));
      if (code !== 0) return done(failure('crash', `The probe exited with code ${code}: a runtime error, failed import or missing dependency. This is not evidence of the defect.`, extra));
      done(parseResult(Buffer.concat(out)));
    });
  });
}

