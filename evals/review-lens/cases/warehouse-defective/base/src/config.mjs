const env = process.env;

export const config = Object.freeze({
  port: Number(env.PORT ?? 8080),
  store: env.WAREHOUSE_STORE ?? 'json',
  dataFile: env.WAREHOUSE_DATA_FILE ?? 'data/warehouse.json',
  databaseUrl: env.DATABASE_URL ?? null,
  reservationTtlSeconds: 30 * 60,
  expirySweepMs: 60_000,
  consumer: Object.freeze({ maxAttempts: 4, baseDelayMs: 250 }),
});
