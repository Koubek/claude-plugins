const routeOf = (path = '/') => path.split('?')[0].replace(/\/+$/, '') || '/';

/** Maps an incoming request (`{ headers, path }`, lower-case header names) to a rate-limit response. */
export function createRateLimitMiddleware(config, limiter) {
  function identify(headers) {
    const apiKey = headers['x-api-key'];
    if (!apiKey) return { error: 'missing_api_key' };
    const internal = config.internalKeys.has(apiKey);
    if (!internal && !config.keyIndex.has(apiKey)) return { error: 'invalid_api_key' };
    return { internal, tenantId: headers['x-tenant-id'] ?? config.keyIndex.get(apiKey) };
  }

  return function rateLimit(req) {
    const { error, internal, tenantId } = identify(req.headers);
    if (error) return { status: 401, headers: {}, body: { error } };
    // Health checks and batch jobs authenticate with an internal key and act for no tenant.
    if (internal && !tenantId) return { status: 200, headers: {} };
    if (!config.tenants.has(tenantId)) return { status: 403, headers: {}, body: { error: 'unknown_tenant' } };

    const decision = limiter.check(tenantId, config.routeCosts[routeOf(req.path)] ?? 1);
    const headers = {
      'x-ratelimit-limit': String(decision.limit),
      'x-ratelimit-remaining': String(decision.remaining),
    };
    if (!decision.allowed) {
      headers['retry-after'] = String(Math.ceil(decision.retryAfterMs / 1000));
      return { status: 429, headers, body: { error: 'rate_limited' } };
    }
    return { status: 200, headers };
  };
}
