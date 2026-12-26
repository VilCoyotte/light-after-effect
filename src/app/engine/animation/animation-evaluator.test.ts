import assert from 'node:assert/strict';
import test from 'node:test';
import { createDemoProject } from '../../core/models/demo-project';
import { parseProjectData } from '../../core/models/project-migration';
import { findAnimationConflict } from './animation-conflicts';
import { evaluateScene, interpolateNumericKeyframes } from './animation-evaluator';
import { createAnimationKeyframePair } from './animation-keyframes';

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

test('continuous rotation keyframes preserve signed turns and exact intermediate angles', () => {
  const project = createDemoProject();
  const object = project.objects.find((item) => item.id === 'card');
  assert.ok(object);
  const startingAngle = 23;
  const cases = [90, -90, 180, -180, 270, -270, 360, 450, 720, -720];

  for (const turn of cases) {
    project.actions = [
      {
        id: `rotation-${turn}`,
        target: object.id,
        kind: 'rotate',
        start: 0,
        duration: 4,
        from: [startingAngle],
        to: [startingAngle + turn],
        ease: 'linear',
        keyframes: [
          { id: `rotation-${turn}-start`, time: 0, value: [startingAngle] },
          { id: `rotation-${turn}-end`, time: 4, value: [startingAngle + turn] },
        ],
      },
    ];

    for (const progress of [0, 0.25, 0.5, 0.75, 1]) {
      const evaluated = evaluateScene(project, progress * 4).find((item) => item.id === object.id);
      const expected = startingAngle + turn * progress;
      assert.ok(
        Math.abs((evaluated?.rotation ?? Number.NaN) - expected) < 1e-8,
        `${turn} degrees at ${progress * 100}% should be ${expected} degrees`,
      );
    }
  }
});

