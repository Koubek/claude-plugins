import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBucket, take } from '../src/bucket.mjs';

test('a new bucket starts full', () => {
  const bucket = createBucket({ ratePerSec: 1, burst: 3 }, 0);
  assert.deepEqual([take(bucket, 0), take(bucket, 0), take(bucket, 0)].map((d) => d.allowed), [true, true, true]);
  assert.equal(take(bucket, 0).allowed, false);
});

test('a denied request reports when to retry', () => {
  const bucket = createBucket({ ratePerSec: 2, burst: 1 }, 0);
  take(bucket, 0);
  assert.deepEqual(take(bucket, 0), { allowed: false, remaining: 0, retryAfterMs: 500 });
});

test('tokens come back over time', () => {
  const bucket = createBucket({ ratePerSec: 2, burst: 2 }, 0);
  take(bucket, 0);
  take(bucket, 0);
  assert.equal(take(bucket, 1000).allowed, true);
  assert.equal(take(bucket, 1000).allowed, true);
  assert.equal(take(bucket, 1000).allowed, false);
});

test('an idle bucket never holds more than burst', () => {
  const bucket = createBucket({ ratePerSec: 5, burst: 4 }, 0);
  take(bucket, 0);
  assert.equal(take(bucket, 60_000).remaining, 3);
});
