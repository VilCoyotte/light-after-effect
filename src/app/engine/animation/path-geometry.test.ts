import assert from 'node:assert/strict';
import test from 'node:test';
import { createDemoProject } from '../../core/models/demo-project';
import { pathLengthForObject, sampleFollowPath } from './path-geometry';
import { localPointToWorld } from '../rendering/pivot-transform';

test('open paths use transformed world-space arc length and reverse from the other endpoint', () => {
  const project = createDemoProject();
  const path = {
    ...project.objects[0]!,
    id: 'arc-length-path',
    kind: 'polyline' as const,
    x: 20,
    y: 30,
    rotation: 90,
    scaleX: 2,
    scaleY: 1,
    geometryPoints: [
      { id: 'a', x: 0, y: 0 },
      { id: 'b', x: 100, y: 0 },
      { id: 'c', x: 100, y: 300 },
    ],
  };
  const midpoint = sampleFollowPath(path, 50, 'normal')!;
  const reverseStart = sampleFollowPath(path, 0, 'reverse')!;
  const normalEnd = sampleFollowPath(path, 100, 'normal')!;
  const expectedMidpoint = localPointToWorld(path, { x: 100, y: 50 });
  assert.ok(Math.abs(midpoint.x - expectedMidpoint.x) < 1e-8);
  assert.ok(Math.abs(midpoint.y - expectedMidpoint.y) < 1e-8);
  assert.ok(Math.abs(midpoint.tangentX + 1) < 1e-8);
  assert.ok(Math.abs(midpoint.tangentY) < 1e-8);
  assert.deepEqual([reverseStart.x, reverseStart.y], [normalEnd.x, normalEnd.y]);
});

test('closed paths accept cumulative progress while open paths clamp to their endpoints', () => {
  const project = createDemoProject();
  const rectangle = { ...project.objects[0]!, id: 'closed', kind: 'rect' as const, width: 100, height: 50 };
  const start = sampleFollowPath(rectangle, 0, 'normal')!;
  assert.deepEqual(sampleFollowPath(rectangle, 100, 'normal'), start);
  assert.deepEqual(sampleFollowPath(rectangle, 200, 'normal'), start);
  const reversed = sampleFollowPath(rectangle, 25, 'reverse')!;
  const negative = sampleFollowPath(rectangle, -25, 'normal')!;
  assert.deepEqual([negative.x, negative.y], [reversed.x, reversed.y]);

  const line = {
    ...rectangle,
    id: 'open',
    kind: 'line' as const,
    geometryPoints: [
      { id: 'start', x: 0, y: 0 },
      { id: 'end', x: 100, y: 0 },
    ],
  };
  assert.deepEqual(sampleFollowPath(line, -25, 'normal'), sampleFollowPath(line, 0, 'normal'));
  assert.deepEqual(sampleFollowPath(line, 125, 'normal'), sampleFollowPath(line, 100, 'normal'));
});

test('Bezier arc-length sampling and arrow support use their complete main stroke geometry', () => {
  const project = createDemoProject();
  const curve = {
    ...project.objects[0]!,
    id: 'curve',
    kind: 'bezier' as const,
    width: 200,
    height: 200,
    geometryPoints: [
      { id: 'a', x: 0, y: 0, outgoingTangent: { id: 'a-out', x: 0, y: 0 } },
      { id: 'b', x: 200, y: 0, incomingTangent: { id: 'b-in', x: 0, y: 200 } },
    ],
  };
  const samples = Array.from({ length: 101 }, (_, index) => sampleFollowPath(curve, index, 'normal')!);
  const quarterDistances = [0, 25, 50, 75].map((start) =>
    samples.slice(start + 1, start + 26).reduce((distance, point, index) => {
      const previous = samples[start + index]!;
      return distance + Math.hypot(point.x - previous.x, point.y - previous.y);
    }, 0),
  );
  assert.ok(Math.max(...quarterDistances) / Math.min(...quarterDistances) < 1.02);
  const parameterMidpoint = localPointToWorld(curve, { x: 100, y: 75 });
  const lengthMidpoint = samples[50]!;
  assert.ok(Math.hypot(lengthMidpoint.x - parameterMidpoint.x, lengthMidpoint.y - parameterMidpoint.y) > 10);

  const arrow = {
    ...curve,
    id: 'arrow',
    kind: 'arrow' as const,
    geometryPoints: [
      { id: 'shaft-start', x: 0, y: 0 },
      { id: 'shaft-end', x: 100, y: 0 },
    ],
  };
  const arrowEnd = sampleFollowPath(arrow, 100, 'normal')!;
  const expectedArrowEnd = localPointToWorld(arrow, { x: 100, y: 0 });
  assert.deepEqual([arrowEnd.x, arrowEnd.y], [expectedArrowEnd.x, expectedArrowEnd.y]);
});

test('path length measures transformed open and closed geometry in composition pixels', () => {
  const project = createDemoProject();
  const line = {
    ...project.objects[0]!,
    id: 'text-path-length-line',
    kind: 'line' as const,
    x: 20,
    y: 30,
    scaleX: 2,
    scaleY: 3,
    rotation: 90,
    geometryPoints: [
      { id: 'start', x: 0, y: 0 },
      { id: 'end', x: 100, y: 0 },
    ],
  };
  assert.equal(pathLengthForObject(line), 200);
  assert.equal(
    pathLengthForObject({ ...line, scaleX: 3 }),
    300,
    'transform changes invalidate cached arc length',
  );

  const rectangle = { ...line, id: 'text-path-length-rect', kind: 'rect' as const, width: 100, height: 50 };
  assert.equal(pathLengthForObject(rectangle), 700);
});
