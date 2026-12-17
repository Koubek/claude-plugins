import { config } from './config.mjs';
import { NotFoundError } from './errors.mjs';
import { releaseStock, reserveStock, shipStock } from './inventory.mjs';
import { expiryFrom, isExpired, toIso } from './time.mjs';
import { validateIdempotencyKey, validateLines, validateWarehouse } from './validation.mjs';

const inFlightByRepo = new WeakMap();

function inFlightFor(repo) {
  let inFlight = inFlightByRepo.get(repo);
  if (!inFlight) {
    inFlight = new Map();
    inFlightByRepo.set(repo, inFlight);
  }
  return inFlight;
}

function normalizeRequest(input) {
  return {
    idempotencyKey: validateIdempotencyKey(input?.idempotencyKey),
    orderId: input?.orderId ?? null,
    warehouse: validateWarehouse(input?.warehouse),
    lines: validateLines(input?.lines),
  };
}

/**
 * Reserves every line of the request or none of them. Requests sharing an idempotency key
 * resolve to the reservation created by the first one.
 */
export function createReservation(repo, input, { now = Date.now() } = {}) {
  let request;
  try {
    request = normalizeRequest(input);
  } catch (err) {
    return Promise.reject(err);
  }
  const inFlight = inFlightFor(repo);
  const pending = inFlight.get(request.idempotencyKey);
  if (pending) return pending;
  const promise = reserve(repo, request, now).finally(() => inFlight.delete(request.idempotencyKey));
  inFlight.set(request.idempotencyKey, promise);
  return promise;
}

async function reserve(repo, request, now) {
  const existing = await repo.getReservation(request.idempotencyKey);
  if (existing) return existing;

  const { warehouse } = request;
  const held = [];
  try {
    for (const line of request.lines) {
      await reserveStock(repo, { ...line, warehouse });
      held.push(line);
    }
  } catch (err) {
    for (const line of held) await releaseStock(repo, { ...line, warehouse });
    throw err;
  }

  const reservation = {
    key: request.idempotencyKey,
    orderId: request.orderId,
    warehouse,
    lines: request.lines,
    status: 'active',
    createdAt: toIso(now),
    expiresAt: toIso(expiryFrom(now, config.reservationTtlSeconds)),
  };
  await repo.putReservation(reservation);
  return reservation;
}

async function close(repo, key, status, stockOperation, now) {
  let closed = false;
  const reservation = await repo.updateReservation(key, (record) => {
    if (record.status !== 'active') return;
    record.status = status;
    record.closedAt = toIso(now);
    closed = true;
  });
  if (!reservation) throw new NotFoundError(`reservation ${key} not found`);
  if (closed) {
    for (const line of reservation.lines) await stockOperation(repo, { ...line, warehouse: reservation.warehouse });
  }
  return reservation;
}

export function releaseReservation(repo, key, { reason = 'released', now = Date.now() } = {}) {
  return close(repo, key, reason, releaseStock, now);
}

export function fulfilReservation(repo, key, { now = Date.now() } = {}) {
  return close(repo, key, 'fulfilled', shipStock, now);
}

export async function expireReservations(repo, now = Date.now()) {
  const expired = [];
  for (const reservation of await repo.listReservations({ status: 'active' })) {
    if (!isExpired(reservation.expiresAt, now)) continue;
    await releaseReservation(repo, reservation.key, { reason: 'expired', now });
    expired.push(reservation.key);
  }
  return expired;
}
