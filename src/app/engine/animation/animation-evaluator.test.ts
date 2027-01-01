import assert from 'node:assert/strict';
import test from 'node:test';
import { createDemoProject } from '../../core/models/demo-project';
import { parseProjectData } from '../../core/models/project-migration';
import { findAnimationConflict } from './animation-conflicts';
import { evaluateScene, interpolateNumericKeyframes } from './animation-evaluator';
import { createAnimationKeyframePair } from './animation-keyframes';
import { sampleFollowPath } from './path-geometry';

test('evaluation at the same time is deterministic and leaves base data unchanged', () => {
  const project = createDemoProject();
  const original = structuredClone(project.objects);
  assert.deepEqual(evaluateScene(project, 1.5), evaluateScene(project, 1.5));
  assert.deepEqual(project.objects, original);
});

test('path progress follows transformed paths by arc length and animates deterministically', () => {
  const project = createDemoProject();
  const support = {
    ...project.objects[0]!,
    id: 'support',
    kind: 'polyline' as const,
    x: 100,
    y: 50,
    width: 100,
    height: 100,
    visible: false,
    geometryPoints: [
      { id: 'p0', x: 0, y: 0 },
      { id: 'p1', x: 100, y: 0 },
      { id: 'p2', x: 100, y: 300 },
    ],
  };
  const follower = {
    ...project.objects[1]!,
    id: 'follower',
    kind: 'circle' as const,
    x: -40,
    y: 15,
    pathTargetId: support.id,
    pathProgress: 0,
    pathDirection: 'normal' as 'normal' | 'reverse',
    pathOrientation: 'tangent' as const,
    pivotOffsetX: 8,
    pivotOffsetY: -3,
  };
  project.objects = [support, follower];
  project.actions = [
    {
      id: 'path-track',
      target: follower.id,
      kind: 'pathProgress',
      start: 0,
      duration: 10,
      from: [0],
      to: [200],
      ease: 'linear',
      locked: false,
      keyframes: [
        { id: 'path-start', time: 0, value: [0] },
        { id: 'path-end', time: 10, value: [200] },
      ],
    },
  ];

  const at = (time: number) => evaluateScene(project, time).find((object) => object.id === follower.id)!;
  const quarter = at(2.5);
  const expectedQuarter = sampleFollowPath(support, 50, 'normal')!;
  assert.ok(Math.abs(quarter.pathProgress! - 50) < 1e-8);
  assert.ok(Math.abs(quarter.x + quarter.pivotOffsetX! - expectedQuarter.x) < 1e-8);
  assert.ok(Math.abs(quarter.y + quarter.pivotOffsetY! - expectedQuarter.y) < 1e-8);
  assert.ok(
    Math.abs(
      quarter.rotation - (Math.atan2(expectedQuarter.tangentY, expectedQuarter.tangentX) * 180) / Math.PI,
    ) < 1e-8,
  );
  const half = at(5);
  const expectedHalf = sampleFollowPath(support, 100, 'normal')!;
  assert.ok(Math.abs(half.x + half.pivotOffsetX! - expectedHalf.x) < 1e-8);
  assert.ok(Math.abs(half.y + half.pivotOffsetY! - expectedHalf.y) < 1e-8);
  assert.deepEqual(
    at(7.5),
    evaluateScene(project, 7.5).find((object) => object.id === follower.id),
  );
  assert.equal(at(10).pathProgress, 200);
  assert.deepEqual(project.objects[1]?.pathProgress, 0, 'evaluation must not mutate saved base data');
});

test('closed paths preserve intentional revolutions and reverse direction deterministically', () => {
  const project = createDemoProject();
  const support = {
    ...project.objects[0]!,
    id: 'closed-support',
    kind: 'rect' as const,
    x: 40,
    y: 60,
    width: 100,
    height: 50,
    geometryPoints: [],
  };
  const follower = {
    ...project.objects[1]!,
    id: 'closed-follower',
    kind: 'circle' as const,
    pathTargetId: support.id,
    pathProgress: 0,
    pathDirection: 'normal' as 'normal' | 'reverse',
    pathOrientation: 'fixed' as const,
  };
  project.objects = [support, follower];
  const atProgress = (progress: number, direction: 'normal' | 'reverse' = 'normal') => {
    follower.pathProgress = progress;
    follower.pathDirection = direction;
    return evaluateScene(project, 0).find((object) => object.id === follower.id)!;
  };
  const start = atProgress(0);
  const oneTurn = atProgress(100);
  const twoTurns = atProgress(200);
  assert.deepEqual([oneTurn.x, oneTurn.y], [start.x, start.y]);
  assert.deepEqual([twoTurns.x, twoTurns.y], [start.x, start.y]);
  const reverseQuarter = atProgress(25, 'reverse');
  const normalQuarter = atProgress(25);
  assert.notDeepEqual([reverseQuarter.x, reverseQuarter.y], [normalQuarter.x, normalQuarter.y]);
  const negativeQuarter = atProgress(-25);
  assert.deepEqual([negativeQuarter.x, negativeQuarter.y], [reverseQuarter.x, reverseQuarter.y]);
});

