import { readFile } from 'node:fs/promises';

const DEFAULTS = Object.freeze({ ratePerSec: 10, burst: 10 });

function positive(value, field) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${field} must be a positive number, got ${JSON.stringify(value)}`);
  }
  return value;
}

/** Validates a raw config object and indexes tenants by id and API keys by tenant. */
export function loadConfig(raw) {
  const defaults = {
    ratePerSec: positive(raw?.defaults?.ratePerSec ?? DEFAULTS.ratePerSec, 'defaults.ratePerSec'),
    burst: positive(raw?.defaults?.burst ?? DEFAULTS.burst, 'defaults.burst'),
  };
  const tenants = new Map();
  const keyIndex = new Map();
  (raw?.tenants ?? []).forEach((entry, i) => {
    if (typeof entry?.id !== 'string' || entry.id === '') throw new Error(`tenants[${i}].id is required`);
    if (tenants.has(entry.id)) throw new Error(`duplicate tenant id ${entry.id}`);
    for (const key of entry.apiKeys ?? []) {
      if (keyIndex.has(key)) throw new Error(`an API key of tenant ${entry.id} is already used by ${keyIndex.get(key)}`);
      keyIndex.set(key, entry.id);
    }
    tenants.set(entry.id, {
      id: entry.id,
      ratePerSec: positive(entry.ratePerSec ?? defaults.ratePerSec, `tenants[${i}].ratePerSec`),
      burst: positive(entry.burst ?? defaults.burst, `tenants[${i}].burst`),
    });
  });
  const internalKeys = new Set(raw?.internalKeys ?? []);
  for (const key of internalKeys) {
    if (keyIndex.has(key)) throw new Error(`internal key is also an API key of tenant ${keyIndex.get(key)}`);
  }
  const routeCosts = {};
  for (const [route, cost] of Object.entries(raw?.routeCosts ?? {})) {
    if (!Number.isInteger(cost) || cost < 1) throw new Error(`routeCosts[${route}] must be a whole number >= 1`);
    routeCosts[route] = cost;
  }
  return { defaults, tenants, keyIndex, internalKeys, routeCosts };
}

export async function loadConfigFile(path) {
  return loadConfig(JSON.parse(await readFile(path, 'utf8')));
}
