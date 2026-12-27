import type { SceneObject } from '../../core/models/project.model';

export interface Point {
  x: number;
  y: number;
}

export function pivotPercent(object: SceneObject): Point {
  return { x: object.pivotX ?? 50, y: object.pivotY ?? 50 };
}

export function pivotLocal(object: SceneObject): Point {
  const percent = pivotPercent(object);
  return { x: (object.width * percent.x) / 100, y: (object.height * percent.y) / 100 };
}

export function pivotWorld(object: SceneObject): Point {
  return {
    x: object.x + (object.pivotOffsetX ?? 0),
    y: object.y + (object.pivotOffsetY ?? 0),
  };
}

/** Returns the center-space offset needed to keep every local point fixed as the pivot moves. */
export function pivotCompensationDelta(object: SceneObject, previous: Point, next: Point): Point {
  const deltaX = (object.width * (next.x - previous.x) * object.scaleX) / 100;
  const deltaY = (object.height * (next.y - previous.y) * object.scaleY) / 100;
  const radians = (object.rotation * Math.PI) / 180;
  return {
    x: deltaX * Math.cos(radians) - deltaY * Math.sin(radians),
    y: deltaX * Math.sin(radians) + deltaY * Math.cos(radians),
  };
}

export function localPointToWorld(object: SceneObject, local: Point): Point {
  const pivot = pivotLocal(object);
  const pivotPosition = pivotWorld(object);
  const radians = (object.rotation * Math.PI) / 180;
  const scaledX = (local.x - pivot.x) * object.scaleX;
  const scaledY = (local.y - pivot.y) * object.scaleY;
  return {
    x: pivotPosition.x + scaledX * Math.cos(radians) - scaledY * Math.sin(radians),
    y: pivotPosition.y + scaledX * Math.sin(radians) + scaledY * Math.cos(radians),
  };
}

export function worldPointToLocal(object: SceneObject, world: Point): Point {
  const pivot = pivotLocal(object);
  const pivotPosition = pivotWorld(object);
  const radians = (object.rotation * Math.PI) / 180;
  const dx = world.x - pivotPosition.x;
  const dy = world.y - pivotPosition.y;
  const localDeltaX =
    object.scaleX === 0 ? 0 : (dx * Math.cos(radians) + dy * Math.sin(radians)) / object.scaleX;
  const localDeltaY =
    object.scaleY === 0 ? 0 : (-dx * Math.sin(radians) + dy * Math.cos(radians)) / object.scaleY;
  return {
    x: pivot.x + localDeltaX,
    y: pivot.y + localDeltaY,
  };
}
