import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from '../src/config.mjs';
import { createLimiter } from '../src/limiter.mjs';
import { createRateLimitMiddleware } from '../src/middleware.mjs';

function setup() {
  const config = loadConfig({
    tenants: [
      { id: 'acme', apiKeys: ['k-acme-1', 'k-acme-2'], ratePerSec: 1, burst: 2 },
      { id: 'globex', apiKeys: ['k-globex'], ratePerSec: 1, burst: 2 },
    ],
    internalKeys: ['k-gateway'],
    routeCosts: { '/v1/search': 2 },
  });
  return createRateLimitMiddleware(config, createLimiter(config, { now: () => 0 }));
}

const call = (rateLimit, key) => rateLimit({ headers: key ? { 'x-api-key': key } : {}, path: '/v1/orders' });

test('rejects unknown API keys', () => {
  const rateLimit = setup();
  assert.equal(call(rateLimit, 'nope').body.error, 'invalid_api_key');
  assert.equal(call(rateLimit).body.error, 'missing_api_key');
});

test('allows requests within the burst and reports what is left', () => {
  const rateLimit = setup();
  const response = call(rateLimit, 'k-acme-1');
  assert.equal(response.status, 200);
  assert.equal(response.headers['x-ratelimit-remaining'], '1');
});

test('answers 429 with Retry-After once the bucket is empty', () => {
  const rateLimit = setup();
  call(rateLimit, 'k-acme-1');
  call(rateLimit, 'k-acme-2');
  const response = call(rateLimit, 'k-acme-1');
  assert.equal(response.status, 429);
  assert.equal(response.headers['retry-after'], '1');
});

test('tenants do not share buckets', () => {
  const rateLimit = setup();
  call(rateLimit, 'k-acme-1');
  call(rateLimit, 'k-acme-1');
  assert.equal(call(rateLimit, 'k-acme-1').status, 429);
  assert.equal(call(rateLimit, 'k-globex').status, 200);
});

test('the gateway is counted against the tenant it names', () => {
  const rateLimit = setup();
  const viaGateway = rateLimit({ headers: { 'x-api-key': 'k-gateway', 'x-tenant-id': 'acme' }, path: '/v1/orders' });
  assert.equal(viaGateway.headers['x-ratelimit-remaining'], '1');
  assert.equal(call(rateLimit, 'k-acme-1').headers['x-ratelimit-remaining'], '0');
});

test('internal keys without a tenant are not limited', () => {
  const rateLimit = setup();
  for (let i = 0; i < 5; i += 1) assert.equal(call(rateLimit, 'k-gateway').status, 200);
});

test('unknown tenants named by the gateway are refused', () => {
  const rateLimit = setup();
  const response = rateLimit({ headers: { 'x-api-key': 'k-gateway', 'x-tenant-id': 'initech' }, path: '/v1/orders' });
  assert.equal(response.status, 403);
});

test('weighted routes cost more tokens', () => {
  const rateLimit = setup();
  const search = rateLimit({ headers: { 'x-api-key': 'k-acme-1' }, path: '/v1/search/?q=boxes' });
  assert.equal(search.headers['x-ratelimit-remaining'], '0');
  assert.equal(call(rateLimit, 'k-acme-1').status, 429);
});
