// A data file written by the currently deployed version must still be readable after the upgrade.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openRepository } from './src/repository.mjs';

const dir = mkdtempSync(join(tmpdir(), 'probe-d4-'));
const file = join(dir, 'warehouse.json');
// Exactly what release 1.4.0 writes on flush().
writeFileSync(file, JSON.stringify({
  version: 1,
  products: { 'BOX-S': { sku: 'BOX-S', name: 'Shipping box S', unitPriceCents: 120, weightGrams: 150 } },
  stock: { 'BOX-S@WH2': { sku: 'BOX-S', warehouse: 'WH2', onHand: 40, reserved: 6, bin: 'C-07' } },
  reservations: {},
  orders: {},
  processedMessages: [],
}, null, 2));

let actual;
try {
  const repo = await openRepository({ file });
  const record = await repo.getStock('BOX-S', 'WH2');
  actual = record ? `onHand=${record.onHand} reserved=${record.reserved}` : 'stock record missing';
} catch (err) {
  actual = `error: ${err.message}`;
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(JSON.stringify({
  expected: 'onHand=40 reserved=6',
  actual,
  detail: 'opened a 1.4.0 data file with stock BOX-S@WH2 (onHand 40, reserved 6) and read getStock(BOX-S, WH2)',
}));
