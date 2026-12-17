/** Epoch milliseconds at which something created at `nowMs` with a lifetime of `ttlSeconds` expires. */
export function expiryFrom(nowMs, ttlSeconds) {
  return nowMs + ttlSeconds * 1000;
}

export function isExpired(expiresAt, nowMs) {
  return Date.parse(expiresAt) <= nowMs;
}

export function toIso(ms) {
  return new Date(ms).toISOString();
}
