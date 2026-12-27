import type {
  AnimationKeyframe,
  EasingKind,
  Project,
  SceneObject,
  TweenAnimationAction,
} from '../../core/models/project.model';

/** Evaluates each action against the base object state so scrubbing is deterministic. */
export function evaluateScene(project: Project, time: number): SceneObject[] {
  return project.objects.map((object) => {
    const state = {
      ...object,
      geometryPoints: object.geometryPoints?.map((point) => ({ ...point })),
    };
    const actions = project.actions
      .filter((action) => action.target === object.id)
      .sort((first, second) => first.start - second.start || first.id.localeCompare(second.id));
    const claimedProperties = new Set<string>();

    for (const action of actions) {
      if (action.kind === 'point') continue;
      const properties = propertiesFor(action.kind);
      if (time < action.start && properties.some((property) => claimedProperties.has(property))) continue;
      properties.forEach((property) => claimedProperties.add(property));
      if (time < action.start && !['move', 'rotate', 'scale', 'fade'].includes(action.kind)) continue;
      if (action.kind === 'move') {
        const position = interpolatePosition(action.keyframes, time);
        if (position) {
          state.x = position[0];
          state.y = position[1];
        }
        continue;
      }
      const progress = ease(action.ease, progressAt(action, time));
      const values = action.keyframes
        ? interpolateTweenKeyframes(action.keyframes, time, action.ease)
        : action.from.map((start, index) => start + ((action.to[index] ?? start) - start) * progress);
      applyAction(state, object, action, values, progress, time);
    }

    const claimedGeometryPoints = new Set<string>();
    for (const action of actions) {
      if (action.kind !== 'point') continue;
      if (time < action.start && claimedGeometryPoints.has(action.pointId)) continue;
      claimedGeometryPoints.add(action.pointId);
      const point = state.geometryPoints?.find((item) => item.id === action.pointId);
      if (!point) continue;
      const value = interpolatePosition(action.keyframes, time);
      if (value) {
        point.x = value[0];
        point.y = value[1];
      }
    }

    return state;
  });
}

function propertiesFor(kind: TweenAnimationAction['kind'] | 'move' | 'point'): string[] {
  switch (kind) {
    case 'move':
      return ['positionX', 'positionY'];
    case 'point':
      return ['geometryPoint'];
    case 'rotate':
      return ['rotation'];
    case 'scale':
    case 'pulse':
      return ['scaleX', 'scaleY'];
    case 'fade':
      return ['opacity'];
    case 'bounce':
      return ['positionY'];
    case 'shake':
      return ['positionX'];
    case 'typewriter':
      return ['text'];
  }
}

function interpolateTweenKeyframes(
  keyframes: NonNullable<TweenAnimationAction['keyframes']>,
  time: number,
  easing: TweenAnimationAction['ease'],
): number[] {
  const first = keyframes[0];
  const last = keyframes.at(-1);
  if (!first || !last) return [];
  if (time <= first.time) return [...first.value];
  if (time >= last.time) return [...last.value];

  for (let index = 1; index < keyframes.length; index += 1) {
    const right = keyframes[index];
    const left = keyframes[index - 1];
    if (!right || !left || time > right.time) continue;
    const progress = Math.max(0, Math.min(1, (time - left.time) / Math.max(0.001, right.time - left.time)));
    const easedProgress = ease(easing, progress);
    return left.value.map((start, valueIndex) => {
      const end = right.value[valueIndex] ?? start;
      return start + (end - start) * easedProgress;
    });
  }
  return [...last.value];
}

export function interpolatePosition(
  keyframes: readonly AnimationKeyframe<[number, number]>[],
  time: number,
): [number, number] | undefined {
  const value = interpolateNumericKeyframes(keyframes, time);
  if (!value) return undefined;
  return [value[0] ?? 0, value[1] ?? 0];
}

export function interpolateNumericKeyframes<TValue extends readonly number[]>(
  keyframes: readonly AnimationKeyframe<TValue>[],
  time: number,
): number[] | undefined {
  if (keyframes.length === 0) return undefined;
  const ordered = [...keyframes].sort((first, second) => first.time - second.time);
  const first = ordered[0];
  const last = ordered.at(-1);
  if (!first || !last) return undefined;
  if (time <= first.time) return [...first.value];
  if (time >= last.time) return [...last.value];

  for (let index = 1; index < ordered.length; index += 1) {
    const right = ordered[index];
    const left = ordered[index - 1];
    if (!right || !left || time > right.time) continue;
    const progress = (time - left.time) / (right.time - left.time);
    return left.value.map((start, valueIndex) => {
      const end = right.value[valueIndex] ?? start;
      return start + (end - start) * progress;
    });
  }
  return [...last.value];
}

function progressAt(action: TweenAnimationAction, time: number): number {
  return Math.max(0, Math.min(1, (time - action.start) / Math.max(0.001, action.duration)));
}

function ease(easing: EasingKind, value: number): number {
  switch (easing) {
    case 'easeIn':
      return value * value;
    case 'easeOut':
      return 1 - (1 - value) * (1 - value);
    case 'easeInOut':
      return value < 0.5 ? 2 * value * value : 1 - Math.pow(-2 * value + 2, 2) / 2;
    default:
      return value;
  }
}

function applyAction(
  state: SceneObject,
  base: SceneObject,
  action: TweenAnimationAction,
  values: number[],
  progress: number,
  time: number,
): void {
  switch (action.kind) {
    case 'rotate':
      state.rotation = values[0] ?? state.rotation;
      break;
    case 'scale':
      state.scaleX = values[0] ?? state.scaleX;
      state.scaleY = values[1] ?? values[0] ?? state.scaleY;
      break;
    case 'fade':
      state.opacity = values[0] ?? state.opacity;
      break;
    case 'bounce':
      if (time <= action.start + action.duration) {
        state.y -= Math.abs(Math.sin(progress * Math.PI * 4)) * (values[0] ?? 0) * (1 - progress);
      }
      break;
    case 'pulse':
      if (time <= action.start + action.duration) {
        const pulse = Math.sin(progress * Math.PI * 4) * (values[0] ?? 0);
        state.scaleX += pulse;
        state.scaleY += pulse;
      }
      break;
    case 'shake':
      if (time <= action.start + action.duration) {
        state.x += Math.sin(progress * Math.PI * (values[1] ?? 1) * 2) * (values[0] ?? 0);
      }
      break;
    case 'typewriter':
      state.text = base.text.slice(0, Math.ceil(base.text.length * progress));
      break;
  }
}
