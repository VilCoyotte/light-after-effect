import assert from 'node:assert/strict';
import test from 'node:test';
import { parseProjectData } from './project-migration';

const baseProject = {
  version: 3,
  name: 'Migration test',
  width: 1920,
  height: 1080,
  fps: 30,
  duration: 5,
  backgroundColor: null,
  actions: [],
};

function legacyTriangle() {
  return {
    id: 'legacy-triangle',
    name: 'Triangle',
    kind: 'triangle',
    x: 100,
    y: 80,
    width: 120,
    height: 90,
    scaleX: 1,
    scaleY: 1,
    rotation: 0.3,
    opacity: 1,
    color: '#7655ff',
    text: '',
    visible: true,
    locked: false,
    fillEnabled: true,
    strokeEnabled: false,
  };
}

test('older projects default missing object visibility to active', () => {
  const objectWithoutVisibility: Record<string, unknown> = { ...legacyTriangle() };
  delete objectWithoutVisibility['visible'];
  const project = parseProjectData({ ...baseProject, objects: [objectWithoutVisibility] });

  assert.equal(project.objects[0]?.visible, true);
});

test('Text on Path configuration and its ordinary keyframed properties survive project parsing', () => {
  const support = {
    ...legacyTriangle(),
    id: 'text-path-support',
    kind: 'line',
    width: 200,
    height: 1,
    geometryPoints: [
      { id: 'path-start', x: 0, y: 0 },
      { id: 'path-end', x: 200, y: 0 },
    ],
  };
  const text = {
    ...legacyTriangle(),
    id: 'text-path-object',
    kind: 'text',
    text: 'Le Haricot Spatial',
    textPathTargetId: support.id,
    textPathAlignment: 'end',
    textPathOffset: -25,
    textPathDistance: 12,
    textPathSpacing: 3,
    textPathReverse: true,
  };
  const project = parseProjectData({
    ...baseProject,
    version: 4,
    objects: [support, text],
    actions: [
      {
        id: 'text-path-spacing-action',
        target: text.id,
        kind: 'textPathSpacing',
        start: 0,
        duration: 2,
        from: [3],
        to: [8],
        ease: 'linear',
        locked: false,
        keyframes: [
          { id: 'text-spacing-start', time: 0, value: [3] },
          { id: 'text-spacing-end', time: 2, value: [8] },
        ],
      },
    ],
  });

  assert.equal(project.objects[1]?.textPathTargetId, support.id);
  assert.equal(project.objects[1]?.textPathAlignment, 'end');
  assert.equal(project.objects[1]?.textPathOffset, -25);
  assert.equal(project.objects[1]?.textPathDistance, 12);
  assert.equal(project.objects[1]?.textPathSpacing, 3);
  assert.equal(project.objects[1]?.textPathReverse, true);
  assert.equal(project.actions[0]?.kind, 'textPathSpacing');
  if (project.actions[0]?.kind === 'textPathSpacing') {
    assert.deepEqual(
      project.actions[0].keyframes.map((frame) => [frame.time, frame.value[0]]),
      [
        [0, 3],
        [2, 8],
      ],
    );
  }
});

test('follow-path associations and progress tracks persist, including after detaching a path', () => {
  const support = {
    ...legacyTriangle(),
    id: 'support',
    kind: 'polyline',
    geometryPoints: [
      { id: 'p0', x: 0, y: 0 },
      { id: 'p1', x: 100, y: 0 },
    ],
  };
  const follower = {
    ...legacyTriangle(),
    id: 'follower',
    pathTargetId: 'support',
    pathProgress: 200,
    pathDirection: 'reverse',
    pathOrientation: 'tangent',
  };
  const pathTrack = {
    id: 'path-track',
    target: 'follower',
    kind: 'pathProgress',
    start: 0,
    duration: 5,
    from: [0],
    to: [200],
    ease: 'linear',
    locked: false,
    keyframes: [
      { id: 'path-a', time: 0, value: [0] },
      { id: 'path-b', time: 5, value: [200] },
    ],
  };
  const project = parseProjectData({
    ...baseProject,
    version: 4,
    objects: [support, follower],
    actions: [pathTrack],
  });
  const reopened = parseProjectData(JSON.parse(JSON.stringify(project)) as unknown);
  assert.equal(reopened.objects.find((object) => object.id === 'follower')?.pathTargetId, 'support');
  assert.equal(reopened.objects.find((object) => object.id === 'follower')?.pathProgress, 200);
  assert.equal(reopened.actions[0]?.kind, 'pathProgress');

  const detached = { ...reopened.objects.find((object) => object.id === 'follower')! };
  delete detached.pathTargetId;
  const savedDetached = parseProjectData({ ...reopened, objects: [reopened.objects[0], detached] });
  assert.equal(savedDetached.actions[0]?.kind, 'pathProgress');
});

