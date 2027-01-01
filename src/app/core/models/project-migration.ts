import type {
  AnimationKeyframe,
  AnimationAction,
  AnimatedClipContent,
  GeometryPoint,
  PointAnimationAction,
  PositionAnimationAction,
  Project,
  SceneObject,
  SceneObjectKind,
  TweenAnimationAction,
} from './project.model';

const objectKinds = new Set<SceneObjectKind>([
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
]);
const animationKinds = new Set<AnimationAction['kind']>([
  'move',
  'zIndex',
  'rotate',
  'scale',
  'fade',
  'bounce',
  'pulse',
  'shake',
  'typewriter',
  'stroke',
  'textProgress',
  'pathProgress',
  'textPathOffset',
  'textPathDistance',
  'textPathSpacing',
  'point',
]);

export function parseProjectData(value: unknown): Project {
  if (
    !isRecord(value) ||
    (value['version'] !== 1 &&
      value['version'] !== 2 &&
      value['version'] !== 3 &&
      value['version'] !== 4 &&
      value['version'] !== 5) ||
    typeof value['name'] !== 'string'
  ) {
    throw new Error('Unsupported or invalid project file.');
  }
  if (![value['width'], value['height'], value['fps'], value['duration']].every(isPositiveFiniteNumber)) {
    throw new Error('Project dimensions, frame rate and duration must be positive numbers.');
  }
  if (!Array.isArray(value['objects']) || !value['objects'].every(isRecord)) {
    throw new Error('Project contains an invalid scene object.');
  }
  const objectValues = (value['objects'] as Record<string, unknown>[]).map((object) =>
    object['visible'] === undefined ? { ...object, visible: true } : object,
  );
  if (!objectValues.every(isSceneObject)) throw new Error('Project contains an invalid scene object.');
  if (!Array.isArray(value['actions'])) {
    throw new Error('Project contains an invalid animation action.');
  }
  const projectDuration = value['duration'] as number;
  const parsedObjects = initializeLegacyStacking(
    objectValues.map(migrateGeometryPoints).map(migrateStrokeProperties),
  );
  const actions =
    value['version'] === 1
      ? migrateLegacyActions(value['actions'], projectDuration)
      : value['actions'].map((action) => parseCurrentAction(action, projectDuration));
  if (actions.some((action) => !action)) throw new Error('Project contains an invalid animation action.');
  if (new Set(parsedObjects.map((object) => object.id)).size !== parsedObjects.length) {
    throw new Error('Project contains duplicate scene object identifiers.');
  }
  validateGroupHierarchy(parsedObjects);
  validatePathReferences(parsedObjects);
  const objectIds = new Set(parsedObjects.map((object) => object.id));
  const parsedActions = actions as AnimationAction[];
  if (parsedActions.some((action) => !objectIds.has(action.target))) {
    throw new Error('An animation refers to a missing scene object.');
  }
  const objectsById = new Map(parsedObjects.map((object) => [object.id, object]));
  if (
    parsedActions.some(
      (action) =>
        objectsById.get(action.target)?.kind === 'group' &&
        !['move', 'rotate', 'scale', 'fade', 'zIndex', 'pathProgress'].includes(action.kind),
    )
  ) {
    throw new Error(
      'A group can only contain position, rotation, scale, opacity, Z-index, and path-progress animations.',
    );
  }
  if (
    parsedActions.some((action) => {
      if (action.kind !== 'scale' || objectsById.get(action.target)?.kind !== 'group') return false;
      return (
        Math.abs((action.from[0] ?? 1) - (action.from[1] ?? action.from[0] ?? 1)) > 1e-8 ||
        Math.abs((action.to[0] ?? 1) - (action.to[1] ?? action.to[0] ?? 1)) > 1e-8 ||
        Boolean(action.keyframes?.some((keyframe) => Math.abs(keyframe.value[0] - keyframe.value[1]) > 1e-8))
      );
    })
  ) {
    throw new Error('Group scale animations must remain uniform.');
  }
  if (
    parsedActions.some(
      (action) => action.kind === 'stroke' && !isStrokeProgressObject(objectsById.get(action.target)),
    )
  ) {
    throw new Error('A stroke progress animation refers to an unsupported scene object.');
  }
  if (
    parsedActions.some(
      (action) => action.kind === 'textProgress' && objectsById.get(action.target)?.kind !== 'text',
    )
  ) {
    throw new Error('A text progress animation refers to a non-text scene object.');
  }
  if (
    parsedActions.some(
      (action) =>
        ['textPathOffset', 'textPathDistance', 'textPathSpacing'].includes(action.kind) &&
        objectsById.get(action.target)?.kind !== 'text',
    )
  ) {
    throw new Error('A text-on-path animation refers to a non-text scene object.');
  }
  const handlesByPoint = new Map(
    parsedObjects.map((object) => [
      object.id,
      new Map(
        (object.geometryPoints ?? []).map((point) => [
          point.id,
          {
            incomingTangent: point.incomingTangent?.id,
            outgoingTangent: point.outgoingTangent?.id,
          },
        ]),
      ),
    ]),
  );
  if (
    parsedActions.some((action) => {
      if (action.kind !== 'point') return false;
      const point = handlesByPoint.get(action.target)?.get(action.pointId);
      if (!point) return true;
      if (!action.property || action.property === 'position') return action.handleId !== undefined;
      return point[action.property] !== action.handleId || action.handleId === undefined;
    })
  ) {
    throw new Error('A point animation refers to a missing geometry point.');
  }
  if (new Set(parsedActions.map((action) => action.id)).size !== parsedActions.length) {
    throw new Error('Project contains duplicate animation identifiers.');
  }
  const keyframeIds = parsedActions.flatMap((action) =>
    action.kind === 'move'
      ? action.keyframes.map((keyframe) => keyframe.id)
      : (action.keyframes ?? []).map((keyframe) => keyframe.id),
  );
  if (new Set(keyframeIds).size !== keyframeIds.length) {
    throw new Error('Project contains duplicate keyframe identifiers.');
  }
  const backgroundColor = value['backgroundColor'];
  if (
    backgroundColor !== undefined &&
    backgroundColor !== null &&
    (typeof backgroundColor !== 'string' || !/^#[0-9a-f]{6}$/i.test(backgroundColor))
  ) {
    throw new Error('Project contains an invalid composition background color.');
  }
  const compositionBackgroundColor = typeof backgroundColor === 'string' ? backgroundColor : null;
  return {
    ...(value as unknown as Project),
    version: 5,
    backgroundColor: compositionBackgroundColor,
    objects: parsedObjects,
    actions: parsedActions,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPositiveFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isSceneObject(value: unknown): value is SceneObject {
  if (!isRecord(value) || typeof value['id'] !== 'string' || typeof value['name'] !== 'string') return false;
  if (typeof value['kind'] !== 'string' || !objectKinds.has(value['kind'] as SceneObjectKind)) return false;
  if (value['parentId'] !== undefined && value['parentId'] !== null && typeof value['parentId'] !== 'string')
    return false;
  if (
    ![
      value['x'],
      value['y'],
      value['width'],
      value['height'],
      value['scaleX'],
      value['scaleY'],
      value['rotation'],
      value['opacity'],
    ].every(isFiniteNumber)
  )
    return false;
  if (
    (value['zIndex'] !== undefined &&
      (!Number.isSafeInteger(value['zIndex']) || !isFiniteNumber(value['zIndex']))) ||
    (value['stackOrder'] !== undefined && !isFiniteNumber(value['stackOrder']))
  )
    return false;
  if (value['kind'] === 'group' && Math.abs((value['scaleX'] as number) - (value['scaleY'] as number)) > 1e-8)
    return false;
  const allowsZeroBounds =
    value['kind'] === 'line' ||
    value['kind'] === 'polyline' ||
    value['kind'] === 'bezier' ||
    value['kind'] === 'arrow' ||
    value['kind'] === 'triangle' ||
    value['kind'] === 'polygon';
  if (
    allowsZeroBounds
      ? (value['width'] as number) < 0 || (value['height'] as number) < 0
      : (value['width'] as number) <= 0 || (value['height'] as number) <= 0
  )
    return false;
  if ((value['opacity'] as number) < 0 || (value['opacity'] as number) > 1) return false;
  if (typeof value['color'] !== 'string' || typeof value['text'] !== 'string') return false;
  if (typeof value['visible'] !== 'boolean' || typeof value['locked'] !== 'boolean') return false;
  if (
    value['clipContent'] !== undefined &&
    (value['kind'] !== 'group' || !isAnimatedClipContent(value['clipContent']))
  )
    return false;
  if (
    (value['textProgress'] !== undefined &&
      (!isFiniteNumber(value['textProgress']) || value['textProgress'] < 0 || value['textProgress'] > 100)) ||
    (value['textAnimation'] !== undefined &&
      (value['kind'] !== 'text' || !isTextAnimationSettings(value['textAnimation']))) ||
    (value['textProgress'] !== undefined && value['kind'] !== 'text')
  )
    return false;
  if (
    (value['textPathTargetId'] !== undefined && typeof value['textPathTargetId'] !== 'string') ||
    (value['textPathAlignment'] !== undefined &&
      !['start', 'center', 'end'].includes(value['textPathAlignment'] as string)) ||
    [value['textPathOffset'], value['textPathDistance'], value['textPathSpacing']].some(
      (field) => field !== undefined && !isFiniteNumber(field),
    ) ||
    (value['textPathReverse'] !== undefined && typeof value['textPathReverse'] !== 'boolean') ||
    ([
      value['textPathTargetId'],
      value['textPathAlignment'],
      value['textPathOffset'],
      value['textPathDistance'],
      value['textPathSpacing'],
      value['textPathReverse'],
    ].some((field) => field !== undefined) &&
      value['kind'] !== 'text')
  )
    return false;
  if (value['fontFamily'] !== undefined && typeof value['fontFamily'] !== 'string') return false;
  if (
    [value['pivotX'], value['pivotY'], value['pivotOffsetX'], value['pivotOffsetY']].some(
      (field) => field !== undefined && !isFiniteNumber(field),
    ) ||
    (value['pivotLocked'] !== undefined && typeof value['pivotLocked'] !== 'boolean')
  )
    return false;
  if (
    [value['lifetimeStart'], value['lifetimeEnd']].some(
      (field) => field !== undefined && (!isFiniteNumber(field) || field < 0),
    ) ||
    (value['lifetimeEndLinked'] !== undefined && typeof value['lifetimeEndLinked'] !== 'boolean') ||
    (isFiniteNumber(value['lifetimeStart']) &&
      isFiniteNumber(value['lifetimeEnd']) &&
      value['lifetimeEnd'] < value['lifetimeStart'])
  )
    return false;
  if (
    value['geometryPoints'] !== undefined &&
    (!Array.isArray(value['geometryPoints']) || !value['geometryPoints'].every(isGeometryPointData))
  )
    return false;
  if (
    value['kind'] === 'polyline' &&
    (!Array.isArray(value['geometryPoints']) || value['geometryPoints'].length < 2)
  )
    return false;
  if (
    value['kind'] === 'bezier' &&
    (!Array.isArray(value['geometryPoints']) || value['geometryPoints'].length < 2)
  )
    return false;
  if (
    value['kind'] === 'polygon' &&
    (!Array.isArray(value['geometryPoints']) || value['geometryPoints'].length < 3)
  )
    return false;
  if (
    value['kind'] === 'triangle' &&
    Array.isArray(value['geometryPoints']) &&
    value['geometryPoints'].length !== 3
  )
    return false;
  if (
    (value['strokeProgress'] !== undefined &&
      (!isFiniteNumber(value['strokeProgress']) ||
        value['strokeProgress'] < 0 ||
        value['strokeProgress'] > 100)) ||
    (value['strokeDirection'] !== undefined &&
      !['normal', 'reverse'].includes(value['strokeDirection'] as string))
  )
    return false;
  if (
    (value['pathTargetId'] !== undefined && typeof value['pathTargetId'] !== 'string') ||
    (value['pathProgress'] !== undefined && !isFiniteNumber(value['pathProgress'])) ||
    (value['pathDirection'] !== undefined &&
      !['normal', 'reverse'].includes(value['pathDirection'] as string)) ||
    (value['pathOrientation'] !== undefined &&
      !['fixed', 'tangent'].includes(value['pathOrientation'] as string))
  )
    return false;
  if (
    (value['strokeProgress'] !== undefined || value['strokeDirection'] !== undefined) &&
    !['line', 'arrow', 'polyline', 'bezier', 'rect', 'circle', 'triangle', 'polygon'].includes(
      value['kind'] as string,
    )
  )
    return false;
  if (
    [value['fillEnabled'], value['strokeEnabled']].some(
      (field) => field !== undefined && typeof field !== 'boolean',
    ) ||
    [value['fillColor'], value['strokeColor']].some(
      (field) => field !== undefined && typeof field !== 'string',
    ) ||
    (value['strokeWidth'] !== undefined &&
      (!isFiniteNumber(value['strokeWidth']) || value['strokeWidth'] < 0)) ||
    (value['strokeStyle'] !== undefined &&
      !['solid', 'dashed', 'dotted'].includes(value['strokeStyle'] as string))
  )
    return false;
  if (value['kind'] === 'image' && typeof value['src'] !== 'string') return false;
  return value['src'] === undefined || typeof value['src'] === 'string';
}

function isAnimatedClipContent(value: unknown): value is AnimatedClipContent {
  if (
    !isRecord(value) ||
    value['version'] !== 1 ||
    typeof value['name'] !== 'string' ||
    !isPositiveFiniteNumber(value['width']) ||
    !isPositiveFiniteNumber(value['height']) ||
    !isPositiveFiniteNumber(value['duration']) ||
    !Array.isArray(value['objects']) ||
    !Array.isArray(value['actions']) ||
    !value['objects'].every(isRecord) ||
    value['objects'].some((object) => object['clipContent'] !== undefined)
  ) {
    return false;
  }
  try {
    parseProjectData({
      version: 4,
      name: 'Clip validation',
      width: value['width'],
      height: value['height'],
      fps: 30,
      duration: value['duration'],
      objects: value['objects'],
      actions: value['actions'],
    });
    return true;
  } catch {
    return false;
  }
}

/** Old projects rendered siblings in Project.objects order; seed their stacking values from that order. */
function initializeLegacyStacking(objects: SceneObject[]): SceneObject[] {
  const siblingIndexes = new Map<string, number>();
  return objects.map((object) => {
    const parentKey = object.parentId ?? '';
    const siblingIndex = siblingIndexes.get(parentKey) ?? 0;
    siblingIndexes.set(parentKey, siblingIndex + 1);
    return {
      ...object,
      zIndex: object.zIndex ?? siblingIndex,
      stackOrder: object.stackOrder ?? siblingIndex,
    };
  });
}

function validateGroupHierarchy(objects: readonly SceneObject[]): void {
  const byId = new Map(objects.map((object) => [object.id, object]));
  for (const object of objects) {
    if (!object.parentId) continue;
    const parent = byId.get(object.parentId);
    if (!parent || parent.kind !== 'group' || parent.id === object.id) {
      throw new Error(`Object « ${object.name} » refers to an invalid group parent.`);
    }
    const visited = new Set([object.id]);
    let ancestor: SceneObject | undefined = parent;
    while (ancestor) {
      if (visited.has(ancestor.id)) throw new Error('Project contains a cyclic group hierarchy.');
      visited.add(ancestor.id);
      ancestor = ancestor.parentId ? byId.get(ancestor.parentId) : undefined;
    }
  }
}

function validatePathReferences(objects: readonly SceneObject[]): void {
  const byId = new Map(objects.map((object) => [object.id, object]));
  for (const object of objects) {
    for (const targetId of [object.pathTargetId, object.textPathTargetId]) {
      if (!targetId) continue;
      const target = byId.get(targetId);
      if (
        target?.id === object.id ||
        !target ||
        !['line', 'arrow', 'polyline', 'bezier', 'circle', 'rect', 'triangle', 'polygon'].includes(
          target.kind,
        ) ||
        (object.textPathTargetId === targetId && object.kind !== 'text')
      ) {
        throw new Error(`Object « ${object.name} » refers to an invalid path support.`);
      }
    }
  }
  const complete = new Set<string>();
  const visiting = new Set<string>();
  const visit = (id: string): void => {
    if (complete.has(id)) return;
    if (visiting.has(id)) throw new Error('Project contains a cyclic path dependency.');
    visiting.add(id);
    const object = byId.get(id);
    for (const dependency of [object?.parentId, object?.pathTargetId, object?.textPathTargetId]) {
      if (dependency && byId.has(dependency)) visit(dependency);
    }
    visiting.delete(id);
    complete.add(id);
  };
  for (const object of objects) visit(object.id);
}

function isTextAnimationSettings(value: unknown): boolean {
  return (
    isRecord(value) &&
    ['character', 'word', 'line'].includes(value['unit'] as string) &&
    ['reveal', 'opacity', 'position', 'scale', 'rotation'].includes(value['effect'] as string) &&
    ['normal', 'reverse', 'random'].includes(value['order'] as string) &&
    isFiniteNumber(value['overlap']) &&
    value['overlap'] >= 0 &&
    value['overlap'] <= 100 &&
    isFiniteNumber(value['offsetX']) &&
    isFiniteNumber(value['offsetY']) &&
    isFiniteNumber(value['scaleStart']) &&
    isFiniteNumber(value['rotationStart']) &&
    Number.isInteger(value['randomSeed']) &&
    isFiniteNumber(value['randomSeed']) &&
    value['randomSeed'] >= 0 &&
    value['randomSeed'] <= 0xffffffff
  );
}

function isGeometryPointData(value: unknown): boolean {
  if (Array.isArray(value)) return value.length === 2 && value.every(isFiniteNumber);
  if (!(
    isRecord(value) &&
    typeof value['id'] === 'string' &&
    value['id'].length > 0 &&
    isFiniteNumber(value['x']) &&
    isFiniteNumber(value['y'])
  ))
    return false;
  if (
    value['tangentMode'] !== undefined &&
    !['symmetric', 'aligned', 'independent'].includes(value['tangentMode'] as string)
  )
    return false;
  return ['incomingTangent', 'outgoingTangent'].every((name) => {
    const tangent = value[name];
    return (
      tangent === undefined ||
      (isRecord(tangent) &&
        typeof tangent['id'] === 'string' &&
        tangent['id'].length > 0 &&
        isFiniteNumber(tangent['x']) &&
        isFiniteNumber(tangent['y']))
    );
  });
}

function migrateGeometryPoints(object: Record<string, unknown>): SceneObject {
  const points = object['geometryPoints'];
  if (!Array.isArray(points)) {
    if (object['kind'] !== 'triangle') return object as unknown as SceneObject;
    const width = Number(object['width']);
    const height = Number(object['height']);
    return {
      ...(object as unknown as SceneObject),
      geometryPoints: [
        { id: `${String(object['id'])}-point-a`, x: width / 2, y: 0 },
        { id: `${String(object['id'])}-point-b`, x: width, y: height },
        { id: `${String(object['id'])}-point-c`, x: 0, y: height },
      ],
    };
  }
  const legacyTuples = points.every(Array.isArray);
  const pathWidth = Math.max(
    ...points.map((point) => (Array.isArray(point) ? (point[0] as number) : point.x)),
    0,
  );
  const pathHeight = Math.max(
    ...points.map((point) => (Array.isArray(point) ? (point[1] as number) : point.y)),
    0,
  );
  const scaleX = pathWidth > 1e-8 ? Number(object['width']) / pathWidth : 1;
  const scaleY = pathHeight > 1e-8 ? Number(object['height']) / pathHeight : 1;
  const geometryPoints: GeometryPoint[] = points.map((point, index) =>
    Array.isArray(point)
      ? {
          id: `${String(object['id'])}-point-${index + 1}`,
          x: (point[0] as number) * scaleX,
          y: (point[1] as number) * scaleY,
        }
      : (point as GeometryPoint),
  );
  const allGeometryIds = geometryPoints.flatMap((point) => [
    point.id,
    ...(point.incomingTangent ? [point.incomingTangent.id] : []),
    ...(point.outgoingTangent ? [point.outgoingTangent.id] : []),
  ]);
  if (
    new Set(geometryPoints.map((point) => point.id)).size !== geometryPoints.length ||
    new Set(allGeometryIds).size !== allGeometryIds.length ||
    (!legacyTuples && points.some((point) => Array.isArray(point)))
  ) {
    throw new Error('Project contains invalid geometry point identifiers.');
  }
  return { ...(object as unknown as SceneObject), geometryPoints };
}

function migrateStrokeProperties(object: SceneObject): SceneObject {
  if (!isStrokeProgressObject(object)) return object;
  return {
    ...object,
    strokeProgress: object.strokeProgress ?? 100,
    strokeDirection: object.strokeDirection ?? 'normal',
  };
}

function isStrokeProgressObject(object: SceneObject | undefined): boolean {
  return (
    !!object &&
    ['line', 'arrow', 'polyline', 'bezier', 'rect', 'circle', 'triangle', 'polygon'].includes(object.kind)
  );
}

function parseCurrentAction(value: unknown, projectDuration: number): AnimationAction | undefined {
  if (!isRecord(value) || typeof value['id'] !== 'string' || typeof value['target'] !== 'string')
    return undefined;
  if (
    !isFiniteNumber(value['start']) ||
    value['start'] < 0 ||
    value['start'] > projectDuration ||
    !isFiniteNumber(value['duration']) ||
    value['duration'] < 0
  )
    return undefined;
  if (value['kind'] === 'point') {
    const property = value['property'];
    if (
      typeof value['pointId'] !== 'string' ||
      typeof value['locked'] !== 'boolean' ||
      (property !== undefined &&
        !['position', 'incomingTangent', 'outgoingTangent'].includes(property as string)) ||
      (property === 'position' && value['handleId'] !== undefined) ||
      ((property === 'incomingTangent' || property === 'outgoingTangent') &&
        typeof value['handleId'] !== 'string') ||
      !Array.isArray(value['keyframes']) ||
      value['keyframes'].length === 0
    )
      return undefined;
    const keyframes = value['keyframes'].map(parsePositionKeyframe);
    if (keyframes.some((keyframe) => !keyframe)) return undefined;
    const ordered = (keyframes as PointAnimationAction['keyframes']).sort(
      (first, second) => first.time - second.time,
    );
    if (
      ordered.some((keyframe) => keyframe.time > projectDuration) ||
      ordered.some((keyframe, index) => index > 0 && keyframe.time - ordered[index - 1]!.time < 1e-8) ||
      new Set(ordered.map((keyframe) => keyframe.id)).size !== ordered.length
    )
      return undefined;
    return {
      id: value['id'],
      target: value['target'],
      kind: 'point',
      pointId: value['pointId'],
      ...(property !== undefined ? { property: property as PointAnimationAction['property'] } : {}),
      ...(value['handleId'] !== undefined ? { handleId: value['handleId'] as string } : {}),
      keyframes: ordered,
      locked: value['locked'],
      start: ordered[0]!.time,
      duration: ordered.at(-1)!.time - ordered[0]!.time,
    };
  }
  if (value['kind'] === 'move') {
    if (
      !Array.isArray(value['keyframes']) ||
      value['keyframes'].length === 0 ||
      typeof value['locked'] !== 'boolean'
    )
      return undefined;
    const keyframes = value['keyframes'].map(parsePositionKeyframe);
    if (keyframes.some((keyframe) => !keyframe)) return undefined;
    const ordered = (keyframes as PositionAnimationAction['keyframes']).sort(
      (first, second) => first.time - second.time,
    );
    if (
      ordered.some((keyframe) => keyframe.time > projectDuration) ||
      ordered.some((keyframe, index) => index > 0 && keyframe.time - ordered[index - 1]!.time < 1e-8) ||
      new Set(ordered.map((keyframe) => keyframe.id)).size !== ordered.length
    )
      return undefined;
    const first = ordered[0]!;
    const last = ordered.at(-1)!;
    return {
      id: value['id'],
      target: value['target'],
      kind: 'move',
      keyframes: ordered,
      locked: value['locked'],
      start: first.time,
      duration: last.time - first.time,
    };
  }
  if (
    typeof value['kind'] !== 'string' ||
    !animationKinds.has(value['kind'] as AnimationAction['kind']) ||
    !isFiniteNumber(value['duration']) ||
    value['duration'] < 0 ||
    !Array.isArray(value['from']) ||
    !value['from'].every(isFiniteNumber) ||
    !Array.isArray(value['to']) ||
    !value['to'].every(isFiniteNumber) ||
    !['linear', 'easeIn', 'easeOut', 'easeInOut'].includes(String(value['ease']))
  )
    return undefined;
  if (value['kind'] === 'move') return undefined;
  if (
    value['kind'] === 'stroke' &&
    (value['from'].length !== 1 ||
      value['to'].length !== 1 ||
      value['from'][0]! < 0 ||
      value['from'][0]! > 100 ||
      value['to'][0]! < 0 ||
      value['to'][0]! > 100)
  )
    return undefined;
  const action = value as unknown as TweenAnimationAction;
  if (
    action.kind !== 'rotate' &&
    action.kind !== 'scale' &&
    action.kind !== 'fade' &&
    action.kind !== 'stroke' &&
    action.kind !== 'textProgress' &&
    action.kind !== 'zIndex' &&
    action.kind !== 'pathProgress' &&
    action.kind !== 'textPathOffset' &&
    action.kind !== 'textPathDistance' &&
    action.kind !== 'textPathSpacing'
  ) {
    return {
      id: action.id,
      target: action.target,
      kind: action.kind,
      start: action.start,
      duration: action.duration,
      from: [...action.from],
      to: [...action.to],
      ease: action.ease,
      locked: typeof value['locked'] === 'boolean' ? value['locked'] : false,
    };
  }
  if (action.duration <= 0 && action.keyframes === undefined) return undefined;
  if (action.keyframes !== undefined && !Array.isArray(action.keyframes)) return undefined;

  const keyframes: (AnimationKeyframe<number[]> | undefined)[] = action.keyframes
    ? action.keyframes.map(parseNumericKeyframe)
    : [
        { id: `${action.id}-start`, time: action.start, value: [...action.from] },
        {
          id: `${action.id}-end`,
          time: action.start + action.duration,
          value: [...action.to],
        },
      ];
  if (keyframes.some((keyframe) => !keyframe)) return undefined;
  const ordered = (keyframes as AnimationKeyframe<number[]>[]).sort(
    (first, second) => first.time - second.time,
  );
  if (
    ordered.some(
      (keyframe) =>
        keyframe.time > projectDuration ||
        keyframe.value.length !== action.from.length ||
        (action.kind === 'zIndex' && !Number.isSafeInteger(keyframe.value[0])) ||
        ((action.kind === 'stroke' || action.kind === 'textProgress') &&
          (keyframe.value[0]! < 0 || keyframe.value[0]! > 100)),
    ) ||
    ordered.some((keyframe, index) => index > 0 && keyframe.time - ordered[index - 1]!.time < 1e-8) ||
    new Set(ordered.map((keyframe) => keyframe.id)).size !== ordered.length
  )
    return undefined;
  const first = ordered[0];
  const last = ordered.at(-1);
  if (!first || !last) return undefined;
  if (ordered.length > 1 && last.time <= first.time) return undefined;
  return {
    ...action,
    locked: typeof value['locked'] === 'boolean' ? value['locked'] : false,
    start: first.time,
    duration: last.time - first.time,
    from: [...first.value],
    to: [...last.value],
    keyframes: ordered,
  };
}

function parsePositionKeyframe(value: unknown): PositionAnimationAction['keyframes'][number] | undefined {
  if (
    !isRecord(value) ||
    typeof value['id'] !== 'string' ||
    !isFiniteNumber(value['time']) ||
    value['time'] < 0 ||
    !Array.isArray(value['value']) ||
    value['value'].length !== 2 ||
    !value['value'].every(isFiniteNumber)
  )
    return undefined;
  return {
    id: value['id'],
    time: value['time'],
    value: [value['value'][0], value['value'][1]] as [number, number],
  };
}

function parseNumericKeyframe(value: unknown): AnimationKeyframe<number[]> | undefined {
  if (
    !isRecord(value) ||
    typeof value['id'] !== 'string' ||
    !isFiniteNumber(value['time']) ||
    value['time'] < 0 ||
    !Array.isArray(value['value']) ||
    value['value'].length === 0 ||
    !value['value'].every(isFiniteNumber)
  )
    return undefined;
  return { id: value['id'], time: value['time'], value: [...value['value']] };
}

function migrateLegacyActions(values: unknown[], duration: number): (AnimationAction | undefined)[] {
  return values.map((value) => {
    if (!isRecord(value) || value['kind'] !== 'move') return parseCurrentAction(value, duration);
    if (
      typeof value['id'] !== 'string' ||
      typeof value['target'] !== 'string' ||
      !isFiniteNumber(value['start']) ||
      value['start'] < 0 ||
      !isFiniteNumber(value['duration']) ||
      value['duration'] <= 0 ||
      !Array.isArray(value['from']) ||
      value['from'].length < 2 ||
      !value['from'].slice(0, 2).every(isFiniteNumber) ||
      !Array.isArray(value['to']) ||
      value['to'].length < 2 ||
      !value['to'].slice(0, 2).every(isFiniteNumber)
    )
      return undefined;
    const start = Math.min(duration, value['start']);
    const end = Math.min(duration, value['start'] + value['duration']);
    const keyframes =
      end > start
        ? [
            {
              id: `${value['id']}-start`,
              time: start,
              value: [value['from'][0], value['from'][1]] as [number, number],
            },
            {
              id: `${value['id']}-end`,
              time: end,
              value: [value['to'][0], value['to'][1]] as [number, number],
            },
          ]
        : [
            {
              id: `${value['id']}-end`,
              time: end,
              value: [value['to'][0], value['to'][1]] as [number, number],
            },
          ];
    return {
      id: value['id'],
      target: value['target'],
      kind: 'move',
      keyframes,
      locked: false,
      start: keyframes[0]!.time,
      duration: keyframes.at(-1)!.time - keyframes[0]!.time,
    } satisfies PositionAnimationAction;
  });
}
