// A reservation that fails on one line must leave every stock level exactly as it was,
// including stock held by other reservations.
import { receiveStock } from './src/inventory.mjs';
import { createRepository } from './src/repository.mjs';
import { createReservation } from './src/reservations.mjs';

const repo = createRepository();
for (const sku of ['BOX-A', 'BOX-B']) await repo.putProduct({ sku, name: sku, unitPriceCents: 100, weightGrams: 100 });
await receiveStock(repo, { sku: 'BOX-A', warehouse: 'WH1', qty: 10 });
await receiveStock(repo, { sku: 'BOX-B', warehouse: 'WH1', qty: 5 });
await createReservation(repo, { idempotencyKey: 'other-order', warehouse: 'WH1', lines: [{ sku: 'BOX-B', qty: 4 }] });

let error = 'none';
try {
  await createReservation(repo, {
    idempotencyKey: 'failing-order',
    warehouse: 'WH1',
    lines: [{ sku: 'BOX-A', qty: 3 }, { sku: 'BOX-B', qty: 2 }],
  });
} catch (err) {
  error = err.name;
}
const a = await repo.getStock('BOX-A', 'WH1');
const b = await repo.getStock('BOX-B', 'WH1');

console.log(JSON.stringify({
  expected: 'BOX-A reserved=0, BOX-B reserved=4',
  actual: `BOX-A reserved=${a.reserved}, BOX-B reserved=${b.reserved}`,
  detail: `BOX-A onHand 10, BOX-B onHand 5 with 4 held by another reservation; request A x3 + B x2 must fail (error=${error}) and change nothing`,
}));
