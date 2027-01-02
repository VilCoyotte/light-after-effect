import type { AnimatedClipContent, AnimationAction, Project, SceneObject } from './project.model';
import { parseProjectData } from './project-migration';

export interface CreatedAnimatedClip {
  project: Project;
  clipId: string;
}

export interface AnimatedClipFile {
  format: 'laeclip';
  version: 1;
  clip: AnimatedClipContent;
}

export function serializeAnimatedClipFile(content: AnimatedClipContent): string {
  const parsedContent = parseAnimatedClipFile({ format: 'laeclip', version: 1, clip: content }).clip;
  if (
    parsedContent.objects.some((object) => object.kind === 'image' && !object.src?.startsWith('data:image/'))
  ) {
    throw new Error('Clip images must be embedded before export.');
  }
  return JSON.stringify(
    { format: 'laeclip', version: 1, clip: parsedContent } satisfies AnimatedClipFile,
    null,
    2,
  );
}

/** Reconstructs editable composition coordinates from the clip-centered coordinate system. */
export function createProjectFromAnimatedClip(content: AnimatedClipContent): Project {
  const project: Project = {
    version: 5,
    name: content.name,
    width: content.width,
    height: content.height,
    fps: content.fps ?? 30,
    duration: content.duration,
    backgroundColor: null,
    objects: structuredClone(content.objects),
    actions: structuredClone(content.actions),
  };
  const rootIds = new Set(project.objects.filter((object) => !object.parentId).map((object) => object.id));
  for (const object of project.objects) {
    if (!rootIds.has(object.id)) continue;
    object.x += project.width / 2;
    object.y += project.height / 2;
  }
  for (const action of project.actions) {
    if (action.kind !== 'move' || !rootIds.has(action.target)) continue;
    action.keyframes = action.keyframes.map((keyframe) => ({
      ...keyframe,
      value: [keyframe.value[0] + project.width / 2, keyframe.value[1] + project.height / 2],
    }));
  }
  return project;
}

/** Builds an export-only clip snapshot without changing the source project. */
export function createAnimatedClipContentFromProject(
  project: Project,
  selectedIds?: readonly string[],
  name = project.name,
): AnimatedClipContent {
  const byId = new Map(project.objects.map((object) => [object.id, object]));
  const selected = selectedIds === undefined
    ? project.objects
    : selectedIds.map((id) => byId.get(id)).filter((object): object is SceneObject => !!object);
  if (selectedIds && selected.length !== selectedIds.length) {
    throw new Error('The selection contains an object that is no longer in the composition.');
  }
  if (selected.length === 0) throw new Error('Choose at least one object to export as an animated clip.');

  const includedIds = new Set<string>();
  const includeHierarchy = (object: SceneObject): void => {
    let current: SceneObject | undefined = object;
    while (current && !includedIds.has(current.id)) {
      includedIds.add(current.id);
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }
    if (object.kind !== 'group') return;
    for (const child of project.objects) {
      if (child.parentId === object.id) includeHierarchy(child);
    }
  };
  selected.forEach(includeHierarchy);

  // Keep path supports and their parent transforms when a selected object refers to them.
  let dependencyChanged = true;
  while (dependencyChanged) {
    dependencyChanged = false;
    for (const object of project.objects) {
      if (!includedIds.has(object.id)) continue;
      for (const targetId of [object.pathTargetId, object.textPathTargetId]) {
        const target = targetId ? byId.get(targetId) : undefined;
        if (target && !includedIds.has(target.id)) {
          includeHierarchy(target);
          dependencyChanged = true;
        }
      }
    }
  }

  const objects = project.objects
    .filter((object) => includedIds.has(object.id))
    .map((object) => structuredClone(object));
  const rootIds = new Set(objects.filter((object) => !object.parentId).map((object) => object.id));
  for (const object of objects) {
    if (!rootIds.has(object.id)) continue;
    object.x -= project.width / 2;
    object.y -= project.height / 2;
  }
  const actions = project.actions
    .filter((action) => includedIds.has(action.target))
    .map((action) => structuredClone(action));
  for (const action of actions) {
    if (action.kind !== 'move' || !rootIds.has(action.target)) continue;
    action.keyframes = action.keyframes.map((keyframe) => ({
      ...keyframe,
      value: [keyframe.value[0] - project.width / 2, keyframe.value[1] - project.height / 2],
    }));
  }
  return {
    version: 1,
    name,
    width: project.width,
    height: project.height,
    fps: project.fps,
    duration: project.duration,
    objects,
    actions,
  };
}

