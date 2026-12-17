// The volume discount applies to a line with 50 or more units of its SKU (README, unchanged rule).
import { createRepository } from './src/repository.mjs';
import { quoteOrder } from './src/orders.mjs';

const repo = createRepository();
await repo.putProduct({ sku: 'BOX-S', name: 'Shipping box S', unitPriceCents: 1000, weightGrams: 150 });
const quote = await quoteOrder(repo, [{ sku: 'BOX-S', qty: 50 }]);
const [line] = quote.lines;

console.log(JSON.stringify({
  expected: 'volume discount applied at 50 units',
  actual: line.discountCents > 0 ? 'volume discount applied at 50 units' : 'no volume discount at 50 units',
  detail: `quoteOrder with default rules, 50 x 1000 cents: discountCents=${line.discountCents}, totalCents=${quote.totalCents}`,
}));
