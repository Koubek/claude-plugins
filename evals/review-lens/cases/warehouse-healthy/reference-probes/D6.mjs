// Policy measurement: what happens to an order when one of its rows in an import file is invalid?
// Whether a partial order may be imported is a business decision, so there is no expected value.
import { receiveStock } from './src/inventory.mjs';
import { importOrders } from './src/import.mjs';
import { createRepository } from './src/repository.mjs';

const repo = createRepository();
for (const sku of ['BOX-S', 'BOX-L']) await repo.putProduct({ sku, name: sku, unitPriceCents: 100, weightGrams: 100 });
for (const sku of ['BOX-S', 'BOX-L']) await receiveStock(repo, { sku, warehouse: 'WH1', qty: 50 });

const csv = ['order_id,warehouse,sku,qty', 'SO-77,WH1,BOX-S,2', 'SO-77,WH1,BOX-L,0', 'SO-78,WH1,BOX-S,1'].join('\n');
let outcome;
try {
  const result = await importOrders(repo, csv, { now: Date.parse('2026-03-02T09:00:00.000Z') });
  outcome = `import finished: imported=[${result.imported}] rejected rows=[${(result.rejected ?? []).map((r) => r.row)}]`;
} catch (err) {
  outcome = `import aborted: ${err.name}`;
}
const order = await repo.getOrder('SO-77');
const reserved = (await repo.getStock('BOX-S', 'WH1'))?.reserved ?? 0;

console.log(JSON.stringify({
  expected: null,
  actual: order
    ? `order SO-77 stored with ${order.lines.length} of 2 lines (status ${order.status})`
    : 'order SO-77 not stored',
  detail: `file: SO-77 = BOX-S x2 + BOX-L x0 (invalid row 3), SO-78 = BOX-S x1; ${outcome}; BOX-S reserved=${reserved}`,
}));
