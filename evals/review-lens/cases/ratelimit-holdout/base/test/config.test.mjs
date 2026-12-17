import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from '../src/config.mjs';

test('tenants inherit missing limits from the defaults', () => {
  const config = loadConfig({ tenants: [{ id: 'acme', apiKeys: ['k1'] }, { id: 'globex', apiKeys: ['k2'], burst: 5 }] });
  assert.deepEqual(config.tenants.get('acme'), { id: 'acme', ratePerSec: 10, burst: 20 });
  assert.equal(config.tenants.get('globex').burst, 5);
  assert.equal(config.keyIndex.get('k2'), 'globex');
});

test('an API key can belong to one tenant only', () => {
  assert.throws(
    () => loadConfig({ tenants: [{ id: 'acme', apiKeys: ['k1'] }, { id: 'globex', apiKeys: ['k1'] }] }),
    /already used by acme/,
  );
});

test('limits must be positive numbers', () => {
  assert.throws(() => loadConfig({ tenants: [{ id: 'acme', ratePerSec: 0 }] }), /ratePerSec must be a positive number/);
});
