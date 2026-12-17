# tenant-ratelimit

Per-tenant rate limiting for the public API. nginx calls this service through `auth_request` for
every API request; a 2xx lets the request through, 401/429 are returned to the client.

```bash
RATELIMIT_CONFIG=config/ratelimit.json npm start   # PORT defaults to 8081
npm test
```

## Config

```json
{
  "defaults": { "ratePerSec": 10, "burst": 10 },
  "internalKeys": ["rk_int_..."],
  "routeCosts": { "/v1/search": 5 },
  "tenants": [
    { "id": "acme", "apiKeys": ["rk_live_..."], "ratePerSec": 50, "burst": 100 },
    { "id": "globex", "apiKeys": ["rk_live_..."] }
  ]
}
```

Each tenant has one token bucket shared by all of its API keys. The bucket holds up to `burst`
whole tokens and earns `ratePerSec` tokens per second; a request costs one token unless its route is
listed in `routeCosts`. Responses carry `X-RateLimit-Limit` and `X-RateLimit-Remaining`; a 429 also
carries `Retry-After` in whole seconds.

The API gateway calls on behalf of tenants with one of the `internalKeys` and the tenant id in
`X-Tenant-Id`; such requests count against that tenant. Internal keys without `X-Tenant-Id` are not
limited.