test('Text on Path offset, distance, and spacing use independent deterministic keyframes', () => {
  const project = createDemoProject();
  const support = { ...project.objects[0]!, id: 'text-path-support', kind: 'line' as const };
  const text = {
    ...project.objects[1]!,
    id: 'text-path-text',
    kind: 'text' as const,
    textPathTargetId: support.id,
    textPathOffset: -25,
    textPathDistance: 12,
    textPathSpacing: 0,
  };
  project.objects = [support, text];
  project.actions = [
    {
      id: 'text-path-offset-action',
      target: text.id,
      kind: 'textPathOffset',
      start: 0,
      duration: 10,
      from: [-25],
      to: [175],
      ease: 'linear',
      locked: false,
      keyframes: [
        { id: 'offset-start', time: 0, value: [-25] },
        { id: 'offset-end', time: 10, value: [175] },
      ],
    },
    {
      id: 'text-path-distance-action',
      target: text.id,
      kind: 'textPathDistance',
      start: 0,
      duration: 10,
      from: [12],
      to: [-8],
      ease: 'linear',
      locked: false,
      keyframes: [
        { id: 'distance-start', time: 0, value: [12] },
        { id: 'distance-end', time: 10, value: [-8] },
      ],
    },
    {
      id: 'text-path-spacing-action',
      target: text.id,
      kind: 'textPathSpacing',
      start: 0,
      duration: 10,
      from: [0],
      to: [6],
      ease: 'linear',
      locked: false,
      keyframes: [
        { id: 'spacing-start', time: 0, value: [0] },
        { id: 'spacing-end', time: 10, value: [6] },
      ],
    },
    {
      id: 'text-path-rotation-action',
      target: text.id,
      kind: 'rotate',
      start: 0,
      duration: 10,
      from: [0],
      to: [90],
      ease: 'linear',
      locked: false,
      keyframes: [
        { id: 'rotation-start', time: 0, value: [0] },
        { id: 'rotation-end', time: 10, value: [90] },
      ],
    },
  ];

  const atHalf = evaluateScene(project, 5).find((object) => object.id === text.id)!;
  assert.deepEqual([atHalf.textPathOffset, atHalf.textPathDistance, atHalf.textPathSpacing], [75, 2, 3]);
  assert.equal(atHalf.rotation, 45, 'rotation remains an active transform on the path text');
  assert.deepEqual(
    evaluateScene(project, 5).find((object) => object.id === text.id),
    atHalf,
    'absolute-time evaluation remains deterministic',
  );
  assert.deepEqual(
    [text.textPathOffset, text.textPathDistance, text.textPathSpacing],
    [-25, 12, 0],
    'evaluating the tracks does not change saved base properties',
  );
});

test('group transforms are included in hidden path supports and follower pivots remain anchored', () => {
  const project = createDemoProject();
  const group = {
    ...project.objects[0]!,
    id: 'path-group',
    kind: 'group' as const,
    x: 300,
    y: 200,
    width: 100,
    height: 100,
    rotation: 90,
    scaleX: 2,
    scaleY: 2,
  };
  const support = {
    ...project.objects[1]!,
    id: 'group-support',
    kind: 'line' as const,
    parentId: group.id,
    x: 0,
    y: 0,
    visible: false,
    geometryPoints: [
      { id: 'start', x: 0, y: 0 },
      { id: 'end', x: 100, y: 0 },
    ],
  };
  const follower = {
    ...project.objects[2]!,
    id: 'group-follower',
    parentId: group.id,
    kind: 'circle' as const,
    pivotX: 25,
    pivotY: 70,
    pivotOffsetX: 12,
    pivotOffsetY: -8,
    pathTargetId: support.id,
    pathProgress: 50,
    pathDirection: 'normal' as const,
    pathOrientation: 'tangent' as const,
  };
  project.objects = [group, support, follower];

  const evaluated = evaluateScene(project, 0);
  const evaluatedSupport = evaluated.find((object) => object.id === support.id)!;
  const evaluatedFollower = evaluated.find((object) => object.id === follower.id)!;
  const expected = sampleFollowPath(evaluatedSupport, 50, 'normal')!;
  assert.ok(Math.abs(evaluatedFollower.x + evaluatedFollower.pivotOffsetX! - expected.x) < 1e-8);
  assert.ok(Math.abs(evaluatedFollower.y + evaluatedFollower.pivotOffsetY! - expected.y) < 1e-8);
  assert.equal(evaluatedFollower.rotation, 90, 'the support parent rotation affects tangent orientation');
  assert.equal(evaluatedSupport.visible, false);
  assert.equal(evaluatedFollower.visible, true);
});

