import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveRetiredModel, voteAttribution } from '../server/vote-attribution.mjs';

const models = new Map([
  ['old', { id: 'old', replacedBy: 'new' }],
  ['new', { id: 'new', name: 'Versioned', vendor: 'Example' }],
  ['missing', { id: 'missing', replacedBy: 'gone' }],
]);
const snapshot = { model: id => models.get(id), entryDigest: () => 'new-digest' };
const saved = Object.freeze({ id: 'one', digest: 'saved-digest', effort: 'High', modelId: 'old', modelKey: 'old', configKey: 'old|high' });
const work = { id: 'one', modelId: 'another', effort: 'Low', curated: true };
const read = (correction, manual = new Map()) => voteAttribution({ id: 42 }, 'a', saved, correction, work, snapshot, manual);

test('different content keeps its historical model and effort across an ID replacement', () => {
  const current = read(null);
  assert.deepEqual(current, { ...saved, modelId: 'new', modelName: 'Versioned', vendor: 'Example', modelKey: 'new', configKey: 'new|high' });
  assert.deepEqual(resolveRetiredModel(saved, snapshot), current);
  assert.equal(saved.modelKey, 'old');
});

test('both forms of manual correction take precedence and keep the corrected effort', () => {
  const correction = Object.freeze({ ...saved, effort: 'Default', configKey: 'old|default' });
  const manual = new Map([['42/a', correction]]);
  assert.equal(read(correction, manual).configKey, 'new|default');
  assert.equal(read({ ...correction, manual: true }).configKey, 'new|default');
  assert.equal(read({ ...correction, manual: true, modelId: 'another' }).modelId, 'another');
  assert.equal(correction.configKey, 'old|default');
});

test('missing replacements and unregistered names do not infer a version', () => {
  for (const modelId of ['missing', 'unrelated', null]) {
    const original = { ...saved, modelId };
    assert.equal(resolveRetiredModel(original, snapshot), original);
  }
  assert.equal(resolveRetiredModel(null, snapshot), null);
});
