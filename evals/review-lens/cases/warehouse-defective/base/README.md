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

- A reservation holds stock for 30 minutes. A sweeper releases expired reservations every minute.
- Reservations are all-or-nothing: either every line is reserved or none is.
- Requests with the same idempotency key, concurrent ones included, create one reservation.
- Volume discount: 5 % off a line that has 50 or more units of its SKU, rounded half up to the cent.
- Order import takes a CSV with `order_id,warehouse,sku,qty`. Rows with the same `order_id` form one
  order. An invalid row rejects the whole file. Orders without enough stock are stored as `rejected`.

## API

| Method | Path | Purpose |
|---|---|---|
| GET | `/stock/:warehouse/:sku` | stock record with `available` |
| POST | `/quotes` | price `{ lines: [{ sku, qty }] }` |
| POST | `/reservations` | `{ idempotencyKey, orderId?, warehouse, lines: [{ sku, qty }] }` → 201 |
| DELETE | `/reservations/:key` | release a reservation |
| POST | `/orders/import` | `{ csv }` → `{ imported, failed }` |
| POST | `/orders/:id/cancel` | cancel an order and release its stock |
| GET | `/picklists/:warehouse` | pick list of active reservations, in bin order |
| POST | `/picklists/confirm` | `{ reservations: [key] }` marks them fulfilled and ships the stock |
