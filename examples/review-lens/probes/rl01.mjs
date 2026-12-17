import { createReservation } from './src/reservations.mjs'
import { createRepository } from './src/repository.mjs'
import { receiveStock } from './src/inventory.mjs'

// A reservation without holdMinutes must be held for 30 minutes, as before the change.
const NOW = Date.parse('2026-03-02T09:00:00.000Z')
const repo = createRepository()
await repo.putProduct({ sku: 'BOX-S', name: 'Shipping box S', unitPriceCents: 120, weightGrams: 150 })
await receiveStock(repo, { sku: 'BOX-S', warehouse: 'WH1', qty: 100, bin: 'A-1' })
const r = await createReservation(repo, { idempotencyKey: 'key-0001', warehouse: 'WH1', lines: [{ sku: 'BOX-S', qty: 2 }] }, { now: NOW })
const minutes = (Date.parse(r.expiresAt) - NOW) / 60000
console.log(JSON.stringify({
  expected: 'held for 30 minutes',
  actual: `held for ${minutes} minutes`,
  detail: `createReservation at ${new Date(NOW).toISOString()} without holdMinutes; expiresAt ${r.expiresAt}.`,
  controls: [{ name: 'the reservation holds the stock', expected: 'active', actual: r.status }],
}))
