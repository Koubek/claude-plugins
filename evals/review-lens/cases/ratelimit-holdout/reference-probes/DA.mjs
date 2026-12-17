// A tenant configured for 1 token/s must sustain one request per second after its burst is spent,
// even when its clients ask more often than that.
import { loadConfig } from './src/config.mjs';
import { createLimiter } from './src/limiter.mjs';

let nowMs = 0;
const config = loadConfig({ tenants: [{ id: 'acme', apiKeys: ['k-acme'], ratePerSec: 1, burst: 2 }] });
const limiter = createLimiter(config, { now: () => nowMs });
limiter.check('acme');
limiter.check('acme');

const allowedAt = [];
for (nowMs = 500; nowMs <= 4000; nowMs += 500) {
  if (limiter.check('acme').allowed) allowedAt.push(nowMs);
}

console.log(JSON.stringify({
  expected: 'allowed=4',
  actual: `allowed=${allowedAt.length}`,
  detail: `ratePerSec 1, burst 2; burst drained at t=0; then one request every 500 ms up to t=4000 ms; allowed at [${allowedAt.join(',')}]`,
}));
