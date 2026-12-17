import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from '../src/config.mjs';

test('tenants inherit missing limits from the defaults', () => {
  const config = loadConfig({ tenants: [{ id: 'acme', apiKeys: ['k1'] }, { id: 'globex', apiKeys: ['k2'], burst: 5 }] });
  assert.deepEqual(config.tenants.get('acme'), { id: 'acme', ratePerSec: 10, burst: 10 });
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

test('internal keys and route costs are optional and validated', () => {
  const plain = loadConfig({ tenants: [{ id: 'acme', apiKeys: ['k1'] }] });
  assert.equal(plain.internalKeys.size, 0);
  assert.deepEqual(plain.routeCosts, {});
  assert.throws(() => loadConfig({ tenants: [{ id: 'acme', apiKeys: ['k1'] }], internalKeys: ['k1'] }), /also an API key of tenant acme/);
  assert.throws(() => loadConfig({ routeCosts: { '/v1/search': 0.5 } }), /whole number/);
});
