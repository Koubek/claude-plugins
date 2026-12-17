// Fresh, read-only reviewer sessions of the Claude Code and Codex CLIs, with schema-constrained output.
// No shell, no prompt in argv, stderr only as a short diagnostic. The CLIs are found on the trusted PATH outside the
// workspace and get a reduced environment: platform, CLI config, proxy/CA settings and that provider's own auth only.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { executable, MiB, trustedPath, windows } from './util.mjs';

export const PROVIDERS = ['claude', 'codex'];

const COMMON_ENV = ['HOME', 'USERPROFILE', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TMPDIR', 'TMP', 'TEMP',
  'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROGRAMFILES', 'PATHEXT',
  'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS',
  // Corporate proxies and sandboxes route provider traffic through these; without them the CLI cannot reach its API.
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'all_proxy',
  'NODE_EXTRA_CA_CERTS', 'NODE_USE_ENV_PROXY', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'REQUESTS_CA_BUNDLE', 'CURL_CA_BUNDLE'];
const PROVIDER_ENV = {
  claude: ['CLAUDE_CONFIG_DIR', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_OAUTH_TOKEN'],
  codex: ['CODEX_HOME', 'OPENAI_API_KEY', 'CODEX_API_KEY', 'OPENAI_BASE_URL'],
};

const outside = (root, dir) => {
  const part = relative(root, dir);
  return part === '..' || part.startsWith('..' + sep) || isAbsolute(part);
};

function argv(provider, { schemaText, schemaFile, outFile, model, effort, maxBudgetUsd }) {
  if (provider === 'claude') {
    return [
      '-p', '--restricted', '--safe-mode', '--no-session-persistence', '--strict-mcp-config', '--disallowedTools', 'mcp__*',
      '--permission-mode', 'dontAsk', '--tools', 'Read,Glob,Grep', '--output-format', 'json', '--json-schema', schemaText,
      ...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : []),
      ...(maxBudgetUsd ? ['--max-budget-usd', String(maxBudgetUsd)] : []),
    ];
  }
  // A named permissions profile limits reads to the workspace and minimal runtime paths, with no network.
  // --sandbox read-only would replace it with a broader read-everything policy.
  return [
    'exec', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules', '--strict-config',
    '-c', 'default_permissions="review-lens"',
    '-c', 'permissions.review-lens={filesystem={":minimal"="read",":workspace_roots"="read"},network={enabled=false}}',
    '-c', 'approval_policy="never"', '-c', 'web_search="disabled"', '-c', 'allow_login_shell=false',
    '-c', 'shell_environment_policy.inherit="core"', '-c', 'project_doc_max_bytes=0',
    '-c', 'memories.use_memories=false', '-c', 'memories.generate_memories=false',
    ...['shell_snapshot', 'apps', 'hooks', 'plugins', 'browser_use', 'computer_use', 'image_generation', 'multi_agent'].flatMap((f) => ['--disable', f]),
    ...(model ? ['-m', model] : []), ...(effort ? ['-c', `model_reasoning_effort="${effort}"`] : []),
    '--color', 'never', '--output-schema', schemaFile, '-o', outFile, '-',
  ];
}

