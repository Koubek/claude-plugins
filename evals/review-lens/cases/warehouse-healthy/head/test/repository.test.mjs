import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { receiveStock } from '../src/inventory.mjs';
import { openRepository } from '../src/repository.mjs';

test('flush persists the data file and a reopened repository reads it back', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'warehouse-'));
  try {
    const file = join(dir, 'data', 'warehouse.json');
    const repo = await openRepository({ file });
    await receiveStock(repo, { sku: 'BOX-S', warehouse: 'WH1', qty: 12, bin: 'A-01' });
    await repo.flush();

    const reopened = await openRepository({ file });
    assert.deepEqual(await reopened.getStock('BOX-S', 'WH1'), { sku: 'BOX-S', warehouse: 'WH1', onHand: 12, reserved: 0, bin: 'A-01' });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a missing data file starts empty', async () => {
  const repo = await openRepository({ file: join(tmpdir(), 'warehouse-does-not-exist', 'warehouse.json') });
  assert.equal(await repo.getStock('BOX-S', 'WH1'), undefined);
});

test('updateStock stores nothing when the mutation throws', async () => {
  const repo = await openRepository({ file: join(tmpdir(), 'warehouse-does-not-exist', 'warehouse.json') });
  await receiveStock(repo, { sku: 'BOX-S', warehouse: 'WH1', qty: 3 });
  await assert.rejects(repo.updateStock('BOX-S', 'WH1', (record) => {
    record.onHand = 0;
    throw new Error('nope');
  }));
  assert.equal((await repo.getStock('BOX-S', 'WH1')).onHand, 3);
});