test('follow-path project data rejects missing supports and dependency cycles', () => {
  const support = {
    ...legacyTriangle(),
    id: 'support',
    kind: 'polyline',
    geometryPoints: [
      { id: 'p0', x: 0, y: 0 },
      { id: 'p1', x: 100, y: 0 },
    ],
  };
  const follower = { ...legacyTriangle(), id: 'follower', pathTargetId: 'support' };
  assert.throws(
    () =>
      parseProjectData({
        ...baseProject,
        version: 4,
        objects: [{ ...follower, pathTargetId: 'missing' }, support],
      }),
    /invalid path support/,
  );
  assert.throws(
    () =>
      parseProjectData({
        ...baseProject,
        version: 4,
        objects: [
          { ...support, pathTargetId: 'follower' },
          { ...follower, pathTargetId: 'support' },
        ],
      }),
    /cyclic path dependency/,
  );
});

test('legacy projects initialize sibling Z-index values to preserve their original render order', () => {
  const project = parseProjectData({
    ...baseProject,
    objects: [
      { ...legacyTriangle(), id: 'first' },
      { ...legacyTriangle(), id: 'second' },
      { ...legacyTriangle(), id: 'nested', parentId: 'group' },
      { ...legacyTriangle(), id: 'group', kind: 'group' },
    ],
  });
  assert.deepEqual(
    project.objects.map((object) => [object.id, object.zIndex, object.stackOrder]),
    [
      ['first', 0, 0],
      ['second', 1, 1],
      ['nested', 0, 0],
      ['group', 2, 2],
    ],
  );
});

test('explicit signed Z-index values and stepped animation keyframes survive save and reopen', () => {
  const project = parseProjectData({
    ...baseProject,
    objects: [{ ...legacyTriangle(), zIndex: -12, stackOrder: 4 }],
    actions: [
      {
        id: 'z-track',
        target: 'legacy-triangle',
        kind: 'zIndex',
        start: 0,
        duration: 2,
        from: [-12],
        to: [24],
        ease: 'linear',
        keyframes: [
          { id: 'z-a', time: 0, value: [-12] },
          { id: 'z-b', time: 2, value: [24] },
        ],
      },
    ],
  });
  const reopened = parseProjectData(JSON.parse(JSON.stringify(project)) as unknown);
  assert.equal(reopened.objects[0]?.zIndex, -12);
  assert.equal(reopened.objects[0]?.stackOrder, 4);
  assert.equal(reopened.actions[0]?.kind, 'zIndex');
  if (reopened.actions[0]?.kind === 'zIndex') {
    assert.deepEqual(
      reopened.actions[0].keyframes.map((frame) => frame.value[0]),
      [-12, 24],
    );
  }
});

test('legacy triangles migrate to three stable editable points without changing their shape data', () => {
  const project = parseProjectData({ ...baseProject, objects: [legacyTriangle()] });
  const triangle = project.objects[0]!;

  assert.equal(triangle.kind, 'triangle');
  assert.deepEqual(
    triangle.geometryPoints?.map(({ x, y }) => [x, y]),
    [
      [60, 0],
      [120, 90],
      [0, 90],
    ],
  );
  assert.equal(new Set(triangle.geometryPoints?.map(({ id }) => id)).size, 3);
  assert.equal(triangle.rotation, 0.3);
  assert.equal(triangle.fillEnabled, true);
  assert.equal(triangle.strokeProgress, 100);
  assert.equal(triangle.strokeDirection, 'normal');
});

test('explicit object lifetime settings survive project JSON parsing', () => {
  const project = parseProjectData({
    ...baseProject,
    objects: [{ ...legacyTriangle(), lifetimeStart: 1.25, lifetimeEnd: 3.5, lifetimeEndLinked: false }],
  });
  assert.equal(project.objects[0]?.lifetimeStart, 1.25);
  assert.equal(project.objects[0]?.lifetimeEnd, 3.5);
  assert.equal(project.objects[0]?.lifetimeEndLinked, false);
});