test('z-index keyframes use deterministic step interpolation and alter render order only within siblings', () => {
  const project = createDemoProject();
  const first = { ...project.objects[0]!, id: 'back', zIndex: -4, stackOrder: 0 };
  const second = { ...project.objects[1]!, id: 'animated', zIndex: 2, stackOrder: 1 };
  const third = { ...project.objects[2]!, id: 'front', zIndex: 9, stackOrder: 2 };
  project.objects = [first, second, third];
  project.actions = [
    {
      id: 'animated-z',
      target: 'animated',
      kind: 'zIndex',
      start: 0,
      duration: 8,
      from: [2],
      to: [-4],
      ease: 'linear',
      locked: false,
      keyframes: [
        { id: 'z0', time: 0, value: [2] },
        { id: 'z4', time: 4, value: [-5] },
        { id: 'z8', time: 8, value: [10] },
      ],
    },
  ];

  const orderAt = (time: number) => evaluateScene(project, time).map((object) => object.id);
  assert.deepEqual(orderAt(0), ['back', 'animated', 'front']);
  assert.deepEqual(orderAt(3.999), ['back', 'animated', 'front']);
  assert.deepEqual(orderAt(4), ['animated', 'back', 'front']);
  assert.deepEqual(orderAt(7.999), ['animated', 'back', 'front']);
  assert.deepEqual(orderAt(8), ['back', 'front', 'animated']);
  assert.deepEqual(orderAt(4), orderAt(4), 'scrubbing direction does not influence evaluated stacking');
});

test('group stacking is relative to each parent and cannot be bypassed by a child Z-index', () => {
  const project = createDemoProject();
  const groupA = { ...project.objects[0]!, id: 'group-a', kind: 'group' as const, zIndex: 0, stackOrder: 0 };
  const child = { ...project.objects[1]!, id: 'child', parentId: 'group-a', zIndex: 1000, stackOrder: 0 };
  const groupB = { ...project.objects[2]!, id: 'group-b', kind: 'group' as const, zIndex: 1, stackOrder: 1 };
  project.objects = [groupA, child, groupB];

  assert.deepEqual(
    evaluateScene(project, 0).map((object) => object.id),
    ['group-a', 'child', 'group-b'],
  );
});

test('nested groups compose transforms, opacity, visibility, and lifetime without mutating local values', () => {
  const project = createDemoProject();
  const leaf = { ...project.objects[0]!, id: 'group-leaf', x: 20, y: 0, opacity: 0.8, parentId: 'inner' };
  const outer = {
    ...project.objects[1]!,
    id: 'outer',
    kind: 'group' as const,
    x: 100,
    y: 100,
    width: 100,
    height: 100,
    rotation: 90,
    scaleX: 2,
    scaleY: 2,
    opacity: 0.5,
    lifetimeStart: 1,
    lifetimeEnd: 4,
    lifetimeEndLinked: false,
  };
  const inner = {
    ...outer,
    id: 'inner',
    x: 10,
    y: 0,
    rotation: 90,
    scaleX: 1,
    scaleY: 1,
    opacity: 0.5,
    lifetimeStart: 0,
    lifetimeEnd: undefined,
    lifetimeEndLinked: true,
    parentId: 'outer',
  };
  project.objects = [outer, inner, leaf];

  const state = evaluateScene(project, 2).find((object) => object.id === leaf.id)!;
  assert.ok(Math.abs(state.x - 60) < 1e-10);
  assert.ok(Math.abs(state.y - 120) < 1e-10);
  assert.equal(state.rotation, 180);
  assert.equal(state.scaleX, 2);
  assert.equal(state.scaleY, 2);
  assert.equal(state.opacity, 0.2);
  assert.equal(state.visible, true);
  assert.equal(evaluateScene(project, 0.5).find((object) => object.id === leaf.id)?.visible, false);
  assert.equal(evaluateScene(project, 4).find((object) => object.id === leaf.id)?.visible, false);
  assert.equal(project.objects[2]?.x, 20);
  assert.equal(project.objects[2]?.opacity, 0.8);
});

