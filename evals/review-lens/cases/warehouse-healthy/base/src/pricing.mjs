export const DEFAULT_RULES = Object.freeze({
  volumeThreshold: 50,
  volumeDiscountPct: 5,
});

/** Prices one order line. The volume discount applies per SKU line and is rounded half up to the cent. */
export function computeLineTotal({ unitPriceCents, qty }, rules = DEFAULT_RULES) {
  const grossCents = unitPriceCents * qty;
  const discountCents = qty >= rules.volumeThreshold ? Math.round((grossCents * rules.volumeDiscountPct) / 100) : 0;
  return { grossCents, discountCents, totalCents: grossCents - discountCents };
}

export function sumTotals(lines) {
  return lines.reduce((sum, line) => sum + line.totalCents, 0);
}
