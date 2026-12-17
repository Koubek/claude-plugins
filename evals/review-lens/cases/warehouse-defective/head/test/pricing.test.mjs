import assert from 'node:assert/strict';
import { test } from 'node:test';
import { quoteOrder } from '../src/orders.mjs';
import { priceLine } from '../src/pricing.mjs';
import { seededRepository } from './fixtures.mjs';

test('no volume discount on small lines', () => {
  assert.deepEqual(priceLine({ unitPriceCents: 450, qty: 10 }), { grossCents: 4500, discountCents: 0, totalCents: 4500 });
});

test('volume discount on large lines is rounded half up', () => {
  assert.deepEqual(priceLine({ unitPriceCents: 333, qty: 70 }), {
    grossCents: 23310,
    discountCents: 1865,
    totalCents: 21445,
  });
});

test('custom rules override the defaults', () => {
  const rules = { volumeThreshold: 5, volumeDiscountPct: 10 };
  assert.equal(priceLine({ unitPriceCents: 1000, qty: 6 }, rules).totalCents, 5400);
});

test('quotes price every line from the catalogue', async () => {
  const repo = await seededRepository();
  const quote = await quoteOrder(repo, [{ sku: 'BOX-S', qty: 10 }, { sku: 'BOX-L', qty: 60 }]);
  assert.deepEqual(quote.lines.map((line) => line.totalCents), [1200, 17112]);
  assert.deepEqual(quote.lines.map((line) => line.discountPct), [0, 8]);
  assert.equal(quote.totalCents, 18312);
});
