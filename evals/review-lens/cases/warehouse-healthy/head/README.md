# warehouse-service

Stock levels per SKU and warehouse, reservations, order import and pick lists for the warehouse
team. Plain Node.js 22 without runtime dependencies; only the optional Postgres adapter needs `pg`.

```bash
npm start   # PORT, WAREHOUSE_STORE=json|pg, WAREHOUSE_DATA_FILE (default data/warehouse.json), DATABASE_URL
npm test
```

With the default `json` store all data lives in memory and is written to the data file after every
successful write request. The broker worker (separate deployment) feeds messages into
`createConsumer()` from `src/consumer.mjs`.

## Business rules

- A reservation holds stock for 30 minutes unless the request sets `holdMinutes` (1–240). A sweeper
  releases expired reservations every minute.
- Reservations are all-or-nothing: either every line is reserved or none is.
- Requests with the same idempotency key, concurrent ones included, create one reservation.
- Quantities are whole numbers from 1 to 10,000. Unknown SKUs are rejected before any stock is touched.
- Volume discount: 8 % off a line that has 50 or more units of its SKU, rounded half up to the cent.
- Order import takes a CSV with `order_id,warehouse,sku,qty`. Rows with the same `order_id` form one
  order. Invalid rows are reported in `rejected` and the rest of the file is imported; an order with
  an invalid row is rejected as a whole. Orders that already exist are skipped. Orders without
  enough stock are stored as `rejected`.

## API

| Method | Path | Purpose |
|---|---|---|
| GET | `/stock/:warehouse/:sku` | stock record with `available` |
| POST | `/quotes` | price `{ lines: [{ sku, qty }] }` |
| POST | `/reservations` | `{ idempotencyKey, orderId?, warehouse, lines: [{ sku, qty }] }` → 201 |
| POST | `/v2/reservations` | `{ idempotencyKey, orderId?, warehouse, items: [{ sku, quantity }], holdMinutes? }` → 201, or 200 with `replayed: true` |
| DELETE | `/reservations/:key` | release a reservation |
| GET | `/v2/stock/:warehouse` | all stock records of a warehouse |
| POST | `/orders/import` | `{ csv }` → `{ imported, failed, skipped, rejected }` |
| POST | `/orders/:id/cancel` | cancel an order and release its stock |
| GET | `/picklists/:warehouse` | pick list of active reservations, in bin order |
| POST | `/picklists/confirm` | `{ reservations: [key] }` marks them fulfilled and ships the stock |
