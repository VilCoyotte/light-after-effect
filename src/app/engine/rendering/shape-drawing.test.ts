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

test('Shift constrains free lines and arrows to 45 degree increments and polyline segments independently', () => {
  const controller = new ShapeDrawingController();
  controller.activate('free-line');
  controller.click({ x: 0, y: 0 });
  const diagonal = controller.click({ x: 31, y: 19 }, true);
  assert.ok(Math.abs((diagonal?.width ?? 0) - (diagonal?.height ?? 0)) < 1e-8);

  controller.activate('arrow');
  controller.click({ x: 5, y: 10 });
  const arrow = controller.click({ x: 35, y: 35 }, true);
  assert.ok(Math.abs((arrow?.width ?? 0) - (arrow?.height ?? 0)) < 1e-8);

  controller.activate('polyline');
  controller.click({ x: 0, y: 0 });
  controller.click({ x: 20, y: 5 }, true);
  controller.click({ x: 35, y: 25 }, true);
  const polyline = controller.finish();
  const [first, second, third] = polyline?.geometryPoints ?? [];
  assert.ok(first && second && third);
  assert.ok(Math.abs(second.y - first.y) < 1e-8, 'the first segment snaps to the nearest horizontal angle');
  assert.ok(
    Math.abs(third.x - second.x - (third.y - second.y)) < 1e-8,
    'the next Shift constrained segment starts at the most recently placed vertex',
  );
});

test('polyline clicks accumulate stable vertices, preview the next segment, and finish only with Enter', () => {
  const controller = new ShapeDrawingController();
  controller.activate('polyline');
  assert.equal(controller.click({ x: 10, y: 10 }), undefined);
  assert.equal(controller.finish(), undefined, 'one point cannot be finalized');
  controller.move({ x: 30, y: 15 });
  assert.deepEqual(controller.preview?.placed, [{ x: 10, y: 10 }]);
  assert.deepEqual(controller.preview?.cursor, { x: 30, y: 15 });
  controller.click({ x: 30, y: 15 });
  controller.click({ x: 30, y: 15 });
  controller.click({ x: 60, y: 40 });
  controller.click({ x: 80, y: 20 });
  assert.equal(controller.constructionPointCount, 5);
  const polyline = controller.finish();
  assert.equal(polyline?.kind, 'polyline');
  assert.deepEqual([polyline?.x, polyline?.y, polyline?.width, polyline?.height], [45, 25, 70, 30]);
  assert.deepEqual(
    polyline?.geometryPoints?.map(({ x, y }) => [x, y]),
    [
      [0, 0],
      [20, 5],
      [20, 5],
      [50, 30],
      [70, 10],
    ],
  );
  assert.equal(new Set(polyline?.geometryPoints?.map(({ id }) => id)).size, 5);
  assert.equal(controller.tool, 'polyline', 'finishing leaves the drawing tool active');
  assert.equal(controller.hasConstruction, false);
});

test('polyline cancellation discards incomplete geometry without leaving drawing mode', () => {
  const controller = new ShapeDrawingController();
  controller.activate('polyline');
  controller.click({ x: 10, y: 10 });
  controller.click({ x: 30, y: 20 });
  controller.cancelConstruction();
  assert.equal(controller.finish(), undefined);
  assert.equal(controller.preview?.placed.length, 0);
  assert.equal(controller.tool, 'polyline');
});

test('Bezier creation initializes stable aligned tangents and keeps two-point curves straight', () => {
  const controller = new ShapeDrawingController();
  controller.activate('bezier');
  controller.click({ x: 10, y: 10 });
  assert.equal(controller.finish(), undefined, 'a curve requires two anchors');
  controller.move({ x: 40, y: 20 });
  controller.click({ x: 40, y: 20 });
  const straight = controller.finish();
  assert.equal(straight?.kind, 'bezier');
  assert.deepEqual(
    straight?.geometryPoints?.map((point) => [point.x, point.y, point.tangentMode]),
    [
      [0, 0, 'aligned'],
      [30, 10, 'aligned'],
    ],
  );
  assert.ok(Math.abs((straight?.geometryPoints?.[0]?.outgoingTangent?.x ?? 0) - 10) < 1e-8);
  assert.ok(Math.abs((straight?.geometryPoints?.[0]?.outgoingTangent?.y ?? 0) - 10 / 3) < 1e-8);
  assert.ok(Math.abs((straight?.geometryPoints?.[1]?.incomingTangent?.x ?? 0) + 10) < 1e-8);
  assert.ok(Math.abs((straight?.geometryPoints?.[1]?.incomingTangent?.y ?? 0) + 10 / 3) < 1e-8);
  assert.equal(
    new Set(
      straight?.geometryPoints
        ?.flatMap((point) => [point.id, point.incomingTangent?.id, point.outgoingTangent?.id])
        .filter((id): id is string => !!id),
    ).size,
    4,
  );
});

