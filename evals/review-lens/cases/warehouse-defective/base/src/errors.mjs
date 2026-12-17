export class ValidationError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'ValidationError';
    this.details = details;
  }
}

export class NotFoundError extends Error {
  constructor(message) {
    super(message);
    this.name = 'NotFoundError';
  }
}

export class InsufficientStockError extends Error {
  constructor(sku, warehouse, requested, available) {
    super(`insufficient stock for ${sku} in ${warehouse}: requested ${requested}, available ${available}`);
    this.name = 'InsufficientStockError';
    this.sku = sku;
    this.warehouse = warehouse;
    this.requested = requested;
    this.available = available;
  }
}

/** Failures worth retrying: lost connections, serialization failures, deadlocks. */
export class TransientError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'TransientError';
  }
}