test('multiple rotation keyframes and successive rotations remain continuous and deterministic', () => {
  const project = createDemoProject();
  const object = project.objects.find((item) => item.id === 'card');
  assert.ok(object);
  project.actions = [
    {
      id: 'rotation-first',
      target: object.id,
      kind: 'rotate',
      start: 0,
      duration: 2,
      from: [15],
      to: [465],
      ease: 'linear',
      keyframes: [
        { id: 'rotation-first-a', time: 0, value: [15] },
        { id: 'rotation-first-b', time: 1, value: [285] },
        { id: 'rotation-first-c', time: 2, value: [465] },
      ],
    },
    {
      id: 'rotation-second',
      target: object.id,
      kind: 'rotate',
      start: 2,
      duration: 1,
      from: [465],
      to: [-255],
      ease: 'linear',
      keyframes: [
        { id: 'rotation-second-a', time: 2, value: [465] },
        { id: 'rotation-second-b', time: 3, value: [-255] },
      ],
    },
    {
      id: 'rotation-test-move',
      target: object.id,
      kind: 'move',
      start: 0,
      duration: 3,
      locked: false,
      keyframes: [
        { id: 'rotation-test-move-a', time: 0, value: [object.x, object.y] },
        { id: 'rotation-test-move-b', time: 3, value: [object.x + 30, object.y + 45] },
      ],
    },
    {
      id: 'rotation-test-scale',
      target: object.id,
      kind: 'scale',
      start: 0,
      duration: 3,
      from: [1, 1],
      to: [2, 3],
      ease: 'linear',
      keyframes: [
        { id: 'rotation-test-scale-a', time: 0, value: [1, 1] },
        { id: 'rotation-test-scale-b', time: 3, value: [2, 3] },
      ],
    },
  ];

  const firstRotation = evaluateScene(project, 0.5).find((item) => item.id === object.id);
  const firstRotationMiddle = evaluateScene(project, 1.5).find((item) => item.id === object.id);
  const secondRotation = evaluateScene(project, 2.5).find((item) => item.id === object.id);
  assert.equal(firstRotation?.rotation, 150);
  assert.equal(firstRotationMiddle?.rotation, 375);
  assert.equal(secondRotation?.rotation, 105);
  assert.ok(firstRotation && firstRotation.x > object.x && firstRotation.y > object.y);
  assert.ok(firstRotation && firstRotation.scaleX > 1 && firstRotation.scaleY > 1);
  assert.deepEqual(evaluateScene(project, 2.5), evaluateScene(project, 2.5));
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

test('successive movements retain their state and different properties compose at the same time', () => {
  const project = createDemoProject();
  const object = project.objects.find((item) => item.id === 'card');
  assert.ok(object);
  object.x = 10;
  object.y = 20;
  project.actions = [
    {
      id: 'move-first',
      target: object.id,
      kind: 'move',
      start: 0,
      duration: 2,
      locked: false,
      keyframes: [
        { id: 'move-first-a', time: 0, value: [10, 20] },
        { id: 'move-first-b', time: 2, value: [30, 40] },
      ],
    },
    {
      id: 'rotate-simultaneous',
      target: object.id,
      kind: 'rotate',
      start: 1,
      duration: 2,
      from: [0],
      to: [90],
      ease: 'linear',
      keyframes: [
        { id: 'rotate-a', time: 1, value: [0] },
        { id: 'rotate-b', time: 3, value: [90] },
      ],
    },
    {
      id: 'scale-simultaneous',
      target: object.id,
      kind: 'scale',
      start: 1,
      duration: 2,
      from: [1, 1],
      to: [2, 3],
      ease: 'linear',
      keyframes: [
        { id: 'scale-a', time: 1, value: [1, 1] },
        { id: 'scale-b', time: 3, value: [2, 3] },
      ],
    },
    {
      id: 'fade-simultaneous',
      target: object.id,
      kind: 'fade',
      start: 1,
      duration: 2,
      from: [1],
      to: [0],
      ease: 'linear',
      keyframes: [
        { id: 'fade-a', time: 1, value: [1] },
        { id: 'fade-b', time: 3, value: [0] },
      ],
    },
    {
      id: 'move-second',
      target: object.id,
      kind: 'move',
      start: 4,
      duration: 2,
      locked: true,
      keyframes: [
        { id: 'move-second-a', time: 4, value: [30, 40] },
        { id: 'move-second-b', time: 6, value: [60, 80] },
      ],
    },
  ];
  const middle = evaluateScene(project, 2).find((item) => item.id === object.id);
  const gap = evaluateScene(project, 3).find((item) => item.id === object.id);
  const secondMove = evaluateScene(project, 5).find((item) => item.id === object.id);
  assert.deepEqual(
    [middle?.x, middle?.y, middle?.rotation, middle?.scaleX, middle?.scaleY, middle?.opacity],
    [30, 40, 45, 1.5, 2, 0.5],
  );
  assert.deepEqual([gap?.x, gap?.y], [30, 40]);
  assert.deepEqual([secondMove?.x, secondMove?.y], [45, 60]);
  assert.equal(project.objects.find((item) => item.id === object.id)?.x, 10);
});

test('overlapping actions sharing a property are rejected while different properties remain independent', () => {
  const project = createDemoProject();
  const move = project.actions.find((action) => action.kind === 'move');
  assert.ok(move);
  assert.equal(
    findAnimationConflict(project.actions, {
      target: move.target,
      kind: 'shake',
      start: move.start + 0.25,
      duration: 0.5,
    })?.id,
    move.id,
  );
  assert.equal(
    findAnimationConflict(project.actions, {
      target: move.target,
      kind: 'rotate',
      start: move.start,
      duration: move.duration,
    }),
    undefined,
  );
});

test('continuous tween keyframes and individual locks survive project persistence', () => {
  const project = createDemoProject();
  const rotation = project.actions.find((action) => action.kind === 'rotate');
  assert.ok(rotation && rotation.kind === 'rotate');
  rotation.locked = true;
  rotation.keyframes = [
    { id: 'rotation-a', time: rotation.start, value: [...rotation.from] },
    { id: 'rotation-b', time: rotation.start + rotation.duration / 2, value: [45] },
    { id: 'rotation-c', time: rotation.start + rotation.duration, value: [...rotation.to] },
  ];
  const loaded = parseProjectData(JSON.parse(JSON.stringify(project)) as unknown);
  const loadedRotation = loaded.actions.find((action) => action.id === rotation.id);
  assert.ok(loadedRotation && loadedRotation.kind === 'rotate');
  assert.equal(loadedRotation.locked, true);
  assert.deepEqual(loadedRotation.keyframes, rotation.keyframes);
});

test('keyframe pair initialization clones both endpoint values independently', () => {
  const initial: [number, number] = [100, 200];
  const pair = createAnimationKeyframePair(0, 1, initial, initial);
  pair[1].value[0] = 500;
  assert.deepEqual(
    pair.map((frame) => frame.value),
    [
      [100, 200],
      [500, 200],
    ],
  );
  assert.deepEqual(initial, [100, 200]);
  assert.notEqual(pair[0].value, pair[1].value);
});
