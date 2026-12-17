import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

const FORMAT_VERSION = 1;

const stockKey = (sku, warehouse) => `${warehouse}/${sku}`;
const clone = (value) => (value === undefined ? undefined : structuredClone(value));
// Same async contract as the Postgres adapter, so no caller can depend on synchronous reads.
const io = () => new Promise((resolve) => setImmediate(resolve));

async function writeSnapshot(file, snapshot) {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, JSON.stringify(snapshot, null, 2));
  await rename(tmp, file);
}

/** In-memory repository, optionally persisted to a JSON file on flush(). */
export function createRepository(data = {}, { file = null } = {}) {
  const products = new Map(Object.entries(data.products ?? {}));
  const stock = new Map(Object.entries(data.stock ?? {}));
  const reservations = new Map(Object.entries(data.reservations ?? {}));
  const orders = new Map(Object.entries(data.orders ?? {}));
  const processedMessages = new Set(data.processedMessages ?? []);
  let writing = Promise.resolve();

  function snapshot() {
    return {
      version: FORMAT_VERSION,
      products: Object.fromEntries(products),
      stock: Object.fromEntries(stock),
      reservations: Object.fromEntries(reservations),
      orders: Object.fromEntries(orders),
      processedMessages: [...processedMessages],
    };
  }

  return {
    async getProduct(sku) {
      await io();
      return clone(products.get(sku));
    },
    async putProduct(product) {
      await io();
      products.set(product.sku, clone(product));
    },
    async getStock(sku, warehouse) {
      await io();
      return clone(stock.get(stockKey(sku, warehouse)));
    },
    async listStock(warehouse) {
      await io();
      const prefix = warehouse ? `${warehouse}/` : '';
      return [...stock]
        .filter(([key]) => key.startsWith(prefix))
        .map(([, record]) => clone(record));
    },
    /** Applies `mutate` to a copy of the record; nothing is stored when `mutate` throws. */
    async updateStock(sku, warehouse, mutate) {
      await io();
      const key = stockKey(sku, warehouse);
      const record = clone(stock.get(key)) ?? { sku, warehouse, onHand: 0, reserved: 0, bin: null };
      mutate(record);
      stock.set(key, record);
      return clone(record);
    },
    async getReservation(key) {
      await io();
      return clone(reservations.get(key));
    },
    async putReservation(reservation) {
      await io();
      reservations.set(reservation.key, clone(reservation));
    },
    async updateReservation(key, mutate) {
      await io();
      const current = reservations.get(key);
      if (!current) return undefined;
      const record = clone(current);
      mutate(record);
      reservations.set(key, record);
      return clone(record);
    },
    async listReservations({ status, warehouse } = {}) {
      await io();
      return [...reservations.values()]
        .filter((r) => (!status || r.status === status) && (!warehouse || r.warehouse === warehouse))
        .map(clone);
    },
    async getOrder(id) {
      await io();
      return clone(orders.get(id));
    },
    async putOrder(order) {
      await io();
      orders.set(order.id, clone(order));
    },
    async listOrders() {
      await io();
      return [...orders.values()].map(clone);
    },
    async claimMessage(id) {
      await io();
      if (processedMessages.has(id)) return false;
      processedMessages.add(id);
      return true;
    },
    async releaseMessage(id) {
      await io();
      processedMessages.delete(id);
    },
    flush() {
      if (!file) return Promise.resolve();
      writing = writing.catch(() => {}).then(() => writeSnapshot(file, snapshot()));
      return writing;
    },
    snapshot,
  };
}

export async function openRepository({ file }) {
  let data = {};
  try {
    data = JSON.parse(await readFile(file, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  if (data.version !== undefined && data.version !== FORMAT_VERSION) {
    throw new Error(`unsupported data file version ${data.version} in ${file}`);
  }
  return createRepository(data, { file });
}
