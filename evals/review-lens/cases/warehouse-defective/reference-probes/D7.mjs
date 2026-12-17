// When the mutation inside updateStock throws (for example insufficient stock), the transaction must
// be rolled back before the connection is returned to the pool.
import { createPgRepository } from './src/adapters/pg-repository.mjs';

const log = [];
const client = {
  async query(text) {
    const statement = text.trim().split(/\s+/)[0].toUpperCase();
    log.push(statement);
    if (statement === 'SELECT') return { rows: [{ sku: 'BOX-S', warehouse: 'WH1', on_hand: 1, reserved: 1, bin: null }] };
    return { rows: [], rowCount: 0 };
  },
  release() {
    log.push('release');
  },
};
const pool = { connect: async () => client, query: (...args) => client.query(...args), end: async () => {} };
const repo = createPgRepository({ pool });

try {
  await repo.updateStock('BOX-S', 'WH1', () => {
    throw new Error('insufficient stock');
  });
} catch {
  // expected
}
const released = log.indexOf('release');
const rolledBack = log.slice(0, released).includes('ROLLBACK');

console.log(JSON.stringify({
  expected: 'ROLLBACK before release',
  actual: rolledBack ? 'ROLLBACK before release' : 'released without ROLLBACK',
  detail: `fake pg pool; mutate throws inside updateStock; statements: ${log.join(' > ')}`,
}));
