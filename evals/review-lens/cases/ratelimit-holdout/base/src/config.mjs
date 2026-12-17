import { readFile } from 'node:fs/promises';

const DEFAULTS = Object.freeze({ ratePerSec: 10, burst: 20 });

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
  return { defaults, tenants, keyIndex };
}

export async function loadConfigFile(path) {
  return loadConfig(JSON.parse(await readFile(path, 'utf8')));
}
