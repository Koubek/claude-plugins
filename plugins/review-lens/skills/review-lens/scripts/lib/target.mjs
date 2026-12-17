// Pins what is reviewed to two commit objects, so every finding, verdict and receipt is bound to exact content.
// Staged and working-tree states become dangling snapshot commits: written to the object store only, never to a ref,
// the index or the working tree. The real index is never touched (a temporary index file is used for the worktree).
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { check, git, now, revParse } from './util.mjs';

export const KINDS = ['range', 'commit', 'staged', 'worktree'];

const author = {
  GIT_AUTHOR_NAME: 'review-lens', GIT_AUTHOR_EMAIL: 'review-lens@localhost',
  GIT_COMMITTER_NAME: 'review-lens', GIT_COMMITTER_EMAIL: 'review-lens@localhost',
};

function snapshotCommit(repo, tree, parent, label) {
  return git(repo, ['commit-tree', '--no-gpg-sign', tree, '-p', parent, '-m', `review-lens snapshot (${label})`], { env: author }).trim();
}

/** Runs `fn(env)` against a temporary copy of the real index, which itself is never written. */
function withIndexCopy(repo, fn) {
  const temp = mkdtempSync(join(tmpdir(), 'review-lens-index-'));
  try {
    const env = { GIT_INDEX_FILE: join(temp, 'index') };
    // A copy keeps the stat cache of unchanged files (fast). Even `git write-tree` rewrites the index it reads.
    const real = resolve(repo, git(repo, ['rev-parse', '--git-path', 'index']).trim());
    if (existsSync(real)) copyFileSync(real, env.GIT_INDEX_FILE);
    else git(repo, ['read-tree', '--empty'], { env });
    return fn(env);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
/** The tree the working tree would commit with `git add -A` (untracked files included, ignored files excluded). */
export const worktreeTree = (repo) => withIndexCopy(repo, (env) => {
  git(repo, ['add', '-A', '--', '.'], { env });
  return git(repo, ['write-tree'], { env }).trim();
});
/** Exactly the tree `git write-tree` (and so the next commit) would produce from the staged index. */
export const stagedTree = (repo) => withIndexCopy(repo, (env) => git(repo, ['write-tree'], { env }).trim());
const treeOf = (repo, commit) => git(repo, ['rev-parse', '--verify', `${commit}^{tree}`]).trim();
const symbolic = (repo, ref) => {
  try {
    if (ref.startsWith('-')) return null;
    // --verify keeps the output to one line (with --end-of-options, rev-parse echoes that marker too).
    const name = git(repo, ['rev-parse', '--verify', '--symbolic-full-name', ref]).trim();
    return name.startsWith('refs/') ? name : null;
  } catch {
    return null;
  }
};

/**
 * Pins a review target.
 * range:    --base REF [--head REF]  → merge-base(base, head) .. head
 * commit:   --commit REV             → REV^ .. REV
 * staged:   --staged [--base REF]    → HEAD (or merge-base) .. snapshot of the index
 * worktree: --worktree [--base REF]  → HEAD (or merge-base) .. snapshot of the working tree
 */
export function pin(repo, { kind, base, head, commit }) {
  check(KINDS.includes(kind), `Unknown target kind ${kind}.`);
  let from, to, headRef = null, baseRef = base ?? null;
  if (kind === 'range') {
    check(base, 'A range review needs --base.');
    head ??= 'HEAD';
    const tip = revParse(repo, head);
    from = git(repo, ['merge-base', revParse(repo, base), tip]).trim();
    to = tip;
    headRef = symbolic(repo, head);
  } else if (kind === 'commit') {
    to = revParse(repo, commit);
    const parents = git(repo, ['rev-list', '--parents', '-n', '1', to]).trim().split(' ').slice(1);
    check(parents.length >= 1, 'A root commit has no parent to compare with. Use --base with an empty tree instead.');
    from = parents[0];
    baseRef = `${commit}^`;
  } else {
    const tip = revParse(repo, 'HEAD');
    from = base ? git(repo, ['merge-base', revParse(repo, base), tip]).trim() : tip;
    const tree = kind === 'staged' ? stagedTree(repo) : worktreeTree(repo);
    to = snapshotCommit(repo, tree, tip, kind);
    headRef = symbolic(repo, 'HEAD');
    baseRef ??= 'HEAD';
  }
  const tree = treeOf(repo, to);
  check(treeOf(repo, from) !== tree, 'Nothing to review: the pinned base and head have the same content.');
  return { kind, base: from, head: to, tree, baseRef, headRef, pinnedAt: now() };
}

/** Whether the reviewed state still matches what is in the repository now. Never throws. */
export function freshness(repo, target) {
  try {
    if (target.kind === 'staged') {
      const tree = stagedTree(repo);
      return tree === target.tree ? { current: true } : { current: false, detail: 'The staged changes differ from the reviewed snapshot.' };
    }
    if (target.kind === 'worktree') {
      const tree = worktreeTree(repo);
      return tree === target.tree ? { current: true } : { current: false, detail: 'The working tree differs from the reviewed snapshot.' };
    }
    if (target.headRef) {
      const tip = revParse(repo, target.headRef);
      if (tip !== target.head) return { current: false, detail: `${target.headRef} moved to ${tip.slice(0, 12)} after the review was pinned.` };
    }
    return { current: true };
  } catch (e) {
    return { current: false, detail: `Could not compare with the repository: ${e.message}` };
  }
}
