/** Token bucket: holds up to `burst` tokens and refills continuously at `ratePerSec`. */
export function createBucket({ ratePerSec, burst }, nowMs) {
  return { ratePerSec, burst, tokens: burst, updatedAtMs: nowMs };
}

function refill(bucket, nowMs) {
  const elapsedMs = Math.max(0, nowMs - bucket.updatedAtMs);
  bucket.tokens = Math.min(bucket.burst, bucket.tokens + (elapsedMs / 1000) * bucket.ratePerSec);
  bucket.updatedAtMs = Math.max(bucket.updatedAtMs, nowMs);
}

export function take(bucket, nowMs, cost = 1) {
  refill(bucket, nowMs);
  if (bucket.tokens >= cost) {
    bucket.tokens -= cost;
    return { allowed: true, remaining: Math.floor(bucket.tokens), retryAfterMs: 0 };
  }
  const missing = cost - bucket.tokens;
  return { allowed: false, remaining: Math.floor(bucket.tokens), retryAfterMs: Math.ceil((missing / bucket.ratePerSec) * 1000) };
}
