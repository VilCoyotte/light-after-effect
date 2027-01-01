import type {
  AnimationKeyframe,
  EasingKind,
  Project,
  SceneObject,
  TweenAnimationAction,
} from '../../core/models/project.model';
import { sampleFollowPath } from './path-geometry';

/** Evaluates each action against the base object state so scrubbing is deterministic. */
export function evaluateScene(project: Project, time: number): SceneObject[] {
  const siblingIndexes = new Map<string, number>();
  const localStates = project.objects.map((object) => {
    const parentKey = object.parentId ?? '';
    const siblingIndex = siblingIndexes.get(parentKey) ?? 0;
    siblingIndexes.set(parentKey, siblingIndex + 1);
    const state = {
      ...object,
      zIndex: object.zIndex ?? siblingIndex,
      stackOrder: object.stackOrder ?? siblingIndex,
      geometryPoints: object.geometryPoints?.map((point) => ({
        ...point,
        ...(point.incomingTangent ? { incomingTangent: { ...point.incomingTangent } } : {}),
        ...(point.outgoingTangent ? { outgoingTangent: { ...point.outgoingTangent } } : {}),
      })),
    };
    const actions = project.actions
      .filter((action) => action.target === object.id)
      .sort((first, second) => first.start - second.start || first.id.localeCompare(second.id));
    const claimedProperties = new Set<string>();

    for (const action of actions) {
      if (action.kind === 'point') continue;
      if (action.kind === 'move' && (object.pathTargetId || object.textPathTargetId)) continue;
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
        ? action.kind === 'zIndex'
          ? interpolateStepKeyframes(action.keyframes, time)
          : interpolateTweenKeyframes(action.keyframes, time, action.ease)
        : action.from.map((start, index) => start + ((action.to[index] ?? start) - start) * progress);
      applyAction(state, object, action, values, progress, time);
    }

    const claimedGeometryProperties = new Set<string>();
    for (const action of actions) {
      if (action.kind !== 'point') continue;
      const property = action.property ?? 'position';
      const claimKey = `${action.pointId}:${property}:${action.handleId ?? ''}`;
      if (time < action.start && claimedGeometryProperties.has(claimKey)) continue;
      claimedGeometryProperties.add(claimKey);
      const point = state.geometryPoints?.find((item) => item.id === action.pointId);
      if (!point) continue;
      const value = interpolatePosition(action.keyframes, time);
      if (value && property === 'position') {
        point.x = value[0];
        point.y = value[1];
      } else if (value && property === 'incomingTangent') {
        const tangent = point.incomingTangent;
        if (tangent && tangent.id === action.handleId) {
          tangent.x = value[0];
          tangent.y = value[1];
        }
      } else if (value && property === 'outgoingTangent') {
        const tangent = point.outgoingTangent;
        if (tangent && tangent.id === action.handleId) {
          tangent.x = value[0];
          tangent.y = value[1];
        }
      }
    }

    if (state.kind === 'bezier') enforceBezierTangentLinks(state, actions, time);

    const lifetimeStart = object.lifetimeStart ?? 0;
    const lifetimeEnd = Math.min(
      project.duration,
      object.lifetimeEndLinked === false ? (object.lifetimeEnd ?? project.duration) : project.duration,
    );
    state.visible = object.visible && Number.isFinite(time) && time >= lifetimeStart && time < lifetimeEnd;

    return state;
  });
  const localById = new Map(localStates.map((object) => [object.id, object]));
  const worldById = new Map<string, SceneObject>();

  const evaluateWorld = (id: string, resolving = new Set<string>()): SceneObject | undefined => {
    if (resolving.has(id)) return undefined;
    const cached = worldById.get(id);
    if (cached) return cached;
    const local = localById.get(id);
    if (!local) return undefined;
    resolving.add(id);
    if (!local.parentId) {
      worldById.set(id, local);
    } else {
      const parent = evaluateWorld(local.parentId, resolving);
      if (!parent || parent.kind !== 'group') {
        resolving.delete(id);
        return undefined;
      }

      const parentPivotX = parent.x + (parent.pivotOffsetX ?? 0);
      const parentPivotY = parent.y + (parent.pivotOffsetY ?? 0);
      const radians = (parent.rotation * Math.PI) / 180;
      const parentPivotLocalX = (parent.width * (parent.pivotX ?? 50)) / 100 - parent.width / 2;
      const parentPivotLocalY = (parent.height * (parent.pivotY ?? 50)) / 100 - parent.height / 2;
      const localX = (local.x - parentPivotLocalX) * parent.scaleX;
      const localY = (local.y - parentPivotLocalY) * parent.scaleY;
      const worldPivotX = parentPivotX + localX * Math.cos(radians) - localY * Math.sin(radians);
      const worldPivotY = parentPivotY + localX * Math.sin(radians) + localY * Math.cos(radians);
      const offsetX = (local.pivotOffsetX ?? 0) * parent.scaleX;
      const offsetY = (local.pivotOffsetY ?? 0) * parent.scaleY;
      worldById.set(id, {
        ...local,
        x: worldPivotX,
        y: worldPivotY,
        pivotOffsetX: offsetX * Math.cos(radians) - offsetY * Math.sin(radians),
        pivotOffsetY: offsetX * Math.sin(radians) + offsetY * Math.cos(radians),
        rotation: parent.rotation + local.rotation,
        scaleX: parent.scaleX * local.scaleX,
        scaleY: parent.scaleY * local.scaleY,
        opacity: parent.opacity * local.opacity,
        visible: parent.visible && local.visible,
      });
    }
    const state = worldById.get(id)!;
    if (local.pathTargetId) {
      const support = evaluateWorld(local.pathTargetId, resolving);
      const sample = support
        ? sampleFollowPath(support, local.pathProgress ?? 0, local.pathDirection ?? 'normal')
        : undefined;
      if (sample) {
        const desiredPivot = {
          x: sample.x - (state.pivotOffsetX ?? 0),
          y: sample.y - (state.pivotOffsetY ?? 0),
        };
        state.x = desiredPivot.x;
        state.y = desiredPivot.y;
        if (local.pathOrientation === 'tangent') {
          state.rotation = (Math.atan2(sample.tangentY, sample.tangentX) * 180) / Math.PI + local.rotation;
        }
      }
    }
    resolving.delete(id);
    return state;
  };

  const childrenByParent = new Map<string, SceneObject[]>();
  for (const object of localStates) {
    if (!object.parentId) continue;
    const siblings = childrenByParent.get(object.parentId) ?? [];
    siblings.push(object);
    childrenByParent.set(object.parentId, siblings);
  }
  const result: SceneObject[] = [];
  const appendBranch = (object: SceneObject, visited: Set<string>) => {
    if (visited.has(object.id)) return;
    visited.add(object.id);
    const state = evaluateWorld(object.id);
    if (state) result.push(state);
    if (object.kind === 'group') {
      for (const child of [...(childrenByParent.get(object.id) ?? [])].sort(compareStacking)) {
        appendBranch(child, visited);
      }
      if (object.clipContent) {
        const content = object.clipContent;
        const wrappedTime = wrapClipTime(time, content.duration);
        const internalProject: Project = {
          version: 5,
          name: object.name,
          width: content.width,
          height: content.height,
          fps: project.fps,
          duration: content.duration,
          backgroundColor: null,
          objects: content.objects,
          actions: content.actions,
        };
        const parent = worldById.get(object.id);
        if (parent) {
          const internalObjects = evaluateScene(internalProject, wrappedTime);
          const idMap = new Map(internalObjects.map((member) => [member.id, `${object.id}::${member.id}`]));
          for (const member of internalObjects) {
            const runtimeId = idMap.get(member.id)!;
            const parentId = member.parentId ? (idMap.get(member.parentId) ?? object.id) : object.id;
            const transformed = composeClipMember(member, parent);
            result.push({
              ...transformed,
              id: runtimeId,
              parentId,
              ...(member.pathTargetId ? { pathTargetId: idMap.get(member.pathTargetId) } : {}),
              ...(member.textPathTargetId ? { textPathTargetId: idMap.get(member.textPathTargetId) } : {}),
              clipContent: undefined,
            });
          }
        }
      }
    }
  };
  const visited = new Set<string>();
  for (const object of localStates.filter((candidate) => !candidate.parentId).sort(compareStacking)) {
    appendBranch(object, visited);
  }
  return result;
}

