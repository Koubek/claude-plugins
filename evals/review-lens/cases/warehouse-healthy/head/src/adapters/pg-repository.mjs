import pg from 'pg';
import { TransientError } from '../errors.mjs';

// Connection loss, serialization failures and deadlocks are safe to retry.
const TRANSIENT_CODES = new Set(['08000', '08003', '08006', '40001', '40P01', '57P01']);

const STOCK_COLUMNS = 'sku, warehouse, on_hand, reserved, bin';
const RESERVATION_COLUMNS = 'key, order_id, warehouse, lines, status, created_at, expires_at, closed_at';

const UPSERT_STOCK = `
  INSERT INTO stock (sku, warehouse, on_hand, reserved, bin) VALUES ($1, $2, $3, $4, $5)
  ON CONFLICT (sku, warehouse) DO UPDATE
    SET on_hand = EXCLUDED.on_hand, reserved = EXCLUDED.reserved, bin = EXCLUDED.bin`;

const UPSERT_RESERVATION = `
  INSERT INTO reservations (key, order_id, warehouse, lines, status, created_at, expires_at, closed_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
  ON CONFLICT (key) DO UPDATE
    SET status = EXCLUDED.status, lines = EXCLUDED.lines, expires_at = EXCLUDED.expires_at, closed_at = EXCLUDED.closed_at`;

function translate(err) {
  return TRANSIENT_CODES.has(err?.code) ? new TransientError(err.message, { cause: err }) : err;
}

function toStock(row) {
  return row && { sku: row.sku, warehouse: row.warehouse, onHand: row.on_hand, reserved: row.reserved, bin: row.bin };
}

function toReservation(row) {
  if (!row) return undefined;
  const reservation = {
    key: row.key,
    orderId: row.order_id,
    warehouse: row.warehouse,
    lines: row.lines,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    expiresAt: row.expires_at.toISOString(),
  };
  if (row.closed_at) reservation.closedAt = row.closed_at.toISOString();
  return reservation;
}

function reservationParams(r) {
  return [r.key, r.orderId, r.warehouse, JSON.stringify(r.lines), r.status, r.createdAt, r.expiresAt, r.closedAt ?? null];
}

async function withTransaction(db, work) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw translate(err);
  } finally {
    client.release();
  }
}

/** Postgres implementation of the repository contract in ../repository.mjs. */
export function createPgRepository({ connectionString, pool } = {}) {
  const db = pool ?? new pg.Pool({ connectionString, max: 10 });

  async function query(text, params) {
    try {
      return await db.query(text, params);
    } catch (err) {
      throw translate(err);
    }
  }

  return {
    async getProduct(sku) {
      const { rows } = await query('SELECT sku, name, unit_price_cents, weight_grams FROM products WHERE sku = $1', [sku]);
      const row = rows[0];
      return row && { sku: row.sku, name: row.name, unitPriceCents: row.unit_price_cents, weightGrams: row.weight_grams };
    },
    async putProduct(product) {
      await query(
        `INSERT INTO products (sku, name, unit_price_cents, weight_grams) VALUES ($1, $2, $3, $4)
         ON CONFLICT (sku) DO UPDATE
           SET name = EXCLUDED.name, unit_price_cents = EXCLUDED.unit_price_cents, weight_grams = EXCLUDED.weight_grams`,
        [product.sku, product.name, product.unitPriceCents, product.weightGrams ?? null],
      );
    },
    async getStock(sku, warehouse) {
      const { rows } = await query(`SELECT ${STOCK_COLUMNS} FROM stock WHERE sku = $1 AND warehouse = $2`, [sku, warehouse]);
      return toStock(rows[0]);
    },
    async listStock(warehouse = null) {
      const { rows } = await query(
        `SELECT ${STOCK_COLUMNS} FROM stock WHERE ($1::text IS NULL OR warehouse = $1) ORDER BY warehouse, sku`,
        [warehouse],
      );
      return rows.map(toStock);
    },
    updateStock(sku, warehouse, mutate) {
      return withTransaction(db, async (client) => {
        const { rows } = await client.query(
          `SELECT ${STOCK_COLUMNS} FROM stock WHERE sku = $1 AND warehouse = $2 FOR UPDATE`,
          [sku, warehouse],
        );
        const record = toStock(rows[0]) ?? { sku, warehouse, onHand: 0, reserved: 0, bin: null };
        mutate(record);
        await client.query(UPSERT_STOCK, [record.sku, record.warehouse, record.onHand, record.reserved, record.bin]);
        return record;
      });
    },
    async getReservation(key) {
      const { rows } = await query(`SELECT ${RESERVATION_COLUMNS} FROM reservations WHERE key = $1`, [key]);
      return toReservation(rows[0]);
    },
    async putReservation(reservation) {
      await query(UPSERT_RESERVATION, reservationParams(reservation));
    },
    updateReservation(key, mutate) {
      return withTransaction(db, async (client) => {
        const { rows } = await client.query(`SELECT ${RESERVATION_COLUMNS} FROM reservations WHERE key = $1 FOR UPDATE`, [key]);
        const record = toReservation(rows[0]);
        if (record) {
          mutate(record);
          await client.query(UPSERT_RESERVATION, reservationParams(record));
        }
        return record;
      });
    },
    async listReservations({ status = null, warehouse = null } = {}) {
      const { rows } = await query(
        `SELECT ${RESERVATION_COLUMNS} FROM reservations
         WHERE ($1::text IS NULL OR status = $1) AND ($2::text IS NULL OR warehouse = $2)
         ORDER BY created_at`,
        [status, warehouse],
      );
      return rows.map(toReservation);
    },
    async getOrder(id) {
      const { rows } = await query('SELECT data FROM orders WHERE id = $1', [id]);
      return rows[0]?.data;
    },
    async putOrder(order) {
      await query(
        'INSERT INTO orders (id, data) VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data',
        [order.id, JSON.stringify(order)],
      );
    },
    async listOrders() {
      const { rows } = await query('SELECT data FROM orders ORDER BY id');
      return rows.map((row) => row.data);
    },
    async claimMessage(id) {
      const { rowCount } = await query('INSERT INTO processed_messages (id) VALUES ($1) ON CONFLICT DO NOTHING', [id]);
      return rowCount === 1;
    },
    async releaseMessage(id) {
      await query('DELETE FROM processed_messages WHERE id = $1', [id]);
    },
    async flush() {},
    async close() {
      await db.end();
    },
  };
}
