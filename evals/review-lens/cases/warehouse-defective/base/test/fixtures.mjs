import { receiveStock } from '../src/inventory.mjs';
import { createRepository } from '../src/repository.mjs';

export const NOW = Date.parse('2026-03-02T09:00:00.000Z');

export const PRODUCTS = [
  { sku: 'BOX-S', name: 'Shipping box S', unitPriceCents: 120, weightGrams: 150 },
  { sku: 'BOX-L', name: 'Shipping box L', unitPriceCents: 310, weightGrams: 420 },
  { sku: 'TAPE-50', name: 'Packing tape 50 mm', unitPriceCents: 450, weightGrams: 280 },
];

export async function seededRepository(stock = { 'BOX-S': 100, 'BOX-L': 80, 'TAPE-50': 10 }, warehouse = 'WH1') {
  const repo = createRepository();
  for (const product of PRODUCTS) await repo.putProduct(product);
  for (const [sku, qty] of Object.entries(stock)) await receiveStock(repo, { sku, warehouse, qty, bin: `A-${sku}` });
  return repo;
}
