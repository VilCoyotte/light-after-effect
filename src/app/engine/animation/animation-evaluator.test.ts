import assert from 'node:assert/strict';
import test from 'node:test';
import { createDemoProject } from '../../core/models/demo-project';
import { parseProjectData } from '../../core/models/project-migration';
import { evaluateScene, interpolateNumericKeyframes } from './animation-evaluator';

test('evaluation at the same time is deterministic and leaves base data unchanged', () => {
  const project = createDemoProject();
  const original = structuredClone(project.objects);
  assert.deepEqual(evaluateScene(project, 1.5), evaluateScene(project, 1.5));
  assert.deepEqual(project.objects, original);
});

test('move interpolation combines with rotation and scale actions on another object', () => {
  const project = createDemoProject();
  const frame = evaluateScene(project, 1.5);
  const card = frame.find((object) => object.id === 'card');
  const orb = frame.find((object) => object.id === 'orb');
  assert.ok(card && card.x > 320 && card.x < 750);
  assert.ok(orb && orb.rotation > 0 && orb.scaleX > 0.5);
});

test('actions preserve their final values after their duration and respect their start time', () => {
  const project = createDemoProject();
  const before = evaluateScene(project, 0.2).find((object) => object.id === 'card');
  const after = evaluateScene(project, 9).find((object) => object.id === 'card');
  assert.equal(before?.x, 320);
  assert.equal(after?.x, 750);
});

test('project data survives JSON serialization', () => {
  const project = createDemoProject();
  assert.deepEqual(JSON.parse(JSON.stringify(project)), project);
});

test('pulse animation preserves the object base scale', () => {
  const project = createDemoProject();
  const orb = project.objects.find((object) => object.id === 'orb');
  assert.ok(orb);
  orb.scaleX = 2;
  orb.scaleY = 3;
  project.actions = [
    {
      id: 'pulse-test',
      target: orb.id,
      kind: 'pulse',
      start: 0,
      duration: 1,
      from: [0.2],
      to: [0.4],
      ease: 'linear',
    },
  ];

  const frame = evaluateScene(project, 0.125).find((object) => object.id === orb.id);
  assert.ok(frame);
  assert.ok(Math.abs(frame.scaleX - 2.225) < 1e-10);
  assert.ok(Math.abs(frame.scaleY - 3.225) < 1e-10);
  assert.equal(orb.scaleX, 2);
  assert.equal(orb.scaleY, 3);
});

test('all supported animation kinds evaluate from absolute time', () => {
  const project = createDemoProject();
  const template = project.objects[0];
  assert.ok(template);
  const kinds = ['move', 'rotate', 'scale', 'fade', 'bounce', 'pulse', 'shake', 'typewriter'] as const;
  project.objects = kinds.map((kind) => ({
    ...structuredClone(template),
    id: kind,
    x: 100,
    y: 100,
    width: 100,
    height: 100,
    scaleX: 2,
    scaleY: 3,
    opacity: 1,
    text: 'ABCDEF',
  }));
  project.actions = [
    {
      id: 'move',
      target: 'move',
      kind: 'move',
      start: 0,
      duration: 1,
      locked: false,
      keyframes: [
        { id: 'move-start', time: 0, value: [100, 100] },
        { id: 'move-end', time: 1, value: [200, 150] },
      ],
    },
    {
      id: 'rotate',
      target: 'rotate',
      kind: 'rotate',
      start: 0,
      duration: 1,
      from: [0],
      to: [90],
      ease: 'linear',
    },
    {
      id: 'scale',
      target: 'scale',
      kind: 'scale',
      start: 0,
      duration: 1,
      from: [2, 3],
      to: [4, 5],
      ease: 'linear',
    },
    { id: 'fade', target: 'fade', kind: 'fade', start: 0, duration: 1, from: [1], to: [0], ease: 'linear' },
    {
      id: 'bounce',
      target: 'bounce',
      kind: 'bounce',
      start: 0,
      duration: 1,
      from: [0],
      to: [10],
      ease: 'linear',
    },
    {
      id: 'pulse',
      target: 'pulse',
      kind: 'pulse',
      start: 0,
      duration: 1,
      from: [0.2],
      to: [0.4],
      ease: 'linear',
    },
    {
      id: 'shake',
      target: 'shake',
      kind: 'shake',
      start: 0,
      duration: 1,
      from: [3, 2],
      to: [10, 5],
      ease: 'linear',
    },
    {
      id: 'typewriter',
      target: 'typewriter',
      kind: 'typewriter',
      start: 0,
      duration: 1,
      from: [0],
      to: [1],
      ease: 'linear',
    },
  ];

  const frames = evaluateScene(project, 0.125);
  const object = (id: string) => frames.find((item) => item.id === id);
  assert.equal(object('move')?.x, 112.5);
  assert.equal(object('rotate')?.rotation, 11.25);
  assert.equal(object('scale')?.scaleX, 2.25);
  assert.equal(object('fade')?.opacity, 0.875);
  const bounced = object('bounce');
  const pulsed = object('pulse');
  const shaken = object('shake');
  assert.ok(bounced && bounced.y < 100);
  assert.ok(pulsed && pulsed.scaleX > 2);
  assert.ok(shaken && shaken.x !== 100);
  assert.equal(object('typewriter')?.text, 'A');
});