/** Local clip time wraps independently while frame evaluation remains stateless. */
export function wrapClipTime(time: number, duration: number): number {
  if (!Number.isFinite(time) || !Number.isFinite(duration) || duration <= 0) return 0;
  const wrapped = time % duration;
  return wrapped < 0 ? wrapped + duration : wrapped;
}

function composeClipMember(member: SceneObject, parent: SceneObject): SceneObject {
  const parentPivotX = parent.x + (parent.pivotOffsetX ?? 0);
  const parentPivotY = parent.y + (parent.pivotOffsetY ?? 0);
  const radians = (parent.rotation * Math.PI) / 180;
  const parentPivotLocalX = (parent.width * (parent.pivotX ?? 50)) / 100 - parent.width / 2;
  const parentPivotLocalY = (parent.height * (parent.pivotY ?? 50)) / 100 - parent.height / 2;
  const localX = (member.x - parentPivotLocalX) * parent.scaleX;
  const localY = (member.y - parentPivotLocalY) * parent.scaleY;
  const offsetX = (member.pivotOffsetX ?? 0) * parent.scaleX;
  const offsetY = (member.pivotOffsetY ?? 0) * parent.scaleY;
  return {
    ...member,
    x: parentPivotX + localX * Math.cos(radians) - localY * Math.sin(radians),
    y: parentPivotY + localX * Math.sin(radians) + localY * Math.cos(radians),
    pivotOffsetX: offsetX * Math.cos(radians) - offsetY * Math.sin(radians),
    pivotOffsetY: offsetX * Math.sin(radians) + offsetY * Math.cos(radians),
    rotation: parent.rotation + member.rotation,
    scaleX: parent.scaleX * member.scaleX,
    scaleY: parent.scaleY * member.scaleY,
    opacity: parent.opacity * member.opacity,
    visible: parent.visible && member.visible,
  };
}

