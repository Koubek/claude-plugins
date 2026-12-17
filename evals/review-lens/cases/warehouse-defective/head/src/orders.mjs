import { InsufficientStockError, NotFoundError } from './errors.mjs';
import { DEFAULT_RULES, priceLine, sumTotals, volumeDiscountPct } from './pricing.mjs';
import { createReservation, releaseReservation } from './reservations.mjs';
import { toIso } from './time.mjs';
import { validateLines, validateOrderId, validateWarehouse } from './validation.mjs';

export async function quoteOrder(repo, rawLines, { rules = DEFAULT_RULES } = {}) {
  const lines = validateLines(rawLines);
  const priced = [];
  for (const { sku, qty } of lines) {
    const product = await repo.getProduct(sku);
    if (!product) throw new NotFoundError(`unknown sku ${sku}`);
    const { unitPriceCents } = product;
    priced.push({
      sku,
      qty,
      unitPriceCents,
      discountPct: volumeDiscountPct(qty, rules),
      ...priceLine({ unitPriceCents, qty }, rules),
    });
  }
  return { lines: priced, totalCents: sumTotals(priced) };
}

/**
 * Prices the order and reserves its stock. Orders that cannot be fully reserved are stored as
 * rejected so the import report and the storefront can show why.
 */
export async function placeOrder(repo, input, { now = Date.now(), rules } = {}) {
  const orderId = validateOrderId(input?.orderId);
  const warehouse = validateWarehouse(input?.warehouse);
  const quote = await quoteOrder(repo, input.lines, { rules });
  const order = {
    id: orderId,
    warehouse,
    source: input.source ?? 'api',
    lines: quote.lines,
    totalCents: quote.totalCents,
    createdAt: toIso(now),
  };
  try {
    const reservation = await createReservation(
      repo,
      { idempotencyKey: `order:${orderId}`, orderId, warehouse, lines: quote.lines.map(({ sku, qty }) => ({ sku, qty })) },
      { now },
    );
    order.status = 'reserved';
    order.reservationKey = reservation.key;
  } catch (err) {
    if (!(err instanceof InsufficientStockError)) throw err;
    order.status = 'rejected';
    order.reason = err.message;
  }
  await repo.putOrder(order);
  return order;
}

export async function cancelOrder(repo, orderId, { now = Date.now() } = {}) {
  const order = await repo.getOrder(orderId);
  if (!order) throw new NotFoundError(`order ${orderId} not found`);
  if (order.status !== 'reserved') return order;
  await releaseReservation(repo, order.reservationKey, { reason: 'cancelled', now });
  const cancelled = { ...order, status: 'cancelled' };
  await repo.putOrder(cancelled);
  return cancelled;
}
