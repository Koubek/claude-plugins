import { InsufficientStockError, ValidationError } from './errors.mjs';

export function available(record) {
  return record ? record.onHand - record.reserved : 0;
}

export function reserveStock(repo, { sku, warehouse, qty }) {
  return repo.updateStock(sku, warehouse, (record) => {
    const free = available(record);
    if (free < qty) throw new InsufficientStockError(sku, warehouse, qty, free);
    record.reserved += qty;
  });
}

export function releaseStock(repo, { sku, warehouse, qty }) {
  return repo.updateStock(sku, warehouse, (record) => {
    record.reserved = Math.max(0, record.reserved - qty);
  });
}

export function receiveStock(repo, { sku, warehouse, qty, bin = null }) {
  if (!Number.isInteger(qty) || qty <= 0) {
    return Promise.reject(new ValidationError('qty must be a positive whole number', { field: 'qty', value: qty }));
  }
  return repo.updateStock(sku, warehouse, (record) => {
    record.onHand += qty;
    if (bin) record.bin = bin;
  });
}

/** Picked goods leave the building: on-hand and reserved both go down. */
export function shipStock(repo, { sku, warehouse, qty }) {
  return repo.updateStock(sku, warehouse, (record) => {
    if (record.reserved < qty || record.onHand < qty) {
      throw new InsufficientStockError(sku, warehouse, qty, Math.min(record.reserved, record.onHand));
    }
    record.onHand -= qty;
    record.reserved -= qty;
  });
}
