import assert from 'node:assert/strict';
import { test } from 'node:test';
import { InsufficientStockError, ValidationError } from '../src/errors.mjs';
import { createReservation, expireReservations, releaseReservation } from '../src/reservations.mjs';
import { NOW, seededRepository } from './fixtures.mjs';

const request = (overrides = {}) => ({
  idempotencyKey: 'res-0001',
  orderId: 'SO-1001',
  warehouse: 'WH1',
  lines: [{ sku: 'BOX-S', qty: 10 }, { sku: 'TAPE-50', qty: 2 }],
  ...overrides,
});

const reservedOf = async (repo, sku) => (await repo.getStock(sku, 'WH1')).reserved;

test('reserves every line and records the reservation', async () => {
  const repo = await seededRepository();
  const reservation = await createReservation(repo, request(), { now: NOW });
  assert.equal(reservation.status, 'active');
  assert.equal(reservation.createdAt, '2026-03-02T09:00:00.000Z');
  assert.equal(await reservedOf(repo, 'BOX-S'), 10);
  assert.equal(await reservedOf(repo, 'TAPE-50'), 2);
});

test('replaying an idempotency key returns the original reservation', async () => {
  const repo = await seededRepository();
  const first = await createReservation(repo, request(), { now: NOW });
  const second = await createReservation(repo, request(), { now: NOW + 5_000 });
  assert.deepEqual(second, first);
  assert.equal(await reservedOf(repo, 'BOX-S'), 10);
});

test('holds nothing when one line cannot be reserved', async () => {
  const repo = await seededRepository();
  const lines = [{ sku: 'BOX-S', qty: 10 }, { sku: 'TAPE-50', qty: 11 }];
  await assert.rejects(createReservation(repo, request({ lines }), { now: NOW }), InsufficientStockError);
  assert.equal(await reservedOf(repo, 'BOX-S'), 0);
  assert.equal(await reservedOf(repo, 'TAPE-50'), 0);
  assert.equal(await repo.getReservation('res-0001'), undefined);
});

test('repeated SKUs are merged into one line', async () => {
  const repo = await seededRepository();
  const lines = [{ sku: 'BOX-S', qty: 4 }, { sku: 'BOX-S', qty: 6 }];
  const reservation = await createReservation(repo, request({ lines }), { now: NOW });
  assert.deepEqual(reservation.lines, [{ sku: 'BOX-S', qty: 10 }]);
});

test('rejects malformed requests', async () => {
  const repo = await seededRepository();
  await assert.rejects(createReservation(repo, request({ lines: [] })), ValidationError);
  await assert.rejects(createReservation(repo, request({ warehouse: 'north' })), ValidationError);
});

test('rejects unknown SKUs before touching stock', async () => {
  const repo = await seededRepository();
  const lines = [{ sku: 'BOX-S', qty: 1 }, { sku: 'CRATE-9', qty: 1 }];
  await assert.rejects(createReservation(repo, request({ lines }), { now: NOW }), /unknown sku: CRATE-9/);
  assert.equal(await reservedOf(repo, 'BOX-S'), 0);
});

test('hold time must be between 1 and 240 minutes', async () => {
  const repo = await seededRepository();
  await assert.rejects(createReservation(repo, request({ holdMinutes: 0 })), ValidationError);
  await assert.rejects(createReservation(repo, request({ holdMinutes: 241 })), ValidationError);
  await assert.rejects(createReservation(repo, request({ lines: [{ sku: 'BOX-S', qty: 1.5 }] })), ValidationError);
});

test('releasing returns the stock once', async () => {
  const repo = await seededRepository();
  await createReservation(repo, request(), { now: NOW });
  await releaseReservation(repo, 'res-0001', { now: NOW });
  const again = await releaseReservation(repo, 'res-0001', { now: NOW });
  assert.equal(again.status, 'released');
  assert.equal(await reservedOf(repo, 'BOX-S'), 0);
});

test('the sweeper releases expired reservations', async () => {
  const repo = await seededRepository();
  await createReservation(repo, request(), { now: NOW });
  assert.deepEqual(await expireReservations(repo, NOW + 2 * 60 * 60 * 1000), ['res-0001']);
  assert.equal((await repo.getReservation('res-0001')).status, 'expired');
  assert.equal(await reservedOf(repo, 'BOX-S'), 0);
});
