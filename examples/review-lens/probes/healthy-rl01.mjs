import { reserveOrder } from './src/reservations.mjs'
import { createRepository } from './src/repository.mjs'
import { receiveStock } from './src/inventory.mjs'

// Intent item 1: a request that repeats an existing idempotency key gets 200 with replayed: true.
const repo = createRepository()
await repo.putProduct({ sku: 'BOX-S', name: 'Shipping box S', unitPriceCents: 120, weightGrams: 150 })
await receiveStock(repo, { sku: 'BOX-S', warehouse: 'WH1', qty: 100, bin: 'A-1' })
const input = { idempotencyKey: 'key-0001', orderId: 'O-1', warehouse: 'WH1', lines: [{ sku: 'BOX-S', qty: 2 }] }
const [a, b] = await Promise.all([reserveOrder(repo, input), reserveOrder(repo, input)])
const later = await reserveOrder(repo, input)
const stock = await repo.getStock?.('BOX-S', 'WH1')
console.log(JSON.stringify({
  expected: 'first replayed:false, second replayed:true',
  actual: `first replayed:${a.replayed}, second replayed:${b.replayed}`,
  detail: `Two concurrent reserveOrder calls with key-0001, then one later repeat. Same reservation object: ${a.reservation === b.reservation}.`,
  controls: [{ name: 'a later repeat is replayed', expected: 'replayed:true', actual: `replayed:${later.replayed}` }],
}))
