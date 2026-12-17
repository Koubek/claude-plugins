import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createConsumer } from '../src/consumer.mjs';
import { TransientError } from '../src/errors.mjs';
import { seededRepository } from './fixtures.mjs';

const received = (id, qty = 5) => ({ id, type: 'stock.received', payload: { sku: 'BOX-S', warehouse: 'WH1', qty } });
const noSleep = async () => {};

test('a redelivered message is processed once', async () => {
  const repo = await seededRepository();
  const consume = createConsumer(repo, { sleepFn: noSleep });
  assert.deepEqual(await consume(received('m-1')), { status: 'processed' });
  assert.deepEqual(await consume(received('m-1')), { status: 'duplicate' });
  assert.equal((await repo.getStock('BOX-S', 'WH1')).onHand, 105);
});

test('transient failures are retried', async () => {
  const repo = await seededRepository();
  let failures = 1;
  const flaky = {
    ...repo,
    updateStock(...args) {
      if (failures-- > 0) return Promise.reject(new TransientError('connection reset'));
      return repo.updateStock(...args);
    },
  };
  const consume = createConsumer(flaky, { sleepFn: noSleep });
  assert.deepEqual(await consume(received('m-2')), { status: 'processed' });
  assert.equal((await repo.getStock('BOX-S', 'WH1')).onHand, 105);
});

test('a failed message can be redelivered', async () => {
  const repo = await seededRepository();
  const consume = createConsumer(repo, { sleepFn: noSleep });
  await assert.rejects(consume(received('m-3', -1)));
  assert.deepEqual(await consume(received('m-3', 1)), { status: 'processed' });
});

test('order.placed events go through the order flow', async () => {
  const repo = await seededRepository();
  const consume = createConsumer(repo, { sleepFn: noSleep });
  const message = { id: 'm-5', type: 'order.placed', payload: { orderId: 'WEB-77', warehouse: 'WH1', lines: [{ sku: 'BOX-L', qty: 4 }] } };
  assert.deepEqual(await consume(message), { status: 'processed' });
  const order = await repo.getOrder('WEB-77');
  assert.equal(order.status, 'reserved');
  assert.equal(order.source, 'storefront');
  assert.equal((await repo.getStock('BOX-L', 'WH1')).reserved, 4);
});

test('unknown message types are ignored', async () => {
  const repo = await seededRepository();
  const consume = createConsumer(repo, { sleepFn: noSleep });
  assert.deepEqual(await consume({ id: 'm-4', type: 'price.changed', payload: {} }), { status: 'ignored' });
});
