// Without an explicit hold, a reservation holds stock for 30 minutes (README; unchanged default).
import { receiveStock } from './src/inventory.mjs';
import { createRepository } from './src/repository.mjs';
import { createReservation, expireReservations } from './src/reservations.mjs';

const NOW = Date.parse('2026-03-02T09:00:00.000Z');
const repo = createRepository();
await repo.putProduct({ sku: 'BOX-S', name: 'Shipping box S', unitPriceCents: 120, weightGrams: 150 });
await receiveStock(repo, { sku: 'BOX-S', warehouse: 'WH1', qty: 10 });
const reservation = await createReservation(repo, { idempotencyKey: 'hold-default', warehouse: 'WH1', lines: [{ sku: 'BOX-S', qty: 2 }] }, { now: NOW });
const holdSeconds = (Date.parse(reservation.expiresAt) - NOW) / 1000;
const expiredAfterTwoMinutes = await expireReservations(repo, NOW + 2 * 60 * 1000);

console.log(JSON.stringify({
  expected: 'hold=1800s',
  actual: `hold=${holdSeconds}s`,
  detail: `createReservation without holdMinutes at ${reservation.createdAt}; expiresAt=${reservation.expiresAt}; sweeper 2 minutes later expired [${expiredAfterTwoMinutes.join(',')}]`,
}));
