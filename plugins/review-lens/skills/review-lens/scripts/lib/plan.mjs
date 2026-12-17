// Phase A, the deterministic part: risk signals from the pinned diff, a review profile, active perspectives and areas.
// The agent adds judgment (intent, invariants, consumers, worst case) and may override the profile or perspectives.
import { git } from './util.mjs';
import { PERSPECTIVES } from './review.mjs';
import { changedFiles, isPrivatePath } from './workspace.mjs';

/** What each profile requires before a review counts as complete. */
export const REQUIREMENTS = {
  quick: { discovery: 1, adversarial: false, followUp: false, verify: 'high' },
  standard: { discovery: 2, adversarial: false, followUp: false, verify: 'all' },
  deep: { discovery: 2, adversarial: true, followUp: true, verify: 'all' },
};
const TIER_PROFILE = { low: 'quick', medium: 'standard', high: 'deep' };
const AREA_FILES = 25;
const AREA_LINES = 1500;

const compile = (list) => list.map((s) => new RegExp(s, 'i'));
const docLike = /\.(md|txt|rst|adoc)$|(^|\/)(docs?|LICENSE|CHANGELOG)/i;

/** Added and removed lines of the pinned diff (no context), capped for very large changes. */
function changedLines(repo, r) {
  const diff = git(repo, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '-U0', r.target.base, r.target.head, '--']);
  return diff.split('\n').filter((l) => /^[+-](?![+-]{2} )/.test(l)).slice(0, 50_000).join('\n');
}

export function plan(repo, r, { profile = 'auto', tier = null, perspectives = null, config = {} } = {}) {
  const files = changedFiles(repo, r).filter((f) => !isPrivatePath(f.path));
  const lines = files.reduce((n, f) => n + (f.added ?? 0) + (f.deleted ?? 0), 0);
  const body = changedLines(repo, r);
  const signals = {};
  for (const p of PERSPECTIVES) {
    const paths = compile(p.paths).flatMap((re) => files.filter((f) => re.test(f.path)).map((f) => f.path));
    const words = compile(p.words).filter((re) => re.test(body)).map((re) => re.source.replace(/\\/g, ''));
    if (paths.length || words.length) signals[p.id] = { paths: [...new Set(paths)].slice(0, 8), words: words.slice(0, 8) };
  }
  const never = new Set(config.perspectives?.never ?? []);
  const active = perspectives ?? [...new Set([
    ...PERSPECTIVES.filter((p) => p.base).map((p) => p.id),
    ...Object.keys(signals),
    ...(config.perspectives?.always ?? []),
  ])].filter((id) => !never.has(id));

  const reasons = [];
  // A signal is strong with a matching path or at least two distinct matching words; single common words stay hints.
  const strong = (id) => signals[id] && (signals[id].paths.length > 0 || signals[id].words.length >= 2);
  const highRisk = PERSPECTIVES.filter((p) => p.risk === 'high' && strong(p.id) && active.includes(p.id)).map((p) => p.id);
  const docsOnly = files.length > 0 && files.every((f) => docLike.test(f.path));
  let chosen = profile === 'auto' ? null : profile;
  if (!chosen && tier) {
    chosen = TIER_PROFILE[tier];
    reasons.push(`Risk tier ${tier} (from the caller, e.g. review-flow's REVIEW.md) selects the ${chosen} profile.`);
  }
  if (!chosen && config.profile && config.profile !== 'auto') {
    chosen = config.profile;
    reasons.push(`The repository's .review-lens.json selects the ${chosen} profile.`);
  }
  if (!chosen) {
    if (highRisk.length >= 2 || lines > 800) chosen = 'deep';
    else if (docsOnly || (lines < 40 && !highRisk.length)) chosen = 'quick';
    else chosen = 'standard';
    if (highRisk.length) reasons.push(`High-risk signals: ${highRisk.join(', ')}.`);
    if (lines > 800) reasons.push(`${lines} changed lines.`);
    if (docsOnly) reasons.push('Documentation only.');
    if (chosen === 'quick' && !docsOnly) reasons.push(`Small change (${lines} lines) without high-risk signals.`);
    if (chosen === 'standard' && !highRisk.length) reasons.push('Behavior change without high-risk signals.');
  } else if (profile !== 'auto') {
    reasons.push(`Profile ${chosen} chosen explicitly.`);
  }

  // Large changes are split into areas by top folders; a full cross-component pass still runs.
  let areas = [];
  if (files.length > AREA_FILES || lines > AREA_LINES) {
    const groups = new Map();
    for (const f of files) {
      const parts = f.path.split('/');
      const key = parts.length > 2 ? parts.slice(0, 2).join('/') : parts.length === 2 ? parts[0] : '(root)';
      groups.set(key, [...(groups.get(key) ?? []), f.path]);
    }
    areas = [...groups].map(([name, list]) => ({ name, files: list })).sort((a, b) => b.files.length - a.files.length);
    if (areas.length > 6) areas = [...areas.slice(0, 5), { name: 'other', files: areas.slice(5).flatMap((a) => a.files) }];
    if (areas.length < 2) areas = [];
    else reasons.push(`Large change: ${areas.length} areas, each reviewed on its own, plus a cross-component pass.`);
  }
  return {
    profile: chosen,
    tier: tier ?? null,
    reasons,
    perspectives: active,
    signals,
    areas,
    stats: { files: files.length, lines },
    requires: { ...REQUIREMENTS[chosen], areas: areas.map((a) => a.name) },
  };
}
