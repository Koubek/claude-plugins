// A tiny deterministic repository (base, head and a fix commit) with HAND-WRITTEN sample findings and real probes.
// It demonstrates the report and the evidence runner; it is not evidence that any reviewer found these defects.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { devNull } from 'node:os';
import { join } from 'node:path';
import { pin } from './target.mjs';
import { binding, newReview } from './review.mjs';
import { plan } from './plan.mjs';
import { gitBinary } from './util.mjs';

const before = `import { credit } from './ledger.mjs'

export function returnItems(wallet, item, delivery) {
  const refund = item.paidCents * item.quantity
  const key = item.returnId
  credit(wallet, key, refund)
  return refund
}

export function deadline(order) {
  return order.deliveredAt + 30
}
`;
const after = before.replace('item.paidCents * item.quantity', 'item.paidCents').replace('item.returnId', 'delivery.attemptId').replace('order.deliveredAt + 30', 'order.shippedAt + 30');
const fixed = after.replace('const refund = item.paidCents', 'const refund = item.paidCents * item.quantity');
const ledger = `export function credit(wallet, key, amount) {
  if (wallet.postings.has(key)) return
  wallet.postings.add(key)
  wallet.balance += amount
}
`;
const messages = `export function message(attempt, returnId) {
  return {
    attemptId: attempt,
    returnId
  }
}
`;
const probes = {
  'redelivery.mjs': `import { returnItems } from './src/returns.mjs'
import { message } from './src/messages.mjs'

// Defect check: the same return delivered twice (two attempts) must credit once.
const wallet = { balance: 0, postings: new Set() }
const item = { returnId: 'R7', paidCents: 4000, quantity: 1 }
for (const attempt of ['A1', 'A2']) returnItems(wallet, item, message(attempt, 'R7'))

// Control: two different returns must still credit twice.
const other = { balance: 0, postings: new Set() }
returnItems(other, { returnId: 'R8', paidCents: 1000, quantity: 1 }, message('A3', 'R8'))
returnItems(other, { returnId: 'R9', paidCents: 1000, quantity: 1 }, message('A4', 'R9'))

console.log(JSON.stringify({
  expected: '4000 cents', actual: wallet.balance + ' cents',
  detail: 'R7 delivered twice with attempt ids A1 and A2; ' + wallet.postings.size + ' ledger posting(s).',
  controls: [{ name: 'two different returns credit twice', expected: '2000 cents', actual: other.balance + ' cents' }]
}))
`,
  'quantity.mjs': `import { returnItems } from './src/returns.mjs'

const wallet = { balance: 0, postings: new Set() }
returnItems(wallet, { returnId: 'R8', paidCents: 1200, quantity: 3 }, { attemptId: 'A3' })
const single = { balance: 0, postings: new Set() }
returnItems(single, { returnId: 'R9', paidCents: 1200, quantity: 1 }, { attemptId: 'A4' })

console.log(JSON.stringify({
  expected: '3600 cents', actual: wallet.balance + ' cents',
  detail: 'One return of three units at 1200 cents each, delivered once.',
  controls: [{ name: 'a single unit is credited once', expected: '1200 cents', actual: single.balance + ' cents' }]
}))
`,
  'window.mjs': `import { deadline } from './src/returns.mjs'

const order = { shippedAt: 1, deliveredAt: 7 }
const last = deadline(order)
console.log(JSON.stringify({
  expected: null, actual: 'day ' + last,
  detail: 'Shipped on day 1, delivered on day 7: the window ends ' + (last - order.deliveredAt) + ' days after delivery.'
}))
`,
};

