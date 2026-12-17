import * as pricing from './src/pricing.mjs'

// The line pricer was renamed in this change (computeLineTotal → priceLine); both are the real entry point of their revision.
// The rate itself changed on purpose (5 % → 8 %); the requirement checked here is only where the discount starts: at 50 units.
const price = pricing.priceLine ?? pricing.computeLineTotal
const discounted = (qty) => (price({ unitPriceCents: 100, qty }).discountCents > 0 ? 'discount applied' : 'no discount')
console.log(JSON.stringify({
  expected: 'discount applied',
  actual: discounted(50),
  detail: `One line of 50 units at 100 cents: discount ${price({ unitPriceCents: 100, qty: 50 }).discountCents} cents.`,
  controls: [
    { name: '49 units get no discount', expected: 'no discount', actual: discounted(49) },
    { name: '51 units get a discount', expected: 'discount applied', actual: discounted(51) },
  ],
}))
