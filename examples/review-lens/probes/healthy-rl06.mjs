import { validateLines } from './src/validation.mjs'

// Intent item 5: quantities are whole numbers from 1 to 10,000 everywhere. Two lines of 6000 for one SKU merge to 12000.
const verdict = (lines) => { try { return 'accepted ' + JSON.stringify(validateLines(lines)) } catch { return 'rejected' } }
console.log(JSON.stringify({
  expected: 'rejected',
  actual: verdict([{ sku: 'BOX-S', qty: 6000 }, { sku: 'BOX-S', qty: 6000 }]),
  detail: 'validateLines with two BOX-S lines of 6000 each (each line alone is within the cap).',
  controls: [
    { name: 'a single line of 10001 is rejected', expected: 'rejected', actual: verdict([{ sku: 'BOX-S', qty: 10001 }]) },
    { name: 'two lines that merge to 10000 are accepted', expected: 'accepted [{"sku":"BOX-S","qty":10000}]', actual: verdict([{ sku: 'BOX-S', qty: 5000 }, { sku: 'BOX-S', qty: 5000 }]) },
  ],
}))