export function fixture(dir) {
  const repo = join(dir, 'shop');
  mkdirSync(join(repo, 'src'), { recursive: true });
  const git = (...args) => execFileSync(gitBinary(), ['-c', `core.hooksPath=${devNull}`, '-c', 'user.name=Review Lens', '-c', 'user.email=demo@example.invalid', '-c', 'commit.gpgSign=false', ...args], {
    cwd: repo, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_DATE: '2026-01-02T10:00:00Z', GIT_COMMITTER_DATE: '2026-01-02T10:00:00Z', GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1' },
  });
  git('init', '-q', '--initial-branch=main');
  for (const [name, source] of Object.entries({ ledger, messages, returns: before })) writeFileSync(join(repo, 'src', `${name}.mjs`), source);
  git('add', 'src');
  git('commit', '-qm', 'Credit returns per unit with stable refund ids');
  git('checkout', '-qb', 'return-events');
  writeFileSync(join(repo, 'src', 'returns.mjs'), after);
  git('commit', '-qam', 'Move refunds to delivery events');
  git('checkout', '-qb', 'return-events-fix');
  writeFileSync(join(repo, 'src', 'returns.mjs'), fixed);
  git('commit', '-qam', 'Credit every returned unit again');
  git('checkout', '-q', 'return-events');

  const target = pin(repo, { kind: 'range', base: 'main', head: 'return-events' });
  const r = newReview({
    target, title: 'Move refunds to delivery events',
    intent: 'Refunds are now triggered by delivery events from the returns queue. The store credits a wallet once for each approved return. The queue delivers at least once, so a message can arrive more than once. Unit prices are stored in cents; a return can contain several units.',
  });
  r.demo = true;
  r.plan = { ...plan(repo, r, { profile: 'quick' }), reasons: ['Sample review: the findings below were written by hand to demonstrate the report.'] };
  r.passes = [{ id: 'P1', kind: 'local', provider: 'human', ok: true, startedAt: '2026-01-02T10:05:00Z', durationMs: null }];
  r.gaps = ['Sample review. The production queue and the returns policy are outside this example; the probes run the real local code against an in-memory ledger.'];
  r.findings = [
    {
      id: 'RL-01', sources: ['human'], foundIn: ['P1'], title: 'A redelivered message credits the same return twice', severity: 'high', category: 'idempotency', confidence: 'high',
      impact: 'A customer receives $80 for a $40 return whenever the queue redelivers a message, which at-least-once delivery does routinely.',
      preconditions: ['The queue redelivers a return message (for example after a lost acknowledgment).'],
      flow: ['Attempt A1 credits return R7 with $40 under key A1.', 'The acknowledgment is lost, so the queue sends attempt A2.', 'The key is now the attempt id, so the ledger accepts A2 as new.', 'The wallet ends at $80.'],
      expected: 'One $40 credit for return R7, however often the message arrives.', actual: 'One $40 credit per delivery attempt.',
      where: { path: 'src/returns.mjs', line: 5, side: 'head' },
      related: [
        { path: 'src/ledger.mjs', line: 2, side: 'head', role: 'guard', note: 'The ledger deduplicates by key, so the key decides what counts as a repeat.' },
        { path: 'src/messages.mjs', line: 3, side: 'head', role: 'caller', note: 'Every delivery attempt gets a new attempt id.' },
        { path: 'src/returns.mjs', line: 5, side: 'base', role: 'baseline', note: 'The previous version keyed the credit on the return id.' },
      ],
      sequence: { actors: ['Queue', 'Worker', 'Ledger'], steps: [
        { from: 'Queue', to: 'Worker', label: 'deliver R7 (attempt A1)' }, { from: 'Worker', to: 'Ledger', label: 'credit(key A1, $40)' },
        { from: 'Queue', to: 'Worker', label: 'redeliver R7 (attempt A2)' }, { from: 'Worker', to: 'Ledger', label: 'credit(key A2, $40): accepted again' },
      ] },
      decision: {
        question: 'Can one return legitimately produce more than one credit?', owner: 'Owner of the returns and refunds process',
        why: 'Keying on the return id alone stops duplicates but would also block a legitimate second, partial credit for the same return.',
        options: [
          { answer: 'No, one credit per return', consequence: 'Key the credit on the return id, as before.' },
          { answer: 'Yes, partial credits exist', consequence: 'Key on a stable approved-credit id issued when the refund is approved.' },
        ],
      },
      test: 'Deliver R7 twice with different attempt ids through the real handler and read the wallet; a control credits two different returns.',
      fix: 'Deduplicate on a stable approved-credit (or return) id; keep the attempt id for diagnostics only.',
      uncertainty: 'Whether partial credits exist decides the correct key; the duplicate itself is reproduced.',
      verification: [], mergedFrom: [],
    },
    {
      id: 'RL-02', sources: ['human'], foundIn: ['P1'], title: 'A multi-unit return credits only one unit', severity: 'high', category: 'business-logic', confidence: 'high',
      impact: 'Returning three $12 items credits $12 instead of $36; every multi-unit return underpays the customer.',
      preconditions: ['A return contains more than one unit of an item.'],
      flow: ['A customer returns three identical items.', 'The handler takes the unit price without the quantity.', 'The wallet receives one third of the refund.'],
      expected: '3 × $12 = $36 credited.', actual: '$12 credited.',
      where: { path: 'src/returns.mjs', line: 4, side: 'head' },
      related: [{ path: 'src/returns.mjs', line: 4, side: 'base', role: 'baseline', note: 'The previous version multiplied by the quantity.' }],
      sequence: null, decision: null,
      test: 'Return three units at 1200 cents through the real handler and assert 3600 cents; a control returns a single unit.',
      fix: 'Multiply the unit price by the returned quantity again.', uncertainty: null, verification: [], mergedFrom: [],
    },
    {
      id: 'RL-03', sources: ['human'], foundIn: ['P1'], title: 'Shipping time now shortens the return window', severity: 'medium', category: 'compatibility', confidence: 'medium',
      impact: 'A parcel six days in transit leaves the customer 24 days to return it instead of 30, if the promise counts from delivery.',
      preconditions: ['Shipping takes several days.'],
      flow: ['The order ships on day 1.', 'It arrives on day 7.', 'The window now ends on day 31 instead of day 37.'],
      expected: 'The window follows the published returns promise.', actual: 'The window starts at shipping instead of delivery.',
      where: { path: 'src/returns.mjs', line: 11, side: 'head' },
      related: [{ path: 'src/returns.mjs', line: 11, side: 'base', role: 'baseline' }],
      sequence: null,
      decision: {
        question: 'Does the 30-day return window start at shipping or at delivery?', owner: 'Returns policy owner',
        why: 'The probe shows that the date moved; only the published customer promise says which date is correct.',
        options: [
          { answer: 'At delivery', consequence: 'Restore deliveredAt: this change is a regression.' },
          { answer: 'At shipping', consequence: 'Keep the change and update the published policy text.' },
        ],
      },
      test: 'Measure the last eligible day for an order six days in transit, without asserting a policy.',
      fix: 'If the promise counts from delivery, restore deliveredAt; otherwise record the intentional change and update the policy text.',
      uncertainty: 'The correct behavior depends on the returns policy.', verification: [], mergedFrom: [],
    },
  ];
  const verdicts = {
    'RL-01': ['confirmed', 'high', 'The ledger guard deduplicates by key, and src/returns.mjs:5 now passes the per-attempt id from src/messages.mjs:3, so a redelivery is a new key.'],
    'RL-02': ['confirmed', 'high', 'src/returns.mjs:4 dropped the quantity factor that the base revision applied; nothing downstream multiplies it back.'],
    'RL-03': ['unresolved', 'medium', 'The start date changed from deliveredAt to shippedAt; whether that is a defect depends on the returns promise, which the code does not contain.'],
  };
  for (const f of r.findings) {
    const [verdict, confidence, reason] = verdicts[f.id];
    f.verification = [{ pass: 'P1', by: 'human', verdict, confidence, reason, evidence: [], suggestedSeverity: null, binding: binding(r, f), at: '2026-01-02T10:10:00Z' }];
  }
  const files = Object.entries(probes).map(([name, text]) => {
    const file = join(dir, name);
    writeFileSync(file, text);
    return file;
  });
  return { r, repo, probes: [{ id: 'RL-01', probe: files[0] }, { id: 'RL-02', probe: files[1], fixed: 'return-events-fix' }, { id: 'RL-03', probe: files[2] }] };
}
