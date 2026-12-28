import assert from 'node:assert/strict';
import test from 'node:test';
import { visibleStrokePath } from './stroke-geometry';

test('stroke progress is measured by arc length rather than segment count', () => {
  const path = [
    { x: 0, y: 0 },
    { x: 300, y: 0 },
    { x: 300, y: 100 },
  ];

  assert.deepEqual(visibleStrokePath(path, 50, 'normal'), [
    { x: 0, y: 0 },
    { x: 200, y: 0 },
  ]);
  assert.deepEqual(visibleStrokePath(path, 75, 'normal'), [
    { x: 0, y: 0 },
    { x: 300, y: 0 },
  ]);
});

test('reverse open paths run from last vertex to first', () => {
  assert.deepEqual(
    visibleStrokePath(
      [
        { x: 0, y: 0 },
        { x: 30, y: 0 },
        { x: 30, y: 10 },
      ],
      50,
      'reverse',
    ),
    [
      { x: 30, y: 10 },
      { x: 30, y: 0 },
      { x: 20, y: 0 },
    ],
  );
});

test('closed paths preserve their first vertex while reversing segment order', () => {
  const triangle = [
    { x: 0, y: 0 },
    { x: 4, y: 0 },
    { x: 4, y: 3 },
  ];
  const partialReverse = visibleStrokePath(triangle, 25, 'reverse', true);
  assert.deepEqual(partialReverse[0], { x: 0, y: 0 });
  assert.ok(Math.abs(partialReverse[1]!.x - 2.4) < 1e-8);
  assert.ok(Math.abs(partialReverse[1]!.y - 1.8) < 1e-8);
  assert.deepEqual(visibleStrokePath(triangle, 100, 'reverse', true), [
    { x: 0, y: 0 },
    { x: 4, y: 3 },
    { x: 4, y: 0 },
    { x: 0, y: 0 },
  ]);
});

test('zero length segments, coincident points, and out-of-range values are safe', () => {
  const path = [
    { x: 0, y: 0 },
    { x: 0, y: 0 },
    { x: 5, y: 0 },
  ];
  assert.deepEqual(visibleStrokePath(path, 50, 'normal'), [
    { x: 0, y: 0 },
    { x: 2.5, y: 0 },
  ]);
  assert.deepEqual(
    visibleStrokePath(
      [
        { x: 1, y: 1 },
        { x: 1, y: 1 },
      ],
      80,
      'normal',
    ),
    [],
  );
  assert.deepEqual(visibleStrokePath(path, 0, 'normal'), []);
  assert.deepEqual(visibleStrokePath(path, 150, 'normal'), [
    { x: 0, y: 0 },
    { x: 5, y: 0 },
  ]);
});