export function parseAnimatedClipFile(value: unknown): AnimatedClipFile {
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value) ||
    (value as Record<string, unknown>)['format'] !== 'laeclip' ||
    (value as Record<string, unknown>)['version'] !== 1
  ) {
    throw new Error('Unsupported or invalid animated clip file.');
  }
  const candidate = (value as Record<string, unknown>)['clip'];
  if (typeof candidate !== 'object' || candidate === null || Array.isArray(candidate)) {
    throw new Error('Animated clip file has no clip content.');
  }
  const content = candidate as Record<string, unknown>;
  const checked = parseProjectDataForClip(content);
  if (checked.objects.some((object) => object.kind === 'image' && !object.src?.startsWith('data:image/'))) {
    throw new Error('Animated clip images must be embedded in the clip file.');
  }
  return { format: 'laeclip', version: 1, clip: checked };
}

/** Converts a group and its descendants to one reusable clip while preserving local coordinates. */
export function createAnimatedClipFromGroup(project: Project, groupId: string): CreatedAnimatedClip {
  const group = project.objects.find((object) => object.id === groupId && object.kind === 'group');
  if (!group) throw new Error('An animated clip must be created from an existing group.');
  if (group.clipContent) throw new Error('This group is already an animated clip.');

  const childrenByParent = new Map<string, SceneObject[]>();
  for (const object of project.objects) {
    if (!object.parentId) continue;
    const siblings = childrenByParent.get(object.parentId) ?? [];
    siblings.push(object);
    childrenByParent.set(object.parentId, siblings);
  }
  const members: SceneObject[] = [];
  const visit = (parentId: string): void => {
    for (const child of childrenByParent.get(parentId) ?? []) {
      members.push(child);
      if (child.kind === 'group') visit(child.id);
    }
  };
  visit(group.id);
  if (members.length === 0) throw new Error('An empty group cannot be converted to an animated clip.');

  const memberIds = new Set(members.map((member) => member.id));
  const externalReference = project.objects.find(
    (object) =>
      !memberIds.has(object.id) &&
      (memberIds.has(object.pathTargetId ?? '') || memberIds.has(object.textPathTargetId ?? '')),
  );
  if (externalReference) {
    throw new Error(`Object « ${externalReference.name} » refers to content inside this group.`);
  }
  const unsupportedDependency = members.find(
    (member) =>
      (member.pathTargetId && !memberIds.has(member.pathTargetId)) ||
      (member.textPathTargetId && !memberIds.has(member.textPathTargetId)),
  );
  if (unsupportedDependency) {
    throw new Error(`Object « ${unsupportedDependency.name} » uses a path outside this group.`);
  }
  if (members.some((member) => member.clipContent)) {
    throw new Error('Animated clips cannot contain other animated clips.');
  }

  const actions = project.actions.filter((action) => memberIds.has(action.target));
  const firstActionTime = actions.reduce((earliest, action) => Math.min(earliest, action.start), Infinity);
  const timelineOffset = Number.isFinite(firstActionTime) ? firstActionTime : 0;
  const lastActionTime = actions.reduce(
    (latest, action) => Math.max(latest, action.start + action.duration),
    0,
  );
  const duration = Math.max(1 / project.fps, lastActionTime - timelineOffset);
  const clipObjects = members.map((member) => ({
    ...member,
    ...(member.parentId === group.id ? { parentId: null } : {}),
    ...(member.lifetimeStart !== undefined
      ? { lifetimeStart: Math.max(0, member.lifetimeStart - timelineOffset) }
      : {}),
    ...(member.lifetimeEnd !== undefined && member.lifetimeEndLinked === false
      ? { lifetimeEnd: Math.max(0, member.lifetimeEnd - timelineOffset) }
      : {}),
    ...(member.lifetimeEndLinked !== false ? { lifetimeEndLinked: true } : {}),
  }));
  const clipActions = actions.map((action): AnimationAction => {
    const shifted = structuredClone(action);
    shifted.start -= timelineOffset;
    if (shifted.keyframes) {
      shifted.keyframes = shifted.keyframes.map((keyframe) => ({
        ...keyframe,
        time: keyframe.time - timelineOffset,
      }));
    }
    return shifted;
  });
  const content: AnimatedClipContent = {
    version: 1,
    name: group.name,
    width: group.width,
    height: group.height,
    fps: project.fps,
    duration,
    objects: clipObjects,
    actions: clipActions,
  };
  const remainingIds = new Set([
    group.id,
    ...project.objects.filter((object) => !memberIds.has(object.id)).map((item) => item.id),
  ]);
  return {
    clipId: group.id,
    project: {
      ...project,
      objects: project.objects
        .filter((object) => !memberIds.has(object.id))
        .map((object) => (object.id === group.id ? { ...object, clipContent: content } : object)),
      actions: project.actions.filter(
        (action) => remainingIds.has(action.target) && !memberIds.has(action.target),
      ),
    },
  };
}