test('group hierarchy round-trips and rejects missing parents and cycles', () => {
  const group = { ...legacyTriangle(), id: 'group', name: 'Group', kind: 'group' };
  const child = { ...legacyTriangle(), id: 'child', parentId: 'group' };
  const project = parseProjectData({ ...baseProject, version: 4, objects: [group, child] });
  assert.equal(project.version, 5);
  assert.equal(project.objects[1]?.parentId, 'group');

  assert.throws(
    () => parseProjectData({ ...baseProject, version: 4, objects: [{ ...child, parentId: 'missing' }] }),
    /invalid group parent/,
  );
  assert.throws(
    () =>
      parseProjectData({
        ...baseProject,
        version: 4,
        objects: [
          { ...group, parentId: 'nested' },
          { ...group, id: 'nested', parentId: 'group' },
        ],
      }),
    /cyclic group hierarchy/,
  );
  assert.throws(
    () =>
      parseProjectData({
        ...baseProject,
        version: 4,
        objects: [{ ...group, scaleX: 2, scaleY: 1 }],
      }),
    /invalid scene object/i,
  );
});

test('stroke progress, direction, and animation survive project JSON parsing', () => {
  const project = parseProjectData({
    ...baseProject,
    objects: [
      {
        ...legacyTriangle(),
        id: 'polyline',
        kind: 'polyline',
        geometryPoints: [
          { id: 'line-a', x: 0, y: 0 },
          { id: 'line-b', x: 100, y: 0 },
        ],
        strokeProgress: 42,
        strokeDirection: 'reverse',
      },
    ],
    actions: [
      {
        id: 'stroke-track',
        target: 'polyline',
        kind: 'stroke',
        start: 0,
        duration: 2,
        from: [0],
        to: [100],
        ease: 'linear',
        keyframes: [
          { id: 'stroke-a', time: 0, value: [0] },
          { id: 'stroke-b', time: 1, value: [40] },
          { id: 'stroke-c', time: 2, value: [100] },
        ],
      },
    ],
  });

  assert.equal(project.objects[0]?.strokeProgress, 42);
  assert.equal(project.objects[0]?.strokeDirection, 'reverse');
  assert.equal(project.actions[0]?.kind, 'stroke');
  if (project.actions[0]?.kind === 'stroke') assert.equal(project.actions[0].keyframes.length, 3);
});

test('text animation settings and text progress keyframes survive project JSON parsing', () => {
  const project = parseProjectData({
    ...baseProject,
    objects: [
      {
        ...legacyTriangle(),
        id: 'text',
        kind: 'text',
        text: 'Salut',
        textProgress: 73,
        textAnimation: {
          unit: 'word',
          effect: 'rotation',
          order: 'random',
          overlap: 35,
          offsetX: 0,
          offsetY: 30,
          scaleStart: 0,
          rotationStart: 90,
          randomSeed: 123,
        },
      },
    ],
    actions: [
      {
        id: 'text-progress-track',
        target: 'text',
        kind: 'textProgress',
        start: 0,
        duration: 2,
        from: [100],
        to: [0],
        ease: 'linear',
        keyframes: [
          { id: 'text-progress-a', time: 0, value: [100] },
          { id: 'text-progress-b', time: 2, value: [0] },
        ],
      },
    ],
  });
  assert.equal(project.objects[0]?.textProgress, 73);
  assert.equal(project.objects[0]?.textAnimation?.randomSeed, 123);
  assert.equal(project.actions[0]?.kind, 'textProgress');
});

test('custom polygon point IDs and point animation references survive project parsing', () => {
  const project = parseProjectData({
    ...baseProject,
    objects: [
      {
        ...legacyTriangle(),
        id: 'polygon',
        kind: 'polygon',
        geometryPoints: [
          { id: 'poly-a', x: 0, y: 0 },
          { id: 'poly-b', x: 80, y: 0 },
          { id: 'poly-c', x: 40, y: 70 },
        ],
        strokeEnabled: true,
        strokeStyle: 'dotted',
      },
    ],
    actions: [
      {
        id: 'polygon-point-animation',
        kind: 'point',
        target: 'polygon',
        pointId: 'poly-b',
        property: 'position',
        start: 0,
        duration: 1,
        locked: false,
        keyframes: [
          { id: 'polygon-frame-a', time: 0, value: [80, 0] },
          { id: 'polygon-frame-b', time: 1, value: [90, 10] },
        ],
      },
    ],
  });

  assert.equal(project.objects[0]?.kind, 'polygon');
  assert.deepEqual(
    project.objects[0]?.geometryPoints?.map(({ id }) => id),
    ['poly-a', 'poly-b', 'poly-c'],
  );
  assert.equal(project.objects[0]?.strokeStyle, 'dotted');
  assert.equal(project.actions[0]?.kind, 'point');
  if (project.actions[0]?.kind === 'point') assert.equal(project.actions[0].pointId, 'poly-b');
});
