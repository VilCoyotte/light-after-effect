import assert from 'node:assert/strict';
import test from 'node:test';
import { ShapeDrawingController } from './shape-drawing';

test('drawing tools complete only after their required clicks and remain active', () => {
  const controller = new ShapeDrawingController();
  controller.activate('triangle');
  assert.equal(controller.click({ x: 10, y: 20 }), undefined);
  assert.equal(controller.click({ x: 30, y: 20 }), undefined);
  const triangle = controller.click({ x: 20, y: 0 });
  assert.equal(triangle?.kind, 'triangle');
  assert.deepEqual(triangle?.geometryPoints, [
    { id: triangle?.geometryPoints?.[0]?.id, x: 0, y: 20 },
    { id: triangle?.geometryPoints?.[1]?.id, x: 20, y: 20 },
    { id: triangle?.geometryPoints?.[2]?.id, x: 10, y: 0 },
  ]);
  assert.equal(controller.tool, 'triangle');
  assert.equal(controller.hasConstruction, false);

  controller.activate('arrow');
  controller.click({ x: 8, y: 12 });
  const arrow = controller.click({ x: 48, y: 32 });
  assert.equal(arrow?.kind, 'arrow');
  assert.deepEqual(arrow?.geometryPoints, [
    { id: arrow?.geometryPoints?.[0]?.id, x: 0, y: 0 },
    { id: arrow?.geometryPoints?.[1]?.id, x: 40, y: 20 },
  ]);
});

test('rectangle and ellipse preserve drag direction and Shift creates equal bounds', () => {
  const controller = new ShapeDrawingController();
  controller.activate('rectangle');
  controller.click({ x: 80, y: 50 });
  const square = controller.click({ x: 20, y: 10 }, true);
  assert.deepEqual([square?.x, square?.y, square?.width, square?.height], [50, 20, 60, 60]);

  controller.activate('ellipse');
  controller.click({ x: 5, y: 5 });
  const ellipse = controller.click({ x: 25, y: 15 }, true);
  assert.deepEqual([ellipse?.width, ellipse?.height], [20, 20]);
});

test('horizontal and vertical line tools constrain the opposite coordinate and permit zero extent', () => {
  const controller = new ShapeDrawingController();
  controller.activate('horizontal-line');
  controller.click({ x: 10, y: 25 });
  const horizontal = controller.click({ x: 60, y: 90 });
  assert.deepEqual([horizontal?.width, horizontal?.height], [50, 0]);
  assert.deepEqual(horizontal?.geometryPoints, [
    { id: horizontal?.geometryPoints?.[0]?.id, x: 0, y: 0 },
    { id: horizontal?.geometryPoints?.[1]?.id, x: 50, y: 0 },
  ]);

  controller.activate('vertical-line');
  controller.click({ x: 20, y: 10 });
  const vertical = controller.click({ x: 90, y: 70 });
  assert.deepEqual([vertical?.width, vertical?.height], [0, 60]);
  assert.deepEqual(vertical?.geometryPoints, [
    { id: vertical?.geometryPoints?.[0]?.id, x: 0, y: 0 },
    { id: vertical?.geometryPoints?.[1]?.id, x: 0, y: 60 },
  ]);
});

test('Escape cancellation and tool changes clear pending geometry', () => {
  const controller = new ShapeDrawingController();
  controller.activate('rectangle');
  controller.click({ x: 5, y: 5 });
  assert.equal(controller.hasConstruction, true);
  controller.activate('free-line');
  assert.equal(controller.hasConstruction, false);
  assert.equal(controller.preview?.placed.length, 0);
  controller.click({ x: 2, y: 3 });
  controller.cancelConstruction();
  assert.equal(controller.hasConstruction, false);
  controller.deactivate();
  assert.equal(controller.tool, null);
});
