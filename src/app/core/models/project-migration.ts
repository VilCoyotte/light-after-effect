import type {
  AnimationKeyframe,
  AnimationAction,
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
  'line',
  'arrow',
  'text',
  'image',
]);
const animationKinds = new Set<AnimationAction['kind']>([
  'move',
  'rotate',
  'scale',
  'fade',
  'bounce',
  'pulse',
  'shake',
  'typewriter',
]);

export function parseProjectData(value: unknown): Project {
  if (
    !isRecord(value) ||
    (value['version'] !== 1 && value['version'] !== 2) ||
    typeof value['name'] !== 'string'
  ) {
    throw new Error('Unsupported or invalid project file.');
  }
  if (![value['width'], value['height'], value['fps'], value['duration']].every(isPositiveFiniteNumber)) {
    throw new Error('Project dimensions, frame rate and duration must be positive numbers.');
  }
  if (!Array.isArray(value['objects']) || !value['objects'].every(isSceneObject)) {
    throw new Error('Project contains an invalid scene object.');
  }
  if (!Array.isArray(value['actions'])) {
    throw new Error('Project contains an invalid animation action.');
  }
  const projectDuration = value['duration'] as number;
  const actions =
    value['version'] === 1
      ? migrateLegacyActions(value['actions'], projectDuration)
      : value['actions'].map((action) => parseCurrentAction(action, projectDuration));
  if (actions.some((action) => !action)) throw new Error('Project contains an invalid animation action.');
  if (new Set(value['objects'].map((object) => object.id)).size !== value['objects'].length) {
    throw new Error('Project contains duplicate scene object identifiers.');
  }
  const objectIds = new Set(value['objects'].map((object) => object.id));
  const parsedActions = actions as AnimationAction[];
  if (parsedActions.some((action) => !objectIds.has(action.target))) {
    throw new Error('An animation refers to a missing scene object.');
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
  return { ...(value as unknown as Project), version: 2, actions: parsedActions };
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
  const allowsZeroBounds =
    value['kind'] === 'line' || value['kind'] === 'arrow' || value['kind'] === 'triangle';
  if (
    allowsZeroBounds
      ? (value['width'] as number) < 0 || (value['height'] as number) < 0
      : (value['width'] as number) <= 0 || (value['height'] as number) <= 0
  )
    return false;
  if ((value['opacity'] as number) < 0 || (value['opacity'] as number) > 1) return false;
  if (typeof value['color'] !== 'string' || typeof value['text'] !== 'string') return false;
  if (typeof value['visible'] !== 'boolean' || typeof value['locked'] !== 'boolean') return false;
  if (value['fontFamily'] !== undefined && typeof value['fontFamily'] !== 'string') return false;
  if (
    [value['pivotX'], value['pivotY'], value['pivotOffsetX'], value['pivotOffsetY']].some(
      (field) => field !== undefined && !isFiniteNumber(field),
    ) ||
    (value['pivotLocked'] !== undefined && typeof value['pivotLocked'] !== 'boolean')
  )
    return false;
  if (
    value['geometryPoints'] !== undefined &&
    (!Array.isArray(value['geometryPoints']) ||
      !value['geometryPoints'].every(
        (point) =>
          Array.isArray(point) &&
          point.length === 2 &&
          point.every((coordinate) => isFiniteNumber(coordinate)),
      ))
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
  const action = value as unknown as TweenAnimationAction;
  if (action.kind !== 'rotate' && action.kind !== 'scale' && action.kind !== 'fade') {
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
      (keyframe) => keyframe.time > projectDuration || keyframe.value.length !== action.from.length,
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
