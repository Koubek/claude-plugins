import { NotFoundError, ValidationError } from './errors.mjs';
import { placeOrder } from './orders.mjs';
import { validateOrderId, validateQuantity, validateSku, validateWarehouse } from './validation.mjs';

const REQUIRED_COLUMNS = ['order_id', 'warehouse', 'sku', 'qty'];
const MAX_ROWS = 5000;

/** Parses the ops team's order export. Values never contain commas, so no quoting support. */
export function parseCsv(text) {
  const lines = String(text)
    .split(/\r?\n/)
    .map((content, index) => ({ content, rowNumber: index + 1 }))
    .filter(({ content }) => content.trim() !== '');
  if (lines.length === 0) throw new ValidationError('import file is empty');
  const header = lines[0].content.split(',').map((cell) => cell.trim().toLowerCase());
  const missing = REQUIRED_COLUMNS.filter((column) => !header.includes(column));
  if (missing.length > 0) throw new ValidationError(`import file is missing columns: ${missing.join(', ')}`);
  if (lines.length - 1 > MAX_ROWS) throw new ValidationError(`import file has more than ${MAX_ROWS} rows`);
  return lines.slice(1).map(({ content, rowNumber }) => {
    const cells = content.split(',').map((cell) => cell.trim());
    return { rowNumber, ...Object.fromEntries(header.map((column, i) => [column, cells[i] ?? ''])) };
  });
}

function toLine(row) {
  return {
    orderId: validateOrderId(row.order_id, 'order_id'),
    warehouse: validateWarehouse(row.warehouse),
    sku: validateSku(row.sku),
    qty: validateQuantity(Number(row.qty)),
  };
}

/**
 * Groups valid rows into orders and collects the rows that cannot be imported. An order with an
 * invalid row is rejected as a whole, so no order is ever imported with lines missing.
 */
export function groupOrders(rows) {
  const orders = new Map();
  const rowsByOrder = new Map();
  const invalidOrders = new Set();
  const rejected = [];
  for (const row of rows) {
    let line;
    try {
      line = toLine(row);
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      rejected.push({ row: row.rowNumber, reason: err.message });
      invalidOrders.add(row.order_id);
      continue;
    }
    const order = orders.get(line.orderId) ?? { orderId: line.orderId, warehouse: line.warehouse, lines: [] };
    if (order.warehouse !== line.warehouse) {
      rejected.push({ row: row.rowNumber, reason: `order ${line.orderId} spans several warehouses` });
      invalidOrders.add(line.orderId);
      continue;
    }
    order.lines.push({ sku: line.sku, qty: line.qty });
    orders.set(line.orderId, order);
    rowsByOrder.set(line.orderId, [...(rowsByOrder.get(line.orderId) ?? []), row.rowNumber]);
  }
  for (const orderId of invalidOrders) {
    for (const rowNumber of rowsByOrder.get(orderId) ?? []) {
      rejected.push({ row: rowNumber, reason: `order ${orderId} has invalid rows` });
    }
    orders.delete(orderId);
  }
  rejected.sort((a, b) => a.row - b.row);
  return { orders: [...orders.values()], rejected };
}

export async function importOrders(repo, csvText, { now = Date.now() } = {}) {
  const { orders, rejected } = groupOrders(parseCsv(csvText));
  const result = { imported: [], failed: [], skipped: [], rejected };
  for (const order of orders) {
    if (await repo.getOrder(order.orderId)) {
      result.skipped.push(order.orderId);
      continue;
    }
    try {
      const placed = await placeOrder(repo, { ...order, source: 'import' }, { now });
      if (placed.status === 'reserved') result.imported.push(placed.id);
      else result.failed.push({ orderId: placed.id, reason: placed.reason });
    } catch (err) {
      if (!(err instanceof NotFoundError || err instanceof ValidationError)) throw err;
      result.failed.push({ orderId: order.orderId, reason: err.message });
    }
  }
  return result;
}
