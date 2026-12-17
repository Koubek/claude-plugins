// The Review Lens benchmark scorer, on a synthetic answer key: node --test "tests/*.test.mjs"
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

const { scoreRun, summarize, compare } = await import(join(import.meta.dirname, '..', 'evals', 'review-lens', 'score.mjs'));

const key = {
  defects: [
    { id: 'D1', severity: 'high', category: 'concurrency', scenario: 'race', locations: [{ path: 'src/a.mjs', side: 'head', lines: [10, 14] }], keywords: ['double', 'concurrent'], humanDecision: false },
    { id: 'D2', severity: 'medium', category: 'business-logic', scenario: 'policy', locations: [{ path: 'src/b.mjs', side: 'head', lines: [3, 3] }], keywords: ['window'], humanDecision: true },
    { id: 'D3', severity: 'critical', category: 'data-integrity', scenario: 'loss', locations: [{ path: 'src/c.mjs', side: 'head', lines: [40, 42] }], keywords: ['lost'] },
  ],
  traps: [{ id: 'T1', locations: [{ path: 'src/d.mjs', side: 'head', lines: [1, 5] }] }],
};
const f = (id, path, line, over = {}) => ({ id, title: 'x', impact: '', flow: [], preconditions: [], category: 'other', severity: 'high', sources: ['claude'], where: { path, line, side: 'head' }, related: [], ...over });

test('findings match defects by location plus topic, traps and unlisted findings are kept apart', () => {
  const findings = [
    f('RL-01', 'src/a.mjs', 12, { title: 'Concurrent requests double charge', sources: ['claude', 'codex'] }),
    f('RL-02', 'src/b.mjs', 4, { title: 'Unrelated wording', decision: { question: 'q' } }),
    f('RL-03', 'src/d.mjs', 2, { title: 'New default looks wrong', severity: 'medium' }),
    f('RL-04', 'src/e.mjs', 9, { title: 'Something else' }),
    f('RL-05', 'src/z.mjs', 1, { related: [{ path: 'src/c.mjs', line: 41, side: 'head' }], title: 'Rows are lost on retry', sources: ['codex'] }),
  ];
  const s = scoreRun({ id: 'c', kind: 'defective', split: 'dev' }, key, findings);
  assert.deepEqual(s.defects.map((d) => [d.id, d.found]), [['D1', 'strict'], ['D2', 'possible'], ['D3', 'strict']]);
  assert.deepEqual(s.defects[0].by, ['claude', 'codex']);
  assert.equal(s.defects[1].decisionRaised, true);
  assert.deepEqual(s.traps, [{ id: 'T1', flaggedBy: ['RL-03'] }]);
  assert.deepEqual(s.falsePositives.map((x) => x.id), ['RL-03']);
  assert.deepEqual(s.unlisted.map((x) => x.id), ['RL-04'], 'unknown findings on a defective case go to a human, not straight to false positives');

  const healthy = scoreRun({ id: 'h', kind: 'healthy', split: 'dev' }, { defects: [], traps: [] }, [f('RL-01', 'src/a.mjs', 1)]);
  assert.equal(healthy.falsePositives.length, 1);

  const sum = summarize([{ split: 'dev', score: s, outcome: 'complete' }, { split: 'dev', score: healthy, outcome: 'incomplete' }, { split: 'holdout', error: 'provider failed' }]);
  assert.equal(sum.recall, 0.667);
  assert.equal(sum.highSeverityRecall, 1);
  assert.equal(sum.falsePositivesPerHealthyRun, 1);
  assert.equal(sum.failedRuns, 1);
  assert.equal(sum.incompleteRuns, 1);
  assert.deepEqual(sum.uniqueByProvider, { codex: 1 });
  assert.deepEqual(compare(sum, { ...sum, highSeverityRecall: 1, recall: 0.9, falsePositivesPerHealthyRun: 0 }), [
    'recall fell from 0.9 to 0.667.', 'falsePositivesPerHealthyRun rose from 0 to 1.',
  ]);
});
