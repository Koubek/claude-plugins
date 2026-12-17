import { InsufficientStockError, NotFoundError, ValidationError } from './errors.mjs';
import { importOrders } from './import.mjs';
import { available } from './inventory.mjs';
import { cancelOrder, quoteOrder } from './orders.mjs';
import { buildPickList, confirmPicked } from './picklist.mjs';
import { createReservation, releaseReservation, reserveOrder } from './reservations.mjs';
import { validateSku, validateWarehouse } from './validation.mjs';

const json = (status, body) => ({ status, body });

function reservationV1({ key, orderId, warehouse, lines, status, expiresAt }) {
  return { key, orderId, warehouse, lines, status, expiresAt };
}

function reservationV2({ key, orderId, warehouse, lines, status, expiresAt }) {
  return { key, orderId, warehouse, status, expiresAt, items: lines.map(({ sku, qty }) => ({ sku, quantity: qty })) };
}

function fromV2Request(body) {
  const items = body?.items;
  return {
    idempotencyKey: body?.idempotencyKey,
    orderId: body?.orderId,
    warehouse: body?.warehouse,
    holdMinutes: body?.holdMinutes,
    lines: Array.isArray(items) ? items.map((item) => ({ sku: item?.sku, qty: item?.quantity })) : items,
  };
}

function toErrorResponse(err) {
  if (err instanceof ValidationError) {
    return json(422, { error: 'validation_failed', message: err.message, details: err.details });
  }
  if (err instanceof NotFoundError) return json(404, { error: 'not_found', message: err.message });
  if (err instanceof InsufficientStockError) {
    return json(409, { error: 'insufficient_stock', sku: err.sku, warehouse: err.warehouse, available: err.available });
  }
  return json(500, { error: 'internal_error' });
}

/** Transport-agnostic request handler: `{ method, path, body }` in, `{ status, body }` out. */
export function createHandler(repo, { clock = () => Date.now(), log = () => {} } = {}) {
  const routes = [
    ['GET', /^\/stock\/([^/]+)\/([^/]+)$/, async ([warehouse, sku]) => {
      const record = await repo.getStock(validateSku(sku), validateWarehouse(warehouse));
      if (!record) throw new NotFoundError(`no stock record for ${sku} in ${warehouse}`);
      return json(200, { ...record, available: available(record) });
    }],
    ['POST', /^\/quotes$/, async (_, body) => json(200, await quoteOrder(repo, body?.lines))],
    ['POST', /^\/reservations$/, async (_, body) => {
      const reservation = await createReservation(repo, body, { now: clock() });
      return json(201, reservationV1(reservation));
    }],
    ['POST', /^\/v2\/reservations$/, async (_, body) => {
      const { reservation, replayed } = await reserveOrder(repo, fromV2Request(body), { now: clock() });
      return json(replayed ? 200 : 201, { reservation: reservationV2(reservation), replayed });
    }],
    ['GET', /^\/v2\/stock\/([^/]+)$/, async ([warehouse]) => {
      const records = await repo.listStock(validateWarehouse(warehouse));
      return json(200, { warehouse, items: records.map((record) => ({ ...record, available: available(record) })) });
    }],
    ['DELETE', /^\/reservations\/([^/]+)$/, async ([key]) => {
      return json(200, reservationV1(await releaseReservation(repo, key, { now: clock() })));
    }],
    ['POST', /^\/orders\/import$/, async (_, body) => json(200, await importOrders(repo, body?.csv ?? '', { now: clock() }))],
    ['POST', /^\/orders\/([^/]+)\/cancel$/, async ([orderId]) => json(200, await cancelOrder(repo, orderId, { now: clock() }))],
    ['GET', /^\/picklists\/([^/]+)$/, async ([warehouse]) => json(200, await buildPickList(repo, warehouse, { now: clock() }))],
    ['POST', /^\/picklists\/confirm$/, async (_, body) => {
      return json(200, await confirmPicked(repo, body?.reservations, { now: clock() }));
    }],
  ];

  return async function handle({ method, path, body }) {
    for (const [routeMethod, pattern, action] of routes) {
      const match = routeMethod === method ? pattern.exec(path) : null;
      if (!match) continue;
      try {
        const response = await action(match.slice(1).map(decodeURIComponent), body);
        await repo.flush();
        return response;
      } catch (err) {
        const response = toErrorResponse(err);
        if (response.status === 500) log('error', err);
        return response;
      }
    }
    return json(404, { error: 'not_found' });
  };
}
