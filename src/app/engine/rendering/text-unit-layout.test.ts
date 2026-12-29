import assert from 'node:assert/strict';
import test from 'node:test';
import { segmentTextUnits, textUnitProgress, textUnitRanks } from './text-unit-layout';

test('character segmentation keeps grapheme clusters together and whitespace attached', () => {
  const units = segmentTextUnits(['A e\u0301 👩‍👩‍👧‍👦!'], 'character');
  assert.deepEqual(
    units.map(({ segments }) => segments.map(({ start, end }) => 'A e\u0301 👩‍👩‍👧‍👦!'.slice(start, end))),
    [['A '], ['e\u0301 '], ['👩‍👩‍👧‍👦'], ['!']],
  );
});

test('word segmentation retains adjacent punctuation and visual lines are separate units', () => {
  assert.deepEqual(
    segmentTextUnits(['Hello, world!', 'Next line'], 'word').map(({ segments }) =>
      segments.map(({ lineIndex, start, end }) => [lineIndex, start, end]),
    ),
    [[[0, 0, 6]], [[0, 7, 13]], [[1, 0, 4]], [[1, 5, 9]]],
  );
  assert.equal(segmentTextUnits(['one', '', 'two'], 'line').length, 2);
  assert.equal(segmentTextUnits(['  '], 'character').length, 0);
});

test('unit progression honors overlap endpoints and handles a single unit', () => {
  assert.equal(textUnitProgress(0, 0, 5, 25), 0);
  assert.ok(Math.abs(textUnitProgress(100, 4, 5, 0) - 1) < 1e-10);
  assert.equal(textUnitProgress(50, 0, 5, 100), 0.5);
  assert.equal(textUnitProgress(30, 0, 1, 25), 0.3);
  assert.equal(textUnitProgress(100, 0, 0, 25), 0);
});

test('random order is seeded, stable, and returns a permutation of all units', () => {
  const first = textUnitRanks(20, 'random', 987654321);
  assert.deepEqual(first, textUnitRanks(20, 'random', 987654321));
  assert.notDeepEqual(first, textUnitRanks(20, 'random', 987654322));
  assert.deepEqual(
    [...first].sort((a, b) => a - b),
    Array.from({ length: 20 }, (_item, index) => index),
  );
  assert.deepEqual(textUnitRanks(4, 'reverse', 0), [3, 2, 1, 0]);
});
