// Shared helpers: validation, atomic files, hashing and a Git runner that never resolves git from the reviewed tree.
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { accessSync, constants, lstatSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { devNull } from 'node:os';
import { delimiter, dirname, isAbsolute, join, relative, sep } from 'node:path';

export const VERSION = '1.0.0';
export const windows = process.platform === 'win32';
export const MiB = 1024 * 1024;

export class UserError extends Error {}
export function check(ok, message) {
  if (!ok) throw new UserError(message);
}
export const digest = (data) => createHash('sha256').update(data).digest('hex');
export const pretty = (value) => JSON.stringify(value, null, 2) + '\n';
export const isSha = (s) => typeof s === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s);
export const now = () => new Date().toISOString();

/** Writes through a temporary file and a rename, so readers never see half a file. */
export function write(file, data, mode = 0o600) {
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, data, { mode, flag: 'wx' });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

/** Reads a regular UTF-8 file (no links) up to a size limit. */
export function read(file, limit = 16 * MiB) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  check(stat?.isFile() && stat.size <= limit, `Expected a regular file up to ${Math.round(limit / MiB)} MiB: ${file}`);
  const bytes = readFileSync(file);
  const text = bytes.toString('utf8');
  check(Buffer.from(text, 'utf8').equals(bytes), `File is not UTF-8: ${file}`);
  return text.replace(/^\uFEFF/, '');
}
export const readJson = (file, limit) => {
  const text = read(file, limit);
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new UserError(`Invalid JSON in ${file}: ${e.message}`);
  }
};

/** Absolute PATH entries outside `cwd`: a checkout can hold a binary named git, node or python. */
export function trustedPath(cwd = process.cwd()) {
  const root = realpathSync(cwd);
  return (process.env.PATH || '').split(delimiter).filter((dir) => {
    if (!isAbsolute(dir) || (windows && !/^[a-z]:[\\/]/i.test(dir))) return false;
    const part = relative(root, dir);
    return root === dirname(root) || part === '..' || part.startsWith('..' + sep) || isAbsolute(part);
  });
}

export function executable(file) {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/** Finds a program on the trusted PATH (never in the current directory). Windows: real .exe files only, no shell shims. */
export function findProgram(name, cwd) {
  for (const dir of trustedPath(cwd)) {
    const file = join(dir, name + (windows ? '.exe' : ''));
    if (executable(file)) return file;
  }
  return null;
}

let gitFile;
export function gitBinary() {
  gitFile ??= findProgram('git');
  check(gitFile, 'Git is required on a trusted absolute PATH outside the current directory.');
  return gitFile;
}

const gitEnv = () => ({ ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' });

/** Runs git read-mostly: no replace objects, no hooks (even index hooks), no fsmonitor, no protocol access. Returns stdout as text. */
export function git(repo, args, { input, env, encoding = 'utf8', maxBuffer = 64 * MiB } = {}) {
  try {
    return execFileSync(gitBinary(), ['--no-replace-objects', '-c', 'core.fsmonitor=false', '-c', `core.hooksPath=${devNull}`, ...args], {
      cwd: repo, input: typeof input === 'string' ? Buffer.from(input) : input, encoding, maxBuffer, timeout: 120_000, windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'], env: { ...gitEnv(), ...env },
    });
  } catch (e) {
    const detail = String(e.stderr || e.message).trim().split('\n').slice(-2).join(' ');
    throw new UserError(`git ${args[0]} failed: ${detail}`);
  }
}

export const revParse = (repo, ref) => {
  check(typeof ref === 'string' && ref.trim() && !ref.startsWith('-'), 'Supply a Git revision.');
  return git(repo, ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`]).trim();
};

/** One-line text: trimmed, no control characters, cut to `max` with an ellipsis (never rejected for length). */
export function text(value, max) {
  if (typeof value !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const clean = value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  if (!clean) return null;
  return clean.length > max ? clean.slice(0, max - 1).trimEnd() + '…' : clean;
}
export function required(value, max, name) {
  const out = text(value, max);
  check(out !== null, `Missing or empty ${name}.`);
  return out;
}
export const oneOf = (value, allowed, name) => {
  check(allowed.includes(value), `Unexpected ${name}: ${JSON.stringify(value)}. Use one of ${allowed.join(', ')}.`);
  return value;
};