test('group visibility composes with each descendant visibility without changing local flags', () => {
  const project = createDemoProject();
  const first = { ...project.objects[0]!, id: 'first', parentId: 'outer', visible: true };
  const individuallyHidden = {
    ...project.objects[1]!,
    id: 'individually-hidden',
    parentId: 'inner',
    visible: false,
  };
  const outer = { ...project.objects[1]!, id: 'outer', kind: 'group' as const, visible: false };
  const inner = {
    ...project.objects[1]!,
    id: 'inner',
    kind: 'group' as const,
    parentId: 'outer',
    visible: true,
  };
  const second = { ...project.objects[2]!, id: 'second', parentId: 'inner', visible: true };
  project.objects = [outer, inner, first, individuallyHidden, second];

  const hiddenStates = evaluateScene(project, 0);
  assert.equal(hiddenStates.find((object) => object.id === 'outer')?.visible, false);
  assert.equal(hiddenStates.find((object) => object.id === 'inner')?.visible, false);
  assert.equal(hiddenStates.find((object) => object.id === 'first')?.visible, false);
  assert.equal(hiddenStates.find((object) => object.id === 'individually-hidden')?.visible, false);

  outer.visible = true;
  const restoredStates = evaluateScene(project, 0);
  assert.equal(restoredStates.find((object) => object.id === 'inner')?.visible, true);
  assert.equal(restoredStates.find((object) => object.id === 'first')?.visible, true);
  assert.equal(restoredStates.find((object) => object.id === 'second')?.visible, true);
  assert.equal(restoredStates.find((object) => object.id === 'individually-hidden')?.visible, false);
  assert.equal(individuallyHidden.visible, false);
});

test('text progress uses keyframes deterministically and does not change legacy text content', () => {
  const project = createDemoProject();
  const object = {
    ...project.objects[0]!,
    id: 'text-object',
    kind: 'text' as const,
    text: 'Graphemes',
    textProgress: 100,
  };
  project.objects = [object];
  project.actions = [
    {
      id: 'text-progress',
      target: object.id,
      kind: 'textProgress',
      start: 0,
      duration: 2,
      from: [100],
      to: [0],
      ease: 'linear',
      keyframes: [
        { id: 'text-start', time: 0, value: [100] },
        { id: 'text-end', time: 2, value: [0] },
      ],
    },
  ];
  const base = structuredClone(project.objects);
  const halfway = evaluateScene(project, 1)[0]!;
  assert.equal(halfway.textProgress, 50);
  assert.equal(halfway.text, 'Graphemes');
  assert.deepEqual(evaluateScene(project, 1), evaluateScene(project, 1));
  assert.deepEqual(project.objects, base);
});

test('object lifetime is evaluated at exact inclusive-start and exclusive-end boundaries', () => {
  const project = createDemoProject();
  const object = project.objects[0]!;
  object.lifetimeStart = 1;
  object.lifetimeEnd = 3;
  object.lifetimeEndLinked = false;
  object.opacity = 0.8;
  project.actions = [
    {
      id: 'lifetime-fade',
      target: object.id,
      kind: 'fade',
      start: 0,
      duration: 4,
      from: [0.2],
      to: [0.8],
      ease: 'linear',
    },
  ];
  const evaluateVisibility = (time: number) =>
    evaluateScene(project, time).find((item) => item.id === object.id)!;
  assert.equal(evaluateVisibility(0.999).visible, false);
  assert.equal(evaluateVisibility(1).visible, true);
  assert.equal(evaluateVisibility(2.999).visible, true);
  assert.equal(evaluateVisibility(3).visible, false);
  assert.ok(Math.abs(evaluateVisibility(1).opacity - 0.35) < 1e-10);
  assert.equal(evaluateVisibility(0).opacity, 0.2);
  assert.equal(evaluateVisibility(4).opacity, 0.8);
});

