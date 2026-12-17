import { ValidationError } from './errors.mjs';
import { fulfilReservation } from './reservations.mjs';
import { toIso } from './time.mjs';
import { validateWarehouse } from './validation.mjs';

/** Aggregates the active reservations of one warehouse into pick lines, in bin order. */
export async function buildPickList(repo, warehouseInput, { now = Date.now() } = {}) {
  const warehouse = validateWarehouse(warehouseInput);
  const reservations = await repo.listReservations({ status: 'active', warehouse });
  const bySku = new Map();
  for (const reservation of reservations) {
    for (const { sku, qty } of reservation.lines) {
      const entry = bySku.get(sku) ?? { sku, qty: 0, reservations: [] };
      entry.qty += qty;
      entry.reservations.push(reservation.key);
      bySku.set(sku, entry);
    }
  }
  const bins = new Map((await repo.listStock(warehouse)).map((record) => [record.sku, record.bin]));
  const lines = [...bySku.values()].map((entry) => ({ ...entry, bin: bins.get(entry.sku) ?? 'UNASSIGNED' }));
  lines.sort((a, b) => a.bin.localeCompare(b.bin) || a.sku.localeCompare(b.sku));
  return { warehouse, generatedAt: toIso(now), lines };
}

/** Called by the handheld scanners once the reserved goods are packed. */
export async function confirmPicked(repo, reservationKeys, { now = Date.now() } = {}) {
  if (!Array.isArray(reservationKeys) || reservationKeys.length === 0) {
    throw new ValidationError('reservations must be a non-empty list', { field: 'reservations' });
  }
  const results = [];
  for (const key of reservationKeys) results.push(await fulfilReservation(repo, key, { now }));
  return results;
}
