import assert from 'node:assert/strict';
import test from 'node:test';
import { createShowcaseProject } from './demo-project';
import { parseProjectData } from './project-migration';
import { evaluateScene } from '../../engine/animation/animation-evaluator';

test('showcase variants share stable IDs and animation data in all supported languages', () => {
  const projects = (['en', 'fr', 'es'] as const).map((language) => createShowcaseProject(language));
  const canonical = projects[0]!;
  for (const project of projects) {
    assert.equal(project.width, 1920);
    assert.equal(project.height, 1080);
    assert.equal(project.fps, 30);
    assert.equal(project.duration, 30);
    assert.equal(new Set(project.objects.map((object) => object.id)).size, project.objects.length);
    assert.equal(new Set(project.actions.map((action) => action.id)).size, project.actions.length);
    assert.doesNotThrow(() => parseProjectData(JSON.parse(JSON.stringify(project)) as unknown));
    for (const action of project.actions) {
      assert.ok(
        project.objects.some((object) => object.id === action.target),
        `Missing target ${action.target}`,
      );
      if (action.kind === 'point') {
        const target = project.objects.find((object) => object.id === action.target);
        assert.ok(target?.geometryPoints?.some((point) => point.id === action.pointId));
      }
    }
    for (const time of [0, 2, 5, 8, 12, 17, 21, 25, 28, 29 + 29 / 30]) {
      const evaluated = evaluateScene(project, time);
      assert.equal(evaluated.length, project.objects.length);
      assert.ok(
        evaluated.every((object) =>
          [object.x, object.y, object.scaleX, object.scaleY, object.rotation, object.opacity].every(
            Number.isFinite,
          ),
        ),
      );
    }
    assert.ok(
      project.objects.some(
        (object) => object.kind === 'image' && object.src?.startsWith('data:image/svg+xml,'),
      ),
    );
    assert.ok(project.objects.every((object) => !object.src || !/^https?:/i.test(object.src)));
  }
  for (const project of projects.slice(1)) {
    assert.deepEqual(
      canonical.objects.map((object) => object.id),
      project.objects.map((object) => object.id),
    );
    assert.deepEqual(canonical.actions, project.actions);
  }
  assert.notEqual(projects[0]!.name, projects[1]!.name);
  assert.notEqual(
    canonical.objects.find((object) => object.id === 'title')?.text,
    projects[1]!.objects.find((object) => object.id === 'title')?.text,
  );
});

test('showcase covers vector, image, text, empty layer and nested group object kinds', () => {
  const project = createShowcaseProject('en');
  const kinds = new Set(project.objects.map((object) => object.kind));
  for (const kind of [
    'empty',
    'rect',
    'circle',
    'triangle',
    'polygon',
    'line',
    'polyline',
    'bezier',
    'arrow',
    'text',
    'image',
    'group',
  ]) {
    assert.ok(
      kinds.has(kind as (typeof project.objects)[number]['kind']),
      `Missing demo object kind: ${kind}`,
    );
  }
  const nested = project.objects.find((object) => object.id === 'moon-group');
  assert.equal(nested?.parentId, 'planet-group');
  assert.ok(project.actions.some((action) => action.kind === 'point'));
  assert.ok(project.actions.some((action) => action.kind === 'stroke'));
  assert.ok(project.actions.some((action) => action.kind === 'textProgress'));
  assert.ok(project.actions.some((action) => action.kind === 'rotate' && action.target === 'planet-group'));
});
