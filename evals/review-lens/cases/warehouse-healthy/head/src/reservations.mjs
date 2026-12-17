import { config } from './config.mjs';
import { NotFoundError, ValidationError } from './errors.mjs';
import { releaseStock, reserveStock, shipStock } from './inventory.mjs';
import { expiryFrom, isExpired, toIso } from './time.mjs';
import { validateHoldMinutes, validateIdempotencyKey, validateLines, validateWarehouse } from './validation.mjs';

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
    holdMinutes: validateHoldMinutes(input?.holdMinutes ?? config.defaultHoldMinutes),
  };
}

async function assertKnownSkus(repo, lines) {
  const unknown = [];
  for (const { sku } of lines) {
    if (!(await repo.getProduct(sku))) unknown.push(sku);
  }
  if (unknown.length > 0) {
    throw new ValidationError(`unknown sku: ${unknown.join(', ')}`, { field: 'lines', value: unknown });
  }
}

/**
 * Reserves every line of the request or none of them. Requests sharing an idempotency key
 * resolve to the reservation created by the first one; `replayed` tells the two cases apart.
 */
export function reserveOrder(repo, input, { now = Date.now() } = {}) {
  let request;
  try {
    request = normalizeRequest(input);
  } catch (err) {
    return Promise.reject(err);
  }
  const inFlight = inFlightFor(repo);
  const pending = inFlight.get(request.idempotencyKey);
  if (pending) return pending;
  const promise = assertKnownSkus(repo, request.lines)
    .then(() => reserve(repo, request, now))
    .finally(() => inFlight.delete(request.idempotencyKey));
  inFlight.set(request.idempotencyKey, promise);
  return promise;
}

/** v1 entry point, kept for existing clients. */
export async function createReservation(repo, input, options) {
  const { reservation } = await reserveOrder(repo, input, options);
  return reservation;
}

async function reserve(repo, request, now) {
  const existing = await repo.getReservation(request.idempotencyKey);
  if (existing) return { reservation: existing, replayed: true };

  const { warehouse } = request;
  const outcomes = await Promise.allSettled(request.lines.map((line) => reserveStock(repo, { ...line, warehouse })));
  const failure = outcomes.find((outcome) => outcome.status === 'rejected');
  if (failure) {
    const held = request.lines.filter((_, i) => outcomes[i].status === 'fulfilled');
    await Promise.all(held.map((line) => releaseStock(repo, { ...line, warehouse })));
    throw failure.reason;
  }

  const reservation = {
    key: request.idempotencyKey,
    orderId: request.orderId,
    warehouse,
    lines: request.lines,
    status: 'active',
    createdAt: toIso(now),
    expiresAt: toIso(expiryFrom(now, request.holdMinutes * 60)),
  };
  await repo.putReservation(reservation);
  return { reservation, replayed: false };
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
