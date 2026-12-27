import assert from 'node:assert/strict';
import test from 'node:test';
import { createDemoProject } from '../../core/models/demo-project';
import { parseProjectData } from '../../core/models/project-migration';
import { evaluateScene } from '../animation/animation-evaluator';
import { localPointToWorld, pivotCompensationDelta, pivotPercent } from './pivot-transform';

test('pivot compensation preserves transformed points with rotation and non-uniform scale', () => {
  const project = createDemoProject();
  const object = project.objects.find((item) => item.id === 'card');
  assert.ok(object);
  object.rotation = 37;
  object.scaleX = 1.6;
  object.scaleY = 0.65;

  const originalPivot = pivotPercent(object);
  const points = [
    { x: 0, y: 0 },
    { x: object.width, y: 0 },
    { x: object.width, y: object.height },
    { x: 0, y: object.height },
    { x: object.width * 0.3, y: object.height * 0.7 },
  ];
  const originalWorldPoints = points.map((point) => localPointToWorld(object, point));
  const movedPivot = { x: 137, y: -24 };
  const compensation = pivotCompensationDelta(object, originalPivot, movedPivot);
  object.pivotX = movedPivot.x;
  object.pivotY = movedPivot.y;
  object.pivotOffsetX = compensation.x;
  object.pivotOffsetY = compensation.y;

  for (const [index, point] of points.entries()) {
    const transformed = localPointToWorld(object, point);
    assert.ok(Math.abs(transformed.x - originalWorldPoints[index]!.x) < 1e-8);
    assert.ok(Math.abs(transformed.y - originalWorldPoints[index]!.y) < 1e-8);
  }
});

test('position evaluation preserves pivot compensation and project persistence restores it', () => {
  const project = createDemoProject();
  const object = project.objects.find((item) => item.id === 'card');
  assert.ok(object);
  object.rotation = 37;
  object.scaleX = 1.6;
  object.scaleY = 0.65;
  const compensation = pivotCompensationDelta(object, pivotPercent(object), { x: 137, y: -24 });
  object.pivotX = 137;
  object.pivotY = -24;
  object.pivotOffsetX = compensation.x;
  object.pivotOffsetY = compensation.y;
  project.actions = [
    {
      id: 'pivot-position',
      target: object.id,
      kind: 'move',
      start: 0,
      duration: 1,
      locked: false,
      keyframes: [
        { id: 'pivot-position-start', time: 0, value: [object.x, object.y] },
        { id: 'pivot-position-end', time: 1, value: [object.x + 120, object.y - 35] },
      ],
    },
  ];

  const evaluated = evaluateScene(project, 0.5).find((item) => item.id === object.id);
  assert.ok(evaluated);
  assert.equal(evaluated.pivotOffsetX, compensation.x);
  assert.equal(evaluated.pivotOffsetY, compensation.y);
  assert.notEqual(evaluated.x, object.x);

  const saved = parseProjectData(JSON.parse(JSON.stringify(project)));
  const restored = saved.objects.find((item) => item.id === object.id);
  assert.equal(restored?.pivotX, 137);
  assert.equal(restored?.pivotY, -24);
  assert.equal(restored?.pivotOffsetX, compensation.x);
  assert.equal(restored?.pivotOffsetY, compensation.y);
});

test('legacy objects default to a centered and locked pivot', () => {
  const project = createDemoProject();
  const restored = parseProjectData(JSON.parse(JSON.stringify(project)));
  const object = restored.objects[0];
  assert.ok(object);
  assert.deepEqual(pivotPercent(object), { x: 50, y: 50 });
  assert.equal(object.pivotLocked ?? true, true);
});
