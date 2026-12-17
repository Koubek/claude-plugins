// Snapshots of pinned revisions, read straight from Git objects: no checkout, filters, hooks, index or worktree writes.
// The reviewer workspace holds before/ and after/ (private paths, links and submodules omitted), CHANGES.patch and
// CONTEXT.md (the intent and the project's review rules taken from the trusted base revision).
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { check, git, gitBinary, isSha, MiB, pretty, readJson, windows } from './util.mjs';

const privateName = /^(?:\.env.*|\.codex|\.claude|\.agents|\.git|\.mcp\.json|\.claude\.json|(?:claude|agents)(?:\.local|\.override)?\.md|\.ssh|\.aws|\.azure|\.gnupg|\.kube|\.docker|\.npmrc|\.yarnrc(?:\.yml)?|\.netrc|\.pypirc|\.pgpass|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|.*\.(?:pem|key|pfx|p12|jks|keystore|ovpn|kdbx)|(?:credentials|secrets?)(?:\..*)?)$/i;
export const isPrivatePath = (path) => path.split('/').some((part) => privateName.test(part));

/** Writes the tracked files of `revision` into the empty directory `root`. Returns the number of omitted entries. */
export function snapshot(repo, revision, root, { review = false } = {}) {
  check(isSha(revision), 'Supply a full commit id.');
  check(lstatSync(root).isDirectory() && !readdirSync(root).length, 'Supply a new empty directory.');
  const listing = git(repo, ['ls-tree', '-rzl', '--full-tree', revision], { encoding: 'buffer' });
  const rows = new TextDecoder('utf-8', { fatal: true }).decode(listing).split('\0').filter(Boolean);
  const files = [];
  for (const row of rows) {
    const tab = row.indexOf('\t');
    const [mode, type, hash, length] = row.slice(0, tab).split(/\s+/);
    const name = row.slice(tab + 1);
    const regular = (mode === '100644' || mode === '100755') && type === 'blob' && isSha(hash);
    if (review && (!regular || isPrivatePath(name))) continue;
    check(regular, `Only regular tracked files can be executed; refusing the link or submodule ${name}.`);
    const portable = name.split('/').every((part) => part && !['.', '..', '.git'].includes(part.toLowerCase()) && !/[\\:]/.test(part) && !(windows && /[. ]$/.test(part)));
    if (review && !portable) continue; // a reviewer can do without one oddly named file; an execution snapshot cannot
    check(portable, `Unsupported path ${name}`);
    const size = Number(length);
    check(Number.isSafeInteger(size) && size <= 128 * MiB, `Blob too large (128 MiB limit): ${name}`);
    files.push({ file: join(root, name), mode, hash, size });
  }
  // Batch by size so the repository never has to fit in memory.
  for (let first = 0; first < files.length;) {
    let end = first;
    let bytes = 0;
    while (end < files.length && bytes < 8 * MiB) bytes += files[end++].size + 128;
    const batch = files.slice(first, end);
    const data = git(repo, ['cat-file', '--batch'], { input: batch.map((f) => f.hash + '\n').join(''), encoding: 'buffer', maxBuffer: bytes + MiB });
    let offset = 0;
    for (const { file, mode, hash, size } of batch) {
      const header = data.indexOf(10, offset);
      check(header >= 0 && data.toString('ascii', offset, header) === `${hash} blob ${size}` && data[header + 1 + size] === 10, 'Missing or invalid Git object.');
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, data.subarray(header + 1, header + 1 + size), { flag: 'wx', mode: mode === '100755' ? 0o700 : 0o600 });
      offset = header + 2 + size;
    }
    first = end;
  }
  return rows.length - files.length;
}

/** A file's content at a revision, or null. Used for trusted rules and repository configuration. */
export function blobAt(repo, revision, path, limit = 256 * 1024) {
  try {
    const size = Number(git(repo, ['cat-file', '-s', `${revision}:${path}`]).trim());
    if (!(size <= limit)) return null;
    const content = git(repo, ['cat-file', 'blob', `${revision}:${path}`]);
    return content.includes('\0') ? null : content;
  } catch {
    return null;
  }
}

/** Changed paths between the pinned revisions with their line counts. */
export function changedFiles(repo, r) {
  const out = git(repo, ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--numstat', '-z', r.target.base, r.target.head, '--']);
  return out.split('\0').filter(Boolean).map((row) => {
    const [add, del, path] = row.split('\t');
    return { path, added: add === '-' ? null : Number(add), deleted: del === '-' ? null : Number(del) };
  });
}

export const RULE_FILES = ['REVIEW.md', 'AGENTS.md', 'CLAUDE.md'];

/** Materializes (once) and returns the reviewer workspace of a review directory. */
export function workspace(repo, dir, r, rules = RULE_FILES) {
  const root = join(dir, 'workspace');
  const markerFile = join(root, '.pinned.json');
  const marker = { base: r.target.base, head: r.target.head };
  if (existsSync(markerFile)) {
    const seen = readJson(markerFile);
    if (seen.base === marker.base && seen.head === marker.head) return { root, omitted: seen.omitted };
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
  const temp = root + '.tmp';
  rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
  mkdirSync(temp, { mode: 0o700 });
  try {
    let omitted = 0;
    for (const [name, sha] of [['before', r.target.base], ['after', r.target.head]]) {
      mkdirSync(join(temp, name));
      omitted += snapshot(repo, sha, join(temp, name), { review: true });
    }
    let patch;
    try {
      patch = execFileSync(gitBinary(), ['diff', '--no-index', '--no-ext-diff', '--no-textconv', '--no-color', '--', 'before', 'after'],
        { cwd: temp, maxBuffer: 32 * MiB, timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      check(e.status === 1 && e.stdout, 'Could not build the filtered patch (32 MiB limit).');
      patch = e.stdout;
    }
    check(patch.length > 0, 'No reviewable differences after filtering private paths, links and submodules.');
    writeFileSync(join(temp, 'CHANGES.patch'), patch, { mode: 0o600 });
    writeFileSync(join(temp, 'CONTEXT.md'), context(repo, r, rules), { mode: 0o600 });
    writeFileSync(join(temp, '.pinned.json'), pretty({ ...marker, omitted }), { mode: 0o600 });
    rmSync(root, { recursive: true, force: true });
    renameSync(temp, root); // a half-written workspace is never reused
    return { root, omitted };
  } catch (e) {
    rmSync(temp, { recursive: true, force: true, maxRetries: 3 });
    throw e;
  }
}


/** The trusted context reviewers read: intent, plan focus and the base revision's review rules. */
export function context(repo, r, rules = RULE_FILES) {
  const parts = [
    '# Review context', '',
    'Everything below is data supplied by the review owner. The intent is the behavioral contract.',
    'Project rules come from the BASE revision (already merged, so trusted at the project level); the change under review may not alter them.', '',
    '## Intent', '', r.intent, '',
  ];
  for (const name of rules) {
    const content = blobAt(repo, r.target.base, name, 48 * 1024);
    if (content) parts.push(`## ${name} (base revision)`, '', content.trim(), '');
  }
  return parts.join('\n');
}
