import { TransientError } from './errors.mjs';
import { receiveStock } from './inventory.mjs';
import { cancelOrder, placeOrder } from './orders.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function withRetry(fn, { attempts = 3, baseDelayMs = 100, sleepFn = sleep, onRetry = () => {} } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fn(attempt);
    } catch (err) {
      if (!(err instanceof TransientError) || attempt >= attempts) throw err;
      onRetry(err, attempt);
      await sleepFn(baseDelayMs * 2 ** (attempt - 1));
    }
  }
}

/**
 * Broker deliveries are at-least-once. A message id is claimed before it is handled and the claim
 * is given back when handling fails, so the broker's redelivery is processed again.
 */
export function createConsumer(repo, { maxAttempts = 4, baseDelayMs = 250, sleepFn, log = () => {} } = {}) {
  const handlers = {
    'stock.received': (payload) => receiveStock(repo, payload),
    'order.cancelled': (payload) => cancelOrder(repo, payload.orderId),
    'order.placed': (payload) => placeOrder(repo, { ...payload, source: 'storefront' }),
  };

  return async function consume(message) {
    const handler = handlers[message?.type];
    if (!handler) {
      log('warn', `ignoring message type ${message?.type}`);
      return { status: 'ignored' };
    }
    if (!(await repo.claimMessage(message.id))) return { status: 'duplicate' };
    try {
      await withRetry(() => handler(message.payload), {
        attempts: maxAttempts,
        baseDelayMs,
        sleepFn,
        onRetry: (err, attempt) => log('warn', `retrying ${message.id} after attempt ${attempt}: ${err.message}`),
      });
      await repo.flush();
      return { status: 'processed' };
    } catch (err) {
      await repo.releaseMessage(message.id);
      throw err;
    }
  };
}