test('position keyframes interpolate linearly, clamp at both ends, and support a single frame', () => {
  const project = createDemoProject();
  const card = project.actions.find((action) => action.id === 'a2');
  assert.ok(card?.kind === 'move');
  project.actions = [card];
  card.keyframes = [
    { id: 'last', time: 4, value: [400, 280] },
    { id: 'first', time: 2, value: [100, 80] },
    { id: 'middle', time: 3, value: [250, 160] },
  ];
  const positions = [
    evaluateScene(project, 5).find((item) => item.id === 'card'),
    evaluateScene(project, 0).find((item) => item.id === 'card'),
    evaluateScene(project, 3.5).find((item) => item.id === 'card'),
    evaluateScene(project, 3).find((item) => item.id === 'card'),
  ];
  assert.deepEqual(
    positions.map((item) => [item?.x, item?.y]),
    [
      [400, 280],
      [100, 80],
      [325, 220],
      [250, 160],
    ],
  );
  card.keyframes = [{ id: 'only', time: 3, value: [17, 29] }];
  assert.deepEqual(
    [evaluateScene(project, 0), evaluateScene(project, 9)].map((frame) => {
      const object = frame.find((item) => item.id === 'card');
      return [object?.x, object?.y];
    }),
    [
      [17, 29],
      [17, 29],
    ],
  );
  assert.deepEqual(
    interpolateNumericKeyframes(
      [
        { id: 'vector-start', time: 0, value: [1, 2, 3] },
        { id: 'vector-end', time: 2, value: [5, 6, 7] },
      ],
      1,
    ),
    [3, 4, 5],
  );
});

test('version 1 movement actions migrate to linear position keyframes', () => {
  const legacy = structuredClone(createDemoProject()) as unknown as Record<string, unknown>;
  legacy['version'] = 1;
  const actions = legacy['actions'] as Record<string, unknown>[];
  const moveIndex = actions.findIndex((action) => action['kind'] === 'move');
  actions[moveIndex] = {
    id: 'legacy-move',
    target: 'card',
    kind: 'move',
    start: 1,
    duration: 3,
    from: [20, 30],
    to: [320, 330],
    ease: 'easeInOut',
  };
  legacy['actions'] = [actions[moveIndex]];
  const migrated = parseProjectData(legacy);
  const movement = migrated.actions.find((action) => action.id === 'legacy-move');
  assert.equal(migrated.version, 2);
  assert.ok(movement?.kind === 'move');
  assert.equal(movement.locked, false);
  assert.deepEqual(
    movement.keyframes.map((keyframe) => [keyframe.time, keyframe.value]),
    [
      [1, [20, 30]],
      [4, [320, 330]],
    ],
  );
  assert.deepEqual(
    [evaluateScene(migrated, 0), evaluateScene(migrated, 2.5), evaluateScene(migrated, 5)].map((frame) => {
      const object = frame.find((item) => item.id === 'card');
      return [object?.x, object?.y];
    }),
    [
      [20, 30],
      [170, 180],
      [320, 330],
    ],
  );
});

test('version 2 persists a locked position track and rejects duplicate key times', () => {
  const project = structuredClone(createDemoProject());
  const movement = project.actions.find((action) => action.kind === 'move');
  assert.ok(movement?.kind === 'move');
  movement.locked = true;
  const loaded = parseProjectData(JSON.parse(JSON.stringify(project)) as unknown);
  const loadedMovement = loaded.actions.find((action) => action.kind === 'move');
  assert.ok(loadedMovement?.kind === 'move');
  assert.equal(loadedMovement.locked, true);

  const invalid = structuredClone(project);
  const invalidMovement = invalid.actions.find((action) => action.kind === 'move');
  assert.ok(invalidMovement?.kind === 'move');
  invalidMovement.keyframes[1]!.time = invalidMovement.keyframes[0]!.time;
  assert.throws(() => parseProjectData(invalid), /invalid animation action/i);
});
