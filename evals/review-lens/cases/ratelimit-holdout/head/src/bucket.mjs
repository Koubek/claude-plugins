/** Token bucket with whole tokens: holds up to `burst` tokens and earns `ratePerSec` tokens per second. */
export function createBucket({ ratePerSec, burst }, nowMs) {
  return { ratePerSec, burst, tokens: burst, updatedAtMs: nowMs };
}

function refill(bucket, nowMs) {
  const elapsedMs = Math.max(0, nowMs - bucket.updatedAtMs);
  const earned = Math.floor((elapsedMs * bucket.ratePerSec) / 1000);
  bucket.tokens = Math.min(bucket.burst, bucket.tokens + earned);
  bucket.updatedAtMs = Math.max(bucket.updatedAtMs, nowMs);
}

export function take(bucket, nowMs, cost = 1) {
  refill(bucket, nowMs);
  if (bucket.tokens >= cost) {
    bucket.tokens -= cost;
    return { allowed: true, remaining: bucket.tokens, retryAfterMs: 0 };
  }
  const missing = cost - bucket.tokens;
  return { allowed: false, remaining: bucket.tokens, retryAfterMs: Math.ceil((missing * 1000) / bucket.ratePerSec) };
}