function compareStacking(first: SceneObject, second: SceneObject): number {
  return (first.zIndex ?? 0) - (second.zIndex ?? 0) || (first.stackOrder ?? 0) - (second.stackOrder ?? 0);
}

/** Step interpolation switches to the right value exactly at its keyframe time. */
function interpolateStepKeyframes(
  keyframes: NonNullable<TweenAnimationAction['keyframes']>,
  time: number,
): number[] {
  const ordered = [...keyframes].sort((first, second) => first.time - second.time);
  const first = ordered[0];
  if (!first) return [];
  let value = first.value;
  for (const keyframe of ordered.slice(1)) {
    if (time < keyframe.time) break;
    value = keyframe.value;
  }
  return [...value];
}

function enforceBezierTangentLinks(
  object: SceneObject,
  actions: readonly Project['actions'][number][],
  time: number,
): void {
  for (const point of object.geometryPoints ?? []) {
    if (point.tangentMode === 'independent' || !point.incomingTangent || !point.outgoingTangent) continue;
    const tangentActions = actions.filter(
      (action) =>
        action.kind === 'point' &&
        action.pointId === point.id &&
        ((action.property === 'incomingTangent' && action.handleId === point.incomingTangent?.id) ||
          (action.property === 'outgoingTangent' && action.handleId === point.outgoingTangent?.id)),
    );
    if (!tangentActions.length) continue;
    const driver = tangentActions.filter((action) => action.start <= time).at(-1) ?? tangentActions[0]!;
    if (driver.kind !== 'point') continue;
    const drivingIncoming = driver.property === 'incomingTangent';
    const source = drivingIncoming ? point.incomingTangent : point.outgoingTangent;
    const partner = drivingIncoming ? point.outgoingTangent : point.incomingTangent;
    const sourceLength = Math.hypot(source.x, source.y);
    if (sourceLength <= 1e-10) {
      partner.x = 0;
      partner.y = 0;
      continue;
    }
    const partnerLength = point.tangentMode === 'symmetric' ? sourceLength : Math.hypot(partner.x, partner.y);
    const direction = { x: -source.x / sourceLength, y: -source.y / sourceLength };
    partner.x = direction.x * partnerLength;
    partner.y = direction.y * partnerLength;
  }
}

function propertiesFor(kind: TweenAnimationAction['kind'] | 'move' | 'point'): string[] {
  switch (kind) {
    case 'move':
      return ['positionX', 'positionY'];
    case 'point':
      return ['geometryPoint'];
    case 'rotate':
      return ['rotation'];
    case 'zIndex':
      return ['zIndex'];
    case 'scale':
    case 'pulse':
      return ['scaleX', 'scaleY'];
    case 'fade':
      return ['opacity'];
    case 'stroke':
      return ['strokeProgress'];
    case 'pathProgress':
      return ['pathProgress'];
    case 'textProgress':
      return ['textProgress'];
    case 'textPathOffset':
      return ['textPathOffset'];
    case 'textPathDistance':
      return ['textPathDistance'];
    case 'textPathSpacing':
      return ['textPathSpacing'];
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
    case 'zIndex':
      state.zIndex = Math.round(values[0] ?? state.zIndex ?? 0);
      break;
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
    case 'stroke':
      state.strokeProgress = Math.max(0, Math.min(100, values[0] ?? state.strokeProgress ?? 100));
      break;
    case 'pathProgress':
      state.pathProgress = values[0] ?? state.pathProgress ?? 0;
      break;
    case 'textProgress':
      state.textProgress = Math.max(0, Math.min(100, values[0] ?? state.textProgress ?? 100));
      break;
    case 'textPathOffset':
      state.textPathOffset = values[0] ?? state.textPathOffset ?? 0;
      break;
    case 'textPathDistance':
      state.textPathDistance = values[0] ?? state.textPathDistance ?? 0;
      break;
    case 'textPathSpacing':
      state.textPathSpacing = values[0] ?? state.textPathSpacing ?? 0;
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
