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
