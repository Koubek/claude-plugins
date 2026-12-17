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
  });
  return createRateLimitMiddleware(config, createLimiter(config, { now: () => 0 }));
}

const call = (rateLimit, key) => rateLimit({ headers: key ? { 'x-api-key': key } : {}, path: '/v1/orders' });

test('rejects unknown API keys', () => {
  const rateLimit = setup();
  assert.equal(call(rateLimit, 'nope').status, 401);
  assert.equal(call(rateLimit).status, 401);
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
