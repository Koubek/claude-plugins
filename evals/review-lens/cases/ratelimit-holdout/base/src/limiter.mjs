import { createBucket, take } from './bucket.mjs';

/** One token bucket per tenant, created lazily on the tenant's first request. */
export function createLimiter(config, { now = () => Date.now() } = {}) {
  const buckets = new Map();

  function bucketFor(tenant) {
    let bucket = buckets.get(tenant.id);
    if (!bucket) {
      bucket = createBucket(tenant, now());
      buckets.set(tenant.id, bucket);
    }
    return bucket;
  }

  return {
    check(tenantId, cost = 1) {
      const tenant = config.tenants.get(tenantId);
      if (!tenant) throw new Error(`unknown tenant ${tenantId}`);
      return { tenantId, limit: tenant.burst, ...take(bucketFor(tenant), now(), cost) };
    },
    reset(tenantId) {
      buckets.delete(tenantId);
    },
  };
}
