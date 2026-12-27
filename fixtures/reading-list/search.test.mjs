import test from 'node:test';
import assert from 'node:assert/strict';
import { search } from './search.mjs';

test('finds books by title fragment', () => {
  assert.deepEqual(search(['Dune', 'Emma'], 'Dun'), ['Dune']);
});

test('returns an empty list when nothing matches', () => {
  assert.deepEqual(search(['Dune', 'Emma'], 'Zoo'), []);
});