test('Bezier creation supports many anchors and avoids invalid coincident-point tangents', () => {
  const controller = new ShapeDrawingController();
  controller.activate('bezier');
  for (let index = 0; index < 12; index += 1) {
    controller.click(index === 4 ? { x: 40, y: 20 } : { x: index * 10, y: (index % 2) * 20 });
  }
  const curve = controller.finish();
  assert.equal(curve?.geometryPoints?.length, 12);
  assert.ok(
    curve?.geometryPoints?.every((point) =>
      [
        point.x,
        point.y,
        point.incomingTangent?.x,
        point.incomingTangent?.y,
        point.outgoingTangent?.x,
        point.outgoingTangent?.y,
      ]
        .filter((value) => value !== undefined)
        .every(Number.isFinite),
    ),
  );
  assert.ok(curve?.geometryPoints?.every((point) => point.tangentMode === 'aligned'));
});

test('polygon closes on the first anchor without storing a duplicate vertex', () => {
  const controller = new ShapeDrawingController();
  controller.activate('polygon');
  controller.click({ x: 10, y: 10 }, false, 12);
  controller.click({ x: 80, y: 10 }, false, 12);
  controller.click({ x: 45, y: 70 }, false, 12);
  controller.move({ x: 11, y: 11 }, false, 12);
  assert.equal(
    controller.preview?.closeReady,
    true,
    'the first anchor lights up inside the screen-sized closure zone',
  );
  const polygon = controller.click({ x: 11, y: 11 }, false, 12);
  assert.equal(polygon?.kind, 'polygon');
  assert.equal(polygon?.geometryPoints?.length, 3);
  assert.equal(new Set(polygon?.geometryPoints?.map((point) => point.id)).size, 3);
  assert.deepEqual(
    polygon?.geometryPoints?.map(({ x, y }) => [x, y]),
    [
      [0, 0],
      [70, 0],
      [35, 60],
    ],
  );
  assert.equal(controller.hasConstruction, false);
});

test('polygon Enter rejects fewer than three distinct vertices and accepts self intersections', () => {
  const controller = new ShapeDrawingController();
  controller.activate('polygon');
  controller.click({ x: 0, y: 0 });
  controller.click({ x: 40, y: 40 });
  controller.click({ x: 40, y: 40 });
  assert.equal(controller.finish(), undefined);
  assert.equal(
    controller.constructionPointCount,
    3,
    'an invalid attempt leaves construction available to continue',
  );
  controller.click({ x: 40, y: 0 });
  controller.click({ x: 0, y: 40 });
  const bowTie = controller.finish();
  assert.equal(bowTie?.kind, 'polygon');
  assert.equal(bowTie?.geometryPoints?.length, 5);
  assert.deepEqual(
    bowTie?.geometryPoints?.map(({ x, y }) => [x, y]),
    [
      [0, 0],
      [40, 40],
      [40, 40],
      [40, 0],
      [0, 40],
    ],
    'self-intersecting geometry and repeated intermediate vertices remain allowed',
  );
});

test('polygon Enter refuses two distinct vertices and closes once a third distinct vertex is added', () => {
  const controller = new ShapeDrawingController();
  controller.activate('polygon');
  controller.click({ x: 0, y: 0 });
  controller.click({ x: 20, y: 0 });
  assert.equal(controller.finish(), undefined);
  assert.equal(controller.constructionPointCount, 2);
  controller.click({ x: 10, y: 20 });
  assert.equal(controller.finish()?.geometryPoints?.length, 3);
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
