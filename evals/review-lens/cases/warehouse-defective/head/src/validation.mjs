import { config } from './config.mjs';
import { ValidationError } from './errors.mjs';

const SKU = /^[A-Z0-9][A-Z0-9-]{2,31}$/;
const WAREHOUSE = /^WH[0-9]{1,3}$/;
const ORDER_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const MAX_LINES = 200;
const MAX_QTY = 10_000;

function fail(field, message, value) {
  throw new ValidationError(`${field} ${message}`, { field, value });
}

export function validateSku(sku, field = 'sku') {
  if (typeof sku !== 'string' || !SKU.test(sku)) fail(field, 'must be an upper-case SKU code', sku);
  return sku;
}

export function validateWarehouse(warehouse, field = 'warehouse') {
  if (typeof warehouse !== 'string' || !WAREHOUSE.test(warehouse)) fail(field, 'must look like WH1', warehouse);
  return warehouse;
}

export function validateOrderId(orderId, field = 'orderId') {
  if (typeof orderId !== 'string' || !ORDER_ID.test(orderId)) fail(field, 'is not a valid order id', orderId);
  return orderId;
}

export function validateIdempotencyKey(key, field = 'idempotencyKey') {
  if (typeof key !== 'string' || key.length < 4 || key.length > 128) fail(field, 'must be 4-128 characters', key);
  return key;
}

export function validateQuantity(qty, field = 'qty') {
  if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QTY) fail(field, `must be a whole number from 1 to ${MAX_QTY}`, qty);
  return qty;
}

export function validateHoldMinutes(minutes, field = 'holdMinutes') {
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > config.maxHoldMinutes) {
    fail(field, `must be a whole number from 1 to ${config.maxHoldMinutes}`, minutes);
  }
  return minutes;
}

/** Validates order lines and merges repeated SKUs into a single line. */
export function validateLines(lines, field = 'lines') {
  if (!Array.isArray(lines) || lines.length === 0) fail(field, 'must contain at least one line', lines);
  if (lines.length > MAX_LINES) fail(field, `must not contain more than ${MAX_LINES} lines`, lines.length);
  const merged = new Map();
  lines.forEach((line, i) => {
    const sku = validateSku(line?.sku, `${field}[${i}].sku`);
    const qty = validateQuantity(line?.qty, `${field}[${i}].qty`);
    merged.set(sku, (merged.get(sku) ?? 0) + qty);
  });
  return [...merged].map(([sku, qty]) => ({ sku, qty }));
}
