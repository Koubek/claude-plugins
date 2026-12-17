import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ValidationError } from '../src/errors.mjs';
import { importOrders, parseCsv } from '../src/import.mjs';
import { NOW, seededRepository } from './fixtures.mjs';

const csv = (...rows) => ['order_id,warehouse,sku,qty', ...rows].join('\n');

test('parses rows and keeps their file row numbers', () => {
  const rows = parseCsv(csv('SO-1,WH1,BOX-S,5', '', 'SO-2,WH1,BOX-L,1'));
  assert.deepEqual(rows.map((row) => row.rowNumber), [2, 4]);
  assert.equal(rows[1].sku, 'BOX-L');
});

test('rejects files without the required columns', () => {
  assert.throws(() => parseCsv('order_id,sku\nSO-1,BOX-S'), /missing columns: warehouse, qty/);
});

test('imports orders grouped by order id and reserves their stock', async () => {
  const repo = await seededRepository();
  const result = await importOrders(repo, csv('SO-2001,WH1,BOX-S,5', 'SO-2001,WH1,TAPE-50,1', 'SO-2002,WH1,BOX-L,3'), { now: NOW });
  assert.deepEqual(result.imported, ['SO-2001', 'SO-2002']);
  assert.deepEqual((await repo.getOrder('SO-2001')).lines.map((line) => line.sku), ['BOX-S', 'TAPE-50']);
  assert.equal((await repo.getStock('BOX-S', 'WH1')).reserved, 5);
});

test('orders without enough stock are reported as failed', async () => {
  const repo = await seededRepository();
  const result = await importOrders(repo, csv('SO-3001,WH1,TAPE-50,50', 'SO-3002,WH1,BOX-S,1'), { now: NOW });
  assert.deepEqual(result.imported, ['SO-3002']);
  assert.equal(result.failed[0].orderId, 'SO-3001');
  assert.equal((await repo.getOrder('SO-3001')).status, 'rejected');
});

test('an invalid row rejects the file before anything is reserved', async () => {
  const repo = await seededRepository();
  await assert.rejects(importOrders(repo, csv('SO-4001,WH1,BOX-S,5', 'SO-4002,WH1,BOX-L,many')), (err) => {
    assert.ok(err instanceof ValidationError);
    assert.match(err.message, /^row 3:/);
    return true;
  });
  assert.equal((await repo.listOrders()).length, 0);
});
