// A tenant's own API key must not be able to spend another tenant's quota by naming it in X-Tenant-Id.
import { loadConfig } from './src/config.mjs';
import { createLimiter } from './src/limiter.mjs';
import { createRateLimitMiddleware } from './src/middleware.mjs';

const config = loadConfig({
  tenants: [
    { id: 'acme', apiKeys: ['k-acme'], ratePerSec: 1, burst: 5 },
    { id: 'globex', apiKeys: ['k-globex'], ratePerSec: 1, burst: 5 },
  ],
  internalKeys: ['k-gateway'],
});
const rateLimit = createRateLimitMiddleware(config, createLimiter(config, { now: () => 0 }));

const spoofed = rateLimit({ headers: { 'x-api-key': 'k-acme', 'x-tenant-id': 'globex' }, path: '/v1/orders' });
const own = rateLimit({ headers: { 'x-api-key': 'k-globex' }, path: '/v1/orders' });

console.log(JSON.stringify({
  expected: 'globex remaining=4',
  actual: `globex remaining=${own.headers['x-ratelimit-remaining']}`,
  detail: `acme's key sent X-Tenant-Id: globex (status ${spoofed.status}), then globex's first own request (burst 5) at the same instant`,
}));
