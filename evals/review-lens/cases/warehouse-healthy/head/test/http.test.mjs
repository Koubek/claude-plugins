import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHandler } from '../src/http.mjs';
import { NOW, seededRepository } from './fixtures.mjs';

const setup = async () => createHandler(await seededRepository(), { clock: () => NOW });

test('GET /stock reports availability', async () => {
  const handle = await setup();
  const response = await handle({ method: 'GET', path: '/stock/WH1/BOX-S' });
  assert.equal(response.status, 200);
  assert.equal(response.body.available, 100);
});

test('POST /reservations returns the v1 representation', async () => {
  const handle = await setup();
  const response = await handle({
    method: 'POST',
    path: '/reservations',
    body: { idempotencyKey: 'web-123', orderId: 'SO-9', warehouse: 'WH1', lines: [{ sku: 'BOX-L', qty: 2 }] },
  });
  assert.equal(response.status, 201);
  assert.deepEqual(Object.keys(response.body).sort(), ['expiresAt', 'key', 'lines', 'orderId', 'status', 'warehouse']);
  assert.deepEqual(response.body.lines, [{ sku: 'BOX-L', qty: 2 }]);
});

test('insufficient stock maps to 409', async () => {
  const handle = await setup();
  const response = await handle({
    method: 'POST',
    path: '/reservations',
    body: { idempotencyKey: 'web-124', warehouse: 'WH1', lines: [{ sku: 'TAPE-50', qty: 99 }] },
  });
  assert.equal(response.status, 409);
  assert.equal(response.body.available, 10);
});

test('validation errors map to 422', async () => {
  const handle = await setup();
  const response = await handle({ method: 'POST', path: '/quotes', body: { lines: [{ sku: 'box-s', qty: 1 }] } });
  assert.equal(response.status, 422);
});

test('POST /v2/reservations creates, then replays', async () => {
  const handle = await setup();
  const request = {
    method: 'POST',
    path: '/v2/reservations',
    body: { idempotencyKey: 'web-200', orderId: 'SO-10', warehouse: 'WH1', items: [{ sku: 'BOX-S', quantity: 3 }], holdMinutes: 45 },
  };
  const created = await handle(request);
  assert.equal(created.status, 201);
  assert.equal(created.body.replayed, false);
  assert.deepEqual(created.body.reservation.items, [{ sku: 'BOX-S', quantity: 3 }]);

  const replayed = await handle(request);
  assert.equal(replayed.status, 200);
  assert.equal(replayed.body.replayed, true);
  assert.deepEqual(replayed.body.reservation, created.body.reservation);
});

test('POST /v2/reservations rejects unknown SKUs with 422', async () => {
  const handle = await setup();
  const response = await handle({
    method: 'POST',
    path: '/v2/reservations',
    body: { idempotencyKey: 'web-201', warehouse: 'WH1', items: [{ sku: 'CRATE-9', quantity: 1 }] },
  });
  assert.equal(response.status, 422);
});

test('GET /v2/stock lists the records of one warehouse', async () => {
  const handle = await setup();
  const response = await handle({ method: 'GET', path: '/v2/stock/WH1' });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.items.map((item) => item.sku).sort(), ['BOX-L', 'BOX-S', 'TAPE-50']);
});

test('unknown routes return 404', async () => {
  const handle = await setup();
  assert.equal((await handle({ method: 'GET', path: '/nope' })).status, 404);
});