export function updateAnimatedClipDuration(
  content: AnimatedClipContent,
  duration: number,
): AnimatedClipContent {
  if (!Number.isFinite(duration) || duration <= 0)
    throw new Error('Clip duration must be a positive finite number.');
  const latestActionEnd = content.actions.reduce(
    (latest, action) => Math.max(latest, action.start + action.duration),
    0,
  );
  if (duration + 1e-8 < latestActionEnd) {
    throw new Error('Clip duration cannot end before one of its internal animations.');
  }
  return { ...content, duration };
}

export function remapAnimatedClipIds(content: AnimatedClipContent): AnimatedClipContent {
  const objectIds = new Map<string, string>();
  const actionIds = new Map<string, string>();
  const pointIds = new Map<string, string>();
  const handleIds = new Map<string, string>();
  const keyframeIds = new Map<string, string>();
  const mapId = (ids: Map<string, string>, id: string): string => {
    let remapped = ids.get(id);
    if (!remapped) {
      remapped = crypto.randomUUID();
      ids.set(id, remapped);
    }
    return remapped;
  };
  const objects = content.objects.map((object) => ({
    ...object,
    id: mapId(objectIds, object.id),
    ...(object.parentId ? { parentId: mapId(objectIds, object.parentId) } : {}),
    ...(object.pathTargetId ? { pathTargetId: mapId(objectIds, object.pathTargetId) } : {}),
    ...(object.textPathTargetId ? { textPathTargetId: mapId(objectIds, object.textPathTargetId) } : {}),
    ...(object.geometryPoints
      ? {
          geometryPoints: object.geometryPoints.map((point) => ({
            ...point,
            id: mapId(pointIds, point.id),
            ...(point.incomingTangent
              ? {
                  incomingTangent: {
                    ...point.incomingTangent,
                    id: mapId(handleIds, point.incomingTangent.id),
                  },
                }
              : {}),
            ...(point.outgoingTangent
              ? {
                  outgoingTangent: {
                    ...point.outgoingTangent,
                    id: mapId(handleIds, point.outgoingTangent.id),
                  },
                }
              : {}),
          })),
        }
      : {}),
  }));
  const actions = content.actions.map((action) => {
    const identity = { id: mapId(actionIds, action.id), target: mapId(objectIds, action.target) };
    if (action.kind === 'move') {
      return {
        ...action,
        ...identity,
        keyframes: action.keyframes.map((keyframe) => ({
          ...keyframe,
          id: mapId(keyframeIds, keyframe.id),
          value: [...keyframe.value] as [number, number],
        })),
      };
    }
    if (action.kind === 'point') {
      return {
        ...action,
        ...identity,
        pointId: mapId(pointIds, action.pointId),
        ...(action.handleId ? { handleId: mapId(handleIds, action.handleId) } : {}),
        keyframes: action.keyframes.map((keyframe) => ({ ...keyframe, id: mapId(keyframeIds, keyframe.id) })),
      };
    }
    return {
      ...action,
      ...identity,
      ...(action.keyframes
        ? {
            keyframes: action.keyframes.map((keyframe) => ({
              ...keyframe,
              id: mapId(keyframeIds, keyframe.id),
            })),
          }
        : {}),
    };
  });
  return { ...content, objects, actions };
}

function parseProjectDataForClip(content: Record<string, unknown>): AnimatedClipContent {
  const project = parseProjectData({
    version: 5,
    name: 'Animated clip validation',
    width: 1,
    height: 1,
    fps: typeof content['fps'] === 'number' ? content['fps'] : 30,
    duration: 1,
    objects: [
      {
        id: 'clip-validation',
        name: typeof content['name'] === 'string' ? content['name'] : 'Clip',
        kind: 'group',
        x: 0,
        y: 0,
        width: 1,
        height: 1,
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
        opacity: 1,
        color: '#ffffff',
        text: '',
        visible: true,
        locked: false,
        clipContent: content,
      },
    ],
    actions: [],
  });
  const clip = project.objects[0]?.clipContent;
  if (!clip) throw new Error('Animated clip content is invalid.');
  return clip;
}
