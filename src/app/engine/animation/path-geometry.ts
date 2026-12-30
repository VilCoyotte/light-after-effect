import type { SceneObject } from '../../core/models/project.model';
import { localPointToWorld } from '../rendering/pivot-transform';
import { createStrokePathSampler } from '../rendering/stroke-geometry';

export interface FollowPathSample {
  x: number;
  y: number;
  tangentX: number;
  tangentY: number;
}

const samplerCache = new Map<
  string,
  {
    signature: string;
    normal: ReturnType<typeof createStrokePathSampler>;
    reverse: ReturnType<typeof createStrokePathSampler>;
    length: number;
  }
>();
const MAX_CACHED_PATHS = 128;

export function isPathSupport(object: SceneObject): boolean {
  return (
    object.kind === 'line' ||
    object.kind === 'arrow' ||
    object.kind === 'polyline' ||
    object.kind === 'bezier' ||
    object.kind === 'circle' ||
    object.kind === 'rect' ||
    object.kind === 'triangle' ||
    object.kind === 'polygon'
  );
}

export function isClosedPathSupport(object: SceneObject): boolean {
  return (
    object.kind === 'circle' ||
    object.kind === 'rect' ||
    object.kind === 'triangle' ||
    object.kind === 'polygon'
  );
}

export function pathPointsForObject(object: SceneObject): Array<{ x: number; y: number }> {
  return pathPoints(object);
}

/** Measures the same transformed polyline sampled by Follow Path, including a closed seam. */
export function pathLengthForObject(object: SceneObject): number {
  return getCachedSampler(object)?.length ?? 0;
}

export function pathAssociationWouldCycle(
  objects: readonly SceneObject[],
  followerId: string,
  targetId: string,
): boolean {
  if (followerId === targetId) return true;
  const byId = new Map(objects.map((object) => [object.id, object]));
  const visited = new Set<string>();
  const reachesFollower = (id: string): boolean => {
    if (id === followerId) return true;
    if (visited.has(id)) return false;
    visited.add(id);
    const object = byId.get(id);
    return [object?.parentId, object?.pathTargetId, object?.textPathTargetId].some((dependency) =>
      dependency ? reachesFollower(dependency) : false,
    );
  };
  return reachesFollower(targetId);
}

export function sampleFollowPath(
  support: SceneObject,
  progress: number,
  direction: 'normal' | 'reverse',
): FollowPathSample | undefined {
  if (!Number.isFinite(progress)) return undefined;
  return createFollowPathSampler(support)?.sample(progress, direction);
}

/** Reuse one transformed path signature and its cached samplers for multiple glyph samples. */
export function createFollowPathSampler(support: SceneObject):
  | {
      length: number;
      sample: (progress: number, direction: 'normal' | 'reverse') => FollowPathSample | undefined;
    }
  | undefined {
  const cached = getCachedSampler(support);
  if (!cached) return undefined;
  const closed = isClosedPathSupport(support);
  return {
    length: cached.length,
    sample: (progress, direction) => {
      if (!Number.isFinite(progress)) return undefined;
      const reverse = closed ? progress < 0 !== (direction === 'reverse') : direction === 'reverse';
      const percentage = closed ? Math.abs(progress % 100) : Math.max(0, Math.min(100, progress));
      return (reverse ? cached.reverse : cached.normal)(percentage);
    },
  };
}

function getCachedSampler(support: SceneObject) {
  const closed = isClosedPathSupport(support);
  const signature = JSON.stringify([
    support.kind,
    support.width,
    support.height,
    support.geometryPoints,
    support.x,
    support.y,
    support.scaleX,
    support.scaleY,
    support.rotation,
    support.pivotX,
    support.pivotY,
    support.pivotOffsetX,
    support.pivotOffsetY,
  ]);
  let cached = samplerCache.get(support.id);
  if (cached?.signature === signature) return cached;

  const localPoints = pathPoints(support);
  if (localPoints.length < 2) return undefined;
  const worldPoints = localPoints.map((point) => localPointToWorld(support, point));
  if (worldPoints.some((point) => !Number.isFinite(point.x) || !Number.isFinite(point.y))) return undefined;
  let length = 0;
  for (let index = 1; index < worldPoints.length; index += 1) {
    length += Math.hypot(
      worldPoints[index]!.x - worldPoints[index - 1]!.x,
      worldPoints[index]!.y - worldPoints[index - 1]!.y,
    );
  }
  if (closed) {
    const first = worldPoints[0]!;
    const last = worldPoints.at(-1)!;
    length += Math.hypot(first.x - last.x, first.y - last.y);
  }
  cached = {
    signature,
    normal: createStrokePathSampler(worldPoints, 'normal', closed),
    reverse: createStrokePathSampler(worldPoints, 'reverse', closed),
    length,
  };
  if (!samplerCache.has(support.id) && samplerCache.size >= MAX_CACHED_PATHS) {
    const oldest = samplerCache.keys().next().value;
    if (oldest) samplerCache.delete(oldest);
  }
  samplerCache.set(support.id, cached);
  return cached;
}

function pathPoints(object: SceneObject): Array<{ x: number; y: number }> {
  if (object.kind === 'circle') {
    return Array.from({ length: 256 }, (_, index) => {
      const angle = (index / 256) * Math.PI * 2;
      return {
        x: object.width / 2 + (Math.cos(angle) * object.width) / 2,
        y: object.height / 2 + (Math.sin(angle) * object.height) / 2,
      };
    });
  }
  if (object.kind === 'rect') {
    return [
      { x: 0, y: 0 },
      { x: object.width, y: 0 },
      { x: object.width, y: object.height },
      { x: 0, y: object.height },
    ];
  }
  if (object.kind === 'triangle' && !object.geometryPoints?.length) {
    return [
      { x: object.width / 2, y: 0 },
      { x: object.width, y: object.height },
      { x: 0, y: object.height },
    ];
  }
  const points = (object.geometryPoints ?? []).map(({ x, y }) => ({ x, y }));
  if (object.kind !== 'bezier' || (object.geometryPoints?.length ?? 0) < 2) return points;
  const result = [points[0]!];
  for (let index = 0; index + 1 < object.geometryPoints!.length; index += 1) {
    const start = object.geometryPoints![index]!;
    const end = object.geometryPoints![index + 1]!;
    const control1 = {
      x: start.x + (start.outgoingTangent?.x ?? 0),
      y: start.y + (start.outgoingTangent?.y ?? 0),
    };
    const control2 = {
      x: end.x + (end.incomingTangent?.x ?? 0),
      y: end.y + (end.incomingTangent?.y ?? 0),
    };
    for (let step = 1; step <= 96; step += 1)
      result.push(cubicBezier(start, control1, control2, end, step / 96));
  }
  return result;
}

function cubicBezier(
  start: { x: number; y: number },
  control1: { x: number; y: number },
  control2: { x: number; y: number },
  end: { x: number; y: number },
  t: number,
) {
  const inverse = 1 - t;
  return {
    x:
      inverse ** 3 * start.x +
      3 * inverse ** 2 * t * control1.x +
      3 * inverse * t ** 2 * control2.x +
      t ** 3 * end.x,
    y:
      inverse ** 3 * start.y +
      3 * inverse ** 2 * t * control1.y +
      3 * inverse * t ** 2 * control2.y +
      t ** 3 * end.y,
  };
}