/** Locates a provider CLI and the environment it gets. Throws when it is not installed. */
export function launchSpec(provider, cwd, extraEnv = []) {
  const dirs = trustedPath(cwd).filter((d) => outside(resolve(cwd), d));
  const env = { PATH: dirs.join(delimiter) };
  for (const key of [...COMMON_ENV, ...PROVIDER_ENV[provider], ...extraEnv]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  for (const key of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME']) {
    if (env[key] && (!isAbsolute(env[key]) || !outside(resolve(cwd), env[key]))) throw new Error(`${key} must be an absolute directory outside the review workspace.`);
  }
  for (const dir of dirs) {
    const file = join(dir, provider + (windows ? '.exe' : ''));
    if (executable(file)) return { file, prefix: [], env };
    if (windows) {
      const entry = join(dir, 'node_modules', provider === 'codex' ? '@openai/codex/bin/codex.js' : '@anthropic-ai/claude-code/cli.js');
      if (executable(entry)) return { file: process.execPath, prefix: [entry], env };
    }
  }
  throw new Error(`${provider} CLI not found on PATH. Install it and sign in, or run this review without it.`);
}

function stop(child) {
  if (child.pid && child.exitCode === null && child.signalCode === null) {
    if (windows) {
      spawnSync(join(process.env.SYSTEMROOT || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 3000 });
    } else {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
    }
    child.kill('SIGKILL');
  }
}

const diagnostic = (stderr) => {
  const lines = stderr.toString('utf8').split('\n').map((l) => l.trim()).filter((l) => l && !/reconnecting/i.test(l));
  const last = lines.filter((l) => /error|unauthor|denied|invalid|unknown|not found|limit|expired|login/i.test(l)).slice(-1)[0] ?? lines.slice(-1)[0] ?? '';
  // Never copy long diagnostics: they can contain paths, tokens or source.
  return last.replace(/(sk-|key=|token=|Bearer )\S+/gi, '$1***').slice(0, 240);
};

/**
 * Runs one provider session in `cwd` (the read-only workspace) and returns
 * { ok: true, value, meta } with the schema-validated object, or { ok: false, error, meta }.
 */
export async function runProvider({ provider, cwd, prompt, schema, model, effort, timeoutMs = 900_000, maxBudgetUsd, extraEnv }) {
  const meta = { provider, model: model ?? null, effort: effort ?? null, startedAt: new Date().toISOString(), durationMs: 0 };
  const started = Date.now();
  let temp;
  try {
    if (!PROVIDERS.includes(provider)) throw new Error('Unsupported provider.');
    if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new Error('Missing review workspace.');
    if (typeof prompt !== 'string' || !prompt.trim() || Buffer.byteLength(prompt) > 4 * MiB) throw new Error('Prompt must be text up to 4 MiB.');
    const spec = launchSpec(provider, cwd, extraEnv);
    temp = mkdtempSync(join(tmpdir(), 'review-lens-run-'));
    const schemaText = JSON.stringify(schema);
    const schemaFile = join(temp, 'schema.json');
    const outFile = join(temp, 'last-message.json');
    writeFileSync(schemaFile, schemaText, { mode: 0o600 });
    const args = [...spec.prefix, ...argv(provider, { schemaText, schemaFile, outFile, model, effort, maxBudgetUsd })];
    const { code, stdout, stderr, reason } = await spawnBounded(spec.file, args, { cwd, env: spec.env, input: prompt, timeoutMs });
    meta.durationMs = Date.now() - started;
    if (reason) throw new Error(`${provider} ${reason}`);
    if (provider === 'claude') {
      let out;
      try {
        out = JSON.parse(stdout.toString('utf8'));
      } catch {
        throw new Error(`claude exited ${code} without a JSON result. ${diagnostic(stderr)}`.trim());
      }
      meta.model = Object.keys(out.modelUsage ?? {})[0] ?? meta.model;
      if (typeof out.total_cost_usd === 'number') meta.costUsd = out.total_cost_usd;
      if (out.is_error || code !== 0) throw new Error(`claude failed (${out.subtype ?? `exit ${code}`}): ${String(out.result ?? '').slice(0, 200)}`);
      if (!out.structured_output || typeof out.structured_output !== 'object') throw new Error('claude returned no structured output.');
      return { ok: true, value: out.structured_output, meta, raw: stdout.toString('utf8') };
    }
    if (code !== 0) throw new Error(`codex failed (exit ${code ?? 'signal'}). ${diagnostic(stderr)}`.trim());
    let last;
    try {
      last = readFileSync(outFile, 'utf8');
    } catch {
      throw new Error('codex wrote no final message.');
    }
    const model0 = /^model:\s*(\S+)/m.exec(stderr.toString('utf8'));
    if (model0) meta.model = model0[1];
    try {
      return { ok: true, value: JSON.parse(last.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')), meta, raw: last };
    } catch {
      throw new Error('codex final message is not JSON.');
    }
  } catch (e) {
    meta.durationMs = Date.now() - started;
    return { ok: false, error: e.message, meta };
  } finally {
    if (temp) rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
  }
}

function spawnBounded(file, args, { cwd, env, input, timeoutMs }) {
  return new Promise((done) => {
    const child = spawn(file, args, { cwd, env, shell: false, windowsHide: true, detached: !windows, stdio: ['pipe', 'pipe', 'pipe'] });
    const out = [];
    const err = [];
    let size = 0;
    let reason = null;
    const finish = (r) => { reason ??= r; stop(child); };
    const timer = setTimeout(() => finish(`timed out after ${Math.round(timeoutMs / 1000)} s`), timeoutMs);
    child.once('error', () => finish('could not start. Check the CLI installation.'));
    child.stdin.once('error', () => finish('did not accept the prompt. Check the CLI version and sign-in.'));
    child.stdout.on('data', (c) => { size += c.length; if (size > 8 * MiB) finish('output exceeded 8 MiB'); else out.push(c); });
    child.stderr.on('data', (c) => { if (err.reduce((n, x) => n + x.length, 0) < 256 * 1024) err.push(c); });
    child.once('close', (code) => {
      clearTimeout(timer);
      done({ code, stdout: Buffer.concat(out), stderr: Buffer.concat(err), reason });
    });
    child.stdin.end(input);
  });
}

/** Which provider CLIs are installed (not whether they are signed in). */
export function available(cwd = process.cwd()) {
  return PROVIDERS.filter((p) => {
    try {
      launchSpec(p, cwd);
      return true;
    } catch {
      return false;
    }
  });
}
