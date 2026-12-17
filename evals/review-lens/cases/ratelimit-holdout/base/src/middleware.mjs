/** Maps an incoming request (`{ headers, path }`, lower-case header names) to a rate-limit response. */
export function createRateLimitMiddleware(config, limiter) {
  return function rateLimit(req) {
    const apiKey = req.headers['x-api-key'];
    const tenantId = apiKey ? config.keyIndex.get(apiKey) : undefined;
    if (!tenantId) return { status: 401, headers: {}, body: { error: 'invalid_api_key' } };

    const decision = limiter.check(tenantId);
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