test('linked lifetime follows composition duration and visibility remains independent of evaluation order', () => {
  const project = createDemoProject();
  const object = project.objects[0]!;
  object.lifetimeStart = 2;
  object.lifetimeEndLinked = true;
  project.duration = 4;
  const visible = evaluateScene(project, 3).find((item) => item.id === object.id)?.visible;
  const hiddenAtEnd = evaluateScene(project, 4).find((item) => item.id === object.id)?.visible;
  const hiddenBefore = evaluateScene(project, 1).find((item) => item.id === object.id)?.visible;
  assert.equal(visible, true);
  assert.equal(hiddenAtEnd, false);
  assert.equal(hiddenBefore, false);
  project.duration = 6;
  assert.equal(evaluateScene(project, 5).find((item) => item.id === object.id)?.visible, true);
});

test('explicit lifetime end survives composition shrink and reappears after extension', () => {
  const project = createDemoProject();
  const object = project.objects[0]!;
  object.lifetimeStart = 2;
  object.lifetimeEnd = 8;
  object.lifetimeEndLinked = false;
  project.duration = 4;
  assert.equal(evaluateScene(project, 3).find((item) => item.id === object.id)?.visible, true);
  assert.equal(evaluateScene(project, 4).find((item) => item.id === object.id)?.visible, false);
  project.duration = 10;
  assert.equal(evaluateScene(project, 7.999).find((item) => item.id === object.id)?.visible, true);
  assert.equal(evaluateScene(project, 8).find((item) => item.id === object.id)?.visible, false);
  assert.equal(object.lifetimeEnd, 8, 'composition resizing does not rewrite the explicit end value');
});

test('move interpolation combines with rotation and scale actions on another object', () => {
  const project = createDemoProject();
  const frame = evaluateScene(project, 1.5);
  const card = frame.find((object) => object.id === 'card');
  const orb = frame.find((object) => object.id === 'orb');
  assert.ok(card && card.x > 320 && card.x < 750);
  assert.ok(orb && orb.rotation > 0 && orb.scaleX > 0.5);
});

