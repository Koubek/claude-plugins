export const DEFAULT_RULES = Object.freeze({
  volumeThreshold: 50,
  volumeDiscountPct: 8,
});

export function volumeDiscountPct(qty, rules = DEFAULT_RULES) {
  return qty >= rules.volumeThreshold ? rules.volumeDiscountPct : 0;
}

/** Prices one order line. The volume discount applies per SKU line and is rounded half up to the cent. */
export function priceLine({ unitPriceCents, qty }, rules = DEFAULT_RULES) {
  const grossCents = unitPriceCents * qty;
  const discountCents = Math.round((grossCents * volumeDiscountPct(qty, rules)) / 100);
  return { grossCents, discountCents, totalCents: grossCents - discountCents };
}

export function sumTotals(lines) {
  return lines.reduce((sum, line) => sum + line.totalCents, 0);
}
