// Repository configuration: .review-lens.json read from the trusted BASE revision, so a change under review cannot
// reconfigure its own review. It selects models, efforts, timeouts and perspectives; it can never name a command.
import { blobAt } from './workspace.mjs';
import { check, UserError } from './util.mjs';
import { CATEGORIES, PROFILES } from './review.mjs';

export const CONFIG_FILE = '.review-lens.json';
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const envName = /^[A-Z_][A-Z0-9_]{0,63}$/;

const shape = {
  profile: (v) => v === 'auto' || PROFILES.includes(v),
  providers: (v) => isObject(v) && Object.entries(v).every(([name, p]) => ['claude', 'codex'].includes(name) && isObject(p) &&
    Object.entries(p).every(([k, x]) => ({
      model: () => x === null || (typeof x === 'string' && /^[\w.:\-[\]/]{1,80}$/.test(x)),
      effort: () => x === null || EFFORTS.includes(x),
      timeoutSeconds: () => Number.isInteger(x) && x >= 30 && x <= 3600,
      maxBudgetUsd: () => typeof x === 'number' && x > 0 && x <= 1000,
      env: () => Array.isArray(x) && x.every((n) => typeof n === 'string' && envName.test(n)),
    })[k]?.() ?? false)),
  perspectives: (v) => isObject(v) && Object.entries(v).every(([k, x]) => ['always', 'never'].includes(k) && Array.isArray(x) && x.every((c) => CATEGORIES.includes(c))),
  rules: (v) => Array.isArray(v) && v.length <= 8 && v.every((p) => typeof p === 'string' && /^[\w./-]{1,200}$/.test(p) && !p.split('/').includes('..')),
  evidence: (v) => isObject(v) && Object.entries(v).every(([k, x]) => ({
    timeoutSeconds: () => Number.isInteger(x) && x >= 1 && x <= 3600,
    bc: () => isObject(x) && Object.entries(x).every(([bk, bx]) => ['instance', 'app', 'test', 'runner'].includes(bk) && typeof bx === 'string' && /^[\w./-]{1,200}$/.test(bx) && !bx.split('/').includes('..')),
  })[k]?.() ?? false),
};
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export function validateConfig(c) {
  check(isObject(c), `${CONFIG_FILE} must hold a JSON object.`);
  for (const [key, value] of Object.entries(c)) {
    if (key === '$schema' || key === '$comment') continue;
    check(shape[key], `${CONFIG_FILE}: unknown key "${key}".`);
    check(shape[key](value), `${CONFIG_FILE}: invalid value for "${key}".`);
  }
  return c;
}

/** The configuration at the base revision, or {}. */
export function loadConfig(repo, base) {
  const raw = blobAt(repo, base, CONFIG_FILE, 64 * 1024);
  if (raw === null) return {};
  try {
    return validateConfig(JSON.parse(raw));
  } catch (e) {
    throw new UserError(e instanceof UserError ? e.message : `${CONFIG_FILE} at the base revision is not valid JSON.`);
  }
}
