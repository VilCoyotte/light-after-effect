import type { AnimationAction, AnimationKind } from '../../core/models/project.model';

export interface AnimationInterval {
  id?: string;
  target: string;
  kind: AnimationAction['kind'];
  pointId?: string;
  property?: 'position' | 'incomingTangent' | 'outgoingTangent';
  handleId?: string;
  start: number;
  duration: number;
}

const animatedProperties: Record<AnimationKind, readonly string[]> = {
  move: ['positionX', 'positionY'],
  zIndex: ['zIndex'],
  rotate: ['rotation'],
  scale: ['scaleX', 'scaleY'],
  fade: ['opacity'],
  bounce: ['positionY'],
  pulse: ['scaleX', 'scaleY'],
  shake: ['positionX'],
  typewriter: ['text'],
  stroke: ['strokeProgress'],
  textProgress: ['textProgress'],
  pathProgress: ['pathProgress'],
  textPathOffset: ['textPathOffset'],
  textPathDistance: ['textPathDistance'],
  textPathSpacing: ['textPathSpacing'],
};

function propertiesFor(action: AnimationAction | AnimationInterval): readonly string[] {
  return action.kind === 'point'
    ? [`geometry:${action.pointId ?? ''}:${action.property ?? 'position'}:${action.handleId ?? ''}`]
    : animatedProperties[action.kind];
}

export function findAnimationConflict(
  actions: readonly AnimationAction[],
  candidate: AnimationInterval,
): AnimationAction | undefined {
  return findAnimationConflicts(actions, candidate)[0];
}

export function findAnimationConflicts(
  actions: readonly AnimationAction[],
  candidate: AnimationInterval,
): AnimationAction[] {
  const candidateEnd = candidate.start + candidate.duration;
  const properties = propertiesFor(candidate);

  return actions.filter((action) => {
    if (action.target !== candidate.target || action.id === candidate.id) return false;
    if (!properties.some((property) => propertiesFor(action).includes(property))) return false;
    return candidate.start < action.start + action.duration && action.start < candidateEnd;
  });
}