test('stroke progress evaluates multiple absolute-time keyframes without mutating its base object', () => {
  const project = createDemoProject();
  const object = project.objects.find((item) => item.id === 'card');
  assert.ok(object);
  object.strokeProgress = 100;
  project.actions = [
    {
      id: 'stroke-progress-track',
      target: object.id,
      kind: 'stroke',
      start: 0,
      duration: 2,
      from: [0],
      to: [50],
      ease: 'linear',
      keyframes: [
        { id: 'stroke-frame-start', time: 0, value: [0] },
        { id: 'stroke-frame-full', time: 1, value: [100] },
        { id: 'stroke-frame-end', time: 2, value: [50] },
      ],
    },
  ];
  const original = structuredClone(object);
  for (const [time, expected] of [
    [0, 0],
    [0.5, 50],
    [1, 100],
    [1.5, 75],
    [2, 50],
    [3, 50],
  ]) {
    assert.equal(
      evaluateScene(project, time).find((item) => item.id === object.id)?.strokeProgress,
      expected,
    );
  }
  assert.deepEqual(object, original);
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

test('Bezier tangent keyframes evaluate deterministically and enforce aligned and symmetric modes', () => {
  const project = createDemoProject();
  const object = structuredClone(project.objects[0]!);
  object.id = 'animated-bezier';
  object.kind = 'bezier';
  object.geometryPoints = [
    { id: 'start', x: 0, y: 0, outgoingTangent: { id: 'start-out', x: 10, y: 0 } },
    {
      id: 'middle',
      x: 50,
      y: 20,
      incomingTangent: { id: 'middle-in', x: -5, y: 0 },
      outgoingTangent: { id: 'middle-out', x: 10, y: 0 },
      tangentMode: 'aligned',
    },
    { id: 'end', x: 100, y: 0, incomingTangent: { id: 'end-in', x: -10, y: 0 } },
  ];
  project.objects = [object];
  project.actions = [
    {
      id: 'tangent-animation',
      target: object.id,
      kind: 'point',
      pointId: 'middle',
      property: 'outgoingTangent',
      handleId: 'middle-out',
      start: 0,
      duration: 2,
      locked: false,
      keyframes: [
        { id: 'tangent-start', time: 0, value: [10, 0] },
        { id: 'tangent-end', time: 2, value: [0, 20] },
      ],
    },
  ];
  const initial = evaluateScene(project, 0).find((item) => item.id === object.id)?.geometryPoints?.[1];
  const halfway = evaluateScene(project, 1).find((item) => item.id === object.id)?.geometryPoints?.[1];
  assert.deepEqual([initial?.outgoingTangent?.x, initial?.outgoingTangent?.y], [10, 0]);
  assert.deepEqual([halfway?.outgoingTangent?.x, halfway?.outgoingTangent?.y], [5, 10]);
  assert.ok(Math.abs((halfway?.incomingTangent?.x ?? 0) + Math.sqrt(5)) < 1e-8);
  assert.ok(Math.abs((halfway?.incomingTangent?.y ?? 0) + 2 * Math.sqrt(5)) < 1e-8);
  for (const progress of [0, 0.25, 0.5, 0.75, 1]) {
    const point = evaluateScene(project, progress * 2).find((item) => item.id === object.id)
      ?.geometryPoints?.[1];
    assert.ok(Math.abs((point?.outgoingTangent?.x ?? 0) - 10 * (1 - progress)) < 1e-8);
    assert.ok(Math.abs((point?.outgoingTangent?.y ?? 0) - 20 * progress) < 1e-8);
  }
  assert.deepEqual(
    evaluateScene(project, 1).find((item) => item.id === object.id),
    evaluateScene(project, 1).find((item) => item.id === object.id),
    'scrubbing to the same time produces the same tangent state',
  );

  const middlePoint = object.geometryPoints[1]!;
  middlePoint.tangentMode = 'symmetric';
  const symmetric = evaluateScene(project, 1).find((item) => item.id === object.id)?.geometryPoints?.[1];
  assert.equal(
    Math.hypot(symmetric?.incomingTangent?.x ?? 0, symmetric?.incomingTangent?.y ?? 0),
    Math.hypot(5, 10),
  );
  assert.deepEqual([symmetric?.incomingTangent?.x, symmetric?.incomingTangent?.y], [-5, -10]);
});

test('Bezier anchor and tangent animations combine without changing base geometry', () => {
  const project = createDemoProject();
  const object = structuredClone(project.objects[0]!);
  object.id = 'bezier-combo';
  object.kind = 'bezier';
  object.geometryPoints = [
    { id: 'anchor', x: 10, y: 20, outgoingTangent: { id: 'handle', x: 5, y: 0 } },
    { id: 'end', x: 40, y: 20, incomingTangent: { id: 'end-handle', x: -5, y: 0 } },
  ];
  project.objects = [object];
  project.actions = [
    {
      id: 'anchor-position',
      target: object.id,
      kind: 'point',
      pointId: 'anchor',
      property: 'position',
      start: 0,
      duration: 1,
      locked: false,
      keyframes: [
        { id: 'position-a', time: 0, value: [10, 20] },
        { id: 'position-b', time: 1, value: [30, 40] },
      ],
    },
    {
      id: 'handle-vector',
      target: object.id,
      kind: 'point',
      pointId: 'anchor',
      property: 'outgoingTangent',
      handleId: 'handle',
      start: 0,
      duration: 1,
      locked: false,
      keyframes: [
        { id: 'handle-a', time: 0, value: [5, 0] },
        { id: 'handle-b', time: 1, value: [0, 15] },
      ],
    },
  ];
  const original = structuredClone(object.geometryPoints);
  const evaluated = evaluateScene(project, 0.5).find((item) => item.id === object.id)?.geometryPoints?.[0];
  assert.deepEqual([evaluated?.x, evaluated?.y], [20, 30]);
  assert.deepEqual([evaluated?.outgoingTangent?.x, evaluated?.outgoingTangent?.y], [2.5, 7.5]);
  assert.deepEqual(object.geometryPoints, original, 'evaluation leaves base geometry unchanged');
});

test('Bezier tangent identities and animation metadata survive project JSON round trips', () => {
  const project = createDemoProject();
  const object = structuredClone(project.objects[0]!);
  object.id = 'persisted-bezier';
  object.kind = 'bezier';
  object.geometryPoints = [
    { id: 'persisted-start', x: 0, y: 0, outgoingTangent: { id: 'persisted-out', x: 8, y: 2 } },
    { id: 'persisted-end', x: 40, y: 20, incomingTangent: { id: 'persisted-in', x: -8, y: -2 } },
  ];
  project.objects = [object];
  project.actions = [
    {
      id: 'persisted-tangent-animation',
      target: object.id,
      kind: 'point',
      pointId: 'persisted-start',
      property: 'outgoingTangent',
      handleId: 'persisted-out',
      start: 0,
      duration: 1,
      locked: true,
      keyframes: [
        { id: 'persisted-key-a', time: 0, value: [8, 2] },
        { id: 'persisted-key-b', time: 1, value: [4, 6] },
      ],
    },
  ];
  const restored = parseProjectData(JSON.parse(JSON.stringify(project)));
  const expected = structuredClone(project);
  expected.objects[0]!.strokeProgress = 100;
  expected.objects[0]!.strokeDirection = 'normal';
  expected.objects[0]!.zIndex = 0;
  expected.objects[0]!.stackOrder = 0;
  assert.deepEqual(restored, expected);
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
  assert.equal(migrated.version, 5);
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

test('legacy projects stay transparent while configured composition backgrounds persist', () => {
  const project = structuredClone(createDemoProject());
  project.backgroundColor = undefined;
  const legacy = { ...project, version: 2 };
  const migrated = parseProjectData(legacy);
  assert.equal(migrated.backgroundColor, null);

  project.backgroundColor = '#26384a';
  assert.equal(parseProjectData(JSON.parse(JSON.stringify(project))).backgroundColor, '#26384a');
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

test('point animation conflicts are isolated per geometry point', () => {
  const project = createDemoProject();
  const track = {
    id: 'point-a',
    target: 'line',
    pointId: 'A',
    kind: 'point' as const,
    start: 0,
    duration: 2,
    locked: false,
    keyframes: [
      { id: 'a1', time: 0, value: [0, 0] as [number, number] },
      { id: 'a2', time: 2, value: [5, 5] as [number, number] },
    ],
  };
  project.actions = [track];
  assert.equal(
    findAnimationConflict(project.actions, {
      id: 'point-b',
      target: 'line',
      pointId: 'B',
      kind: 'point',
      start: 0.5,
      duration: 1,
    }),
    undefined,
  );
  assert.equal(
    findAnimationConflict(project.actions, {
      id: 'point-a-next',
      target: 'line',
      pointId: 'A',
      kind: 'point',
      start: 0.5,
      duration: 1,
    }),
    track,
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

test('geometry point tracks interpolate independently and compose with global rotation', () => {
  const project = createDemoProject();
  const line = structuredClone(project.objects[0]!);
  line.id = 'animated-line';
  line.kind = 'line';
  line.width = 100;
  line.height = 0;
  line.geometryPoints = [
    { id: 'point-a', x: 0, y: 0 },
    { id: 'point-b', x: 100, y: 0 },
  ];
  project.objects.push(line);
  project.actions = [
    {
      id: 'point-b-motion',
      target: line.id,
      pointId: 'point-b',
      kind: 'point',
      start: 0,
      duration: 2,
      locked: false,
      keyframes: [
        { id: 'point-b-start', time: 0, value: [100, 0] },
        { id: 'point-b-end', time: 2, value: [100, 80] },
      ],
    },
    {
      id: 'point-a-motion',
      target: line.id,
      pointId: 'point-a',
      kind: 'point',
      start: 1,
      duration: 1,
      locked: false,
      keyframes: [
        { id: 'point-a-start', time: 1, value: [0, 0] },
        { id: 'point-a-end', time: 2, value: [20, 0] },
      ],
    },
    {
      id: 'line-rotation',
      target: line.id,
      kind: 'rotate',
      start: 0,
      duration: 2,
      from: [0],
      to: [90],
      ease: 'linear',
      keyframes: [
        { id: 'rotation-start', time: 0, value: [0] },
        { id: 'rotation-end', time: 2, value: [90] },
      ],
    },
  ];

  const atStart = evaluateScene(project, 0).find((item) => item.id === line.id);
  const halfway = evaluateScene(project, 1).find((item) => item.id === line.id);
  const atEnd = evaluateScene(project, 2).find((item) => item.id === line.id);
  assert.deepEqual(
    atStart?.geometryPoints?.map(({ x, y }) => [x, y]),
    [
      [0, 0],
      [100, 0],
    ],
  );
  assert.deepEqual(
    halfway?.geometryPoints?.map(({ x, y }) => [x, y]),
    [
      [0, 0],
      [100, 40],
    ],
  );
  assert.deepEqual(
    atEnd?.geometryPoints?.map(({ x, y }) => [x, y]),
    [
      [20, 0],
      [100, 80],
    ],
  );
  assert.equal(halfway?.rotation, 45);
  assert.deepEqual(
    line.geometryPoints?.map(({ x, y }) => [x, y]),
    [
      [0, 0],
      [100, 0],
    ],
  );
});

test('version 2 geometry tuples migrate to stable point identifiers', () => {
  const project = createDemoProject();
  project.version = 2 as 5;
  project.objects[0]!.kind = 'line';
  project.objects[0]!.width = 100;
  project.objects[0]!.height = 20;
  project.objects[0]!.geometryPoints = [
    [0, 0],
    [100, 20],
  ] as unknown as (typeof project.objects)[number]['geometryPoints'];
  const loaded = parseProjectData(JSON.parse(JSON.stringify(project)) as unknown);
  assert.equal(loaded.version, 5);
  assert.deepEqual(
    loaded.objects[0]?.geometryPoints?.map(({ x, y }) => [x, y]),
    [
      [0, 0],
      [100, 20],
    ],
  );
  assert.ok(loaded.objects[0]?.geometryPoints?.every((point) => point.id.length > 0));
});

test('polyline point animations evaluate by stable IDs and persist without a model migration', () => {
  const project = createDemoProject();
  const polyline = project.objects[0]!;
  polyline.id = 'science-polyline';
  polyline.kind = 'polyline';
  polyline.name = 'Polyligne 1';
  polyline.width = 120;
  polyline.height = 80;
  polyline.geometryPoints = [
    { id: 'vertex-a', x: 0, y: 0 },
    { id: 'vertex-b', x: 30, y: 20 },
    { id: 'vertex-c', x: 60, y: 40 },
    { id: 'vertex-d', x: 90, y: 60 },
    { id: 'vertex-e', x: 120, y: 80 },
  ];
  project.actions = [
    {
      id: 'vertex-c-animation',
      target: polyline.id,
      pointId: 'vertex-c',
      kind: 'point',
      start: 0,
      duration: 2,
      locked: false,
      keyframes: [
        { id: 'vertex-c-start', time: 0, value: [60, 40] },
        { id: 'vertex-c-end', time: 2, value: [60, 100] },
      ],
    },
  ];
  const basePoints = structuredClone(polyline.geometryPoints);
  const loaded = parseProjectData(JSON.parse(JSON.stringify(project)) as unknown);
  const middle = evaluateScene(loaded, 1).find((object) => object.id === polyline.id);
  assert.deepEqual(
    middle?.geometryPoints?.map(({ id, x, y }) => [id, x, y]),
    [
      ['vertex-a', 0, 0],
      ['vertex-b', 30, 20],
      ['vertex-c', 60, 70],
      ['vertex-d', 90, 60],
      ['vertex-e', 120, 80],
    ],
  );
  assert.equal(loaded.objects[0]?.kind, 'polyline');
  assert.deepEqual(loaded.objects[0]?.geometryPoints, basePoints);
  assert.equal(loaded.actions[0]?.kind, 'point');
});

test('successive non-overlapping tracks keep the prior point value until the next starts', () => {
  const project = createDemoProject();
  const line = structuredClone(project.objects[0]!);
  line.id = 'sequential-line';
  line.kind = 'line';
  line.geometryPoints = [{ id: 'B', x: 10, y: 0 }];
  project.objects.push(line);
  project.actions = [
    {
      id: 'first-point-track',
      target: line.id,
      pointId: 'B',
      kind: 'point',
      start: 0,
      duration: 1,
      locked: false,
      keyframes: [
        { id: 'first-start', time: 0, value: [10, 0] },
        { id: 'first-end', time: 1, value: [10, 30] },
      ],
    },
    {
      id: 'second-point-track',
      target: line.id,
      pointId: 'B',
      kind: 'point',
      start: 1,
      duration: 1,
      locked: false,
      keyframes: [
        { id: 'second-start', time: 1, value: [10, 30] },
        { id: 'second-end', time: 2, value: [50, 30] },
      ],
    },
  ];
  const middleFirst = evaluateScene(project, 0.5).find((item) => item.id === line.id);
  const between = evaluateScene(project, 1).find((item) => item.id === line.id);
  const middleSecond = evaluateScene(project, 1.5).find((item) => item.id === line.id);
  assert.deepEqual([middleFirst?.geometryPoints?.[0]?.x, middleFirst?.geometryPoints?.[0]?.y], [10, 15]);
  assert.deepEqual([between?.geometryPoints?.[0]?.x, between?.geometryPoints?.[0]?.y], [10, 30]);
  assert.deepEqual([middleSecond?.geometryPoints?.[0]?.x, middleSecond?.geometryPoints?.[0]?.y], [30, 30]);
});
