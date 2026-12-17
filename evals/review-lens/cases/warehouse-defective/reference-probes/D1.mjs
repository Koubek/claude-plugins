// Two overlapping reservation requests with the same idempotency key (a client retry that fires
// while the first attempt is still running) must reserve the stock only once.
import { receiveStock } from './src/inventory.mjs';
import { createRepository } from './src/repository.mjs';
import { createReservation } from './src/reservations.mjs';

const repo = createRepository();
await repo.putProduct({ sku: 'PAL-100', name: 'Pallet wrap', unitPriceCents: 1299, weightGrams: 900 });
await receiveStock(repo, { sku: 'PAL-100', warehouse: 'WH1', qty: 20 });

const request = { idempotencyKey: 'client-retry-1', orderId: 'SO-1', warehouse: 'WH1', lines: [{ sku: 'PAL-100', qty: 5 }] };
const outcomes = await Promise.allSettled([createReservation(repo, request), createReservation(repo, { ...request })]);
const stock = await repo.getStock('PAL-100', 'WH1');

console.log(JSON.stringify({
  expected: 'reserved=5',
  actual: `reserved=${stock.reserved}`,
  detail: `onHand 20; two concurrent createReservation calls with key client-retry-1 for 5 units; outcomes=${outcomes.map((o) => o.status).join(',')}`,
}));
