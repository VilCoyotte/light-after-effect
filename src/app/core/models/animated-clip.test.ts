import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createAnimatedClipContentFromProject,
  createAnimatedClipFromGroup,
  createProjectFromAnimatedClip,
  parseAnimatedClipFile,
  remapAnimatedClipIds,
  serializeAnimatedClipFile,
  updateAnimatedClipDuration,
} from './animated-clip';
import type { Project } from './project.model';
import { evaluateScene, wrapClipTime } from '../../engine/animation/animation-evaluator';
import { parseProjectData } from './project-migration';

const object = (id: string, kind: 'group' | 'circle', parentId?: string) => ({
  id,
  name: id,
  kind,
  ...(parentId ? { parentId } : {}),
  x: id === 'clip-root' ? 100 : 10,
  y: 20,
  width: 100,
  height: 100,
  scaleX: 1,
  scaleY: 1,
  rotation: 0,
  opacity: 1,
  color: '#ffffff',
  text: '',
  visible: true,
  locked: false,
});

test('composition and selection export snapshots preserve project data without converting source objects', () => {
  const project: Project = {
    version: 5,
    name: 'Character',
    width: 640,
    height: 360,
    fps: 30,
    duration: 8,
    objects: [
      object('character', 'group'),
      object('body', 'circle', 'character'),
      object('flame', 'circle'),
      object('support', 'circle'),
    ],
    actions: [
      {
        id: 'flame-pulse',
        target: 'flame',
        kind: 'move',
        start: 1,
        duration: 3,
        locked: false,
        keyframes: [
          { id: 'pulse-a', time: 1, value: [1, 1] },
          { id: 'pulse-b', time: 4, value: [2, 2] },
        ],
      },
    ],
  };
  const sourceSnapshot = structuredClone(project);
  const composition = createAnimatedClipContentFromProject(project);
  assert.equal(composition.fps, 30);
  assert.equal(composition.duration, 8);
  assert.equal(composition.objects.length, 4);
  assert.deepEqual([composition.objects.find((item) => item.id === 'character')?.x,
    composition.objects.find((item) => item.id === 'character')?.y], [-310, -160]);
  assert.equal(composition.actions[0]?.target, 'flame');
  assert.deepEqual(composition.actions[0]?.keyframes?.[0]?.value, [-319, -179]);

  const selection = createAnimatedClipContentFromProject(project, ['character', 'flame'], 'Selected');
  assert.equal(selection.name, 'Selected');
  assert.deepEqual(selection.objects.map((item) => item.id), ['character', 'body', 'flame']);
  assert.equal(selection.actions.length, 1);
  assert.deepEqual(project, sourceSnapshot);
  assert.throws(() => createAnimatedClipContentFromProject(project, []), /at least one object/i);
  assert.throws(() => createAnimatedClipContentFromProject(project, ['missing']), /no longer in the composition/i);

  const withPathDependency: Project = {
    ...project,
    objects: [
      ...project.objects,
      { ...object('path-support', 'circle'), visible: false },
      { ...object('follower', 'circle'), pathTargetId: 'path-support' },
    ],
  };
  const dependentSelection = createAnimatedClipContentFromProject(withPathDependency, ['follower']);
  assert.deepEqual(dependentSelection.objects.map((item) => item.id), ['path-support', 'follower']);
});

test('opening a clip reconstructs editable root coordinates, movement keyframes, and source cadence', () => {
  const project: Project = {
    version: 5,
    name: 'Root coordinates',
    width: 800,
    height: 600,
    fps: 24,
    duration: 4,
    objects: [object('root', 'group'), object('child', 'circle', 'root')],
    actions: [
      {
        id: 'root-move',
        target: 'root',
        kind: 'move',
        start: 0,
        duration: 1,
        locked: false,
        keyframes: [
          { id: 'root-start', time: 0, value: [400, 300] },
          { id: 'root-end', time: 1, value: [500, 350] },
        ],
      },
    ],
  };
  const clip = createAnimatedClipContentFromProject(project);
  const opened = createProjectFromAnimatedClip(clip);
  assert.equal(opened.fps, 24);
  assert.equal(opened.duration, project.duration);
  assert.deepEqual(opened.objects, project.objects);
  assert.deepEqual(opened.actions, project.actions);
  const legacy = createProjectFromAnimatedClip({ ...clip, fps: undefined });
  assert.equal(legacy.fps, 30);
});

test('clip creation preserves members and actions and rejects external path dependencies', () => {
  const project: Project = {
    version: 5,
    name: 'clip test',
    width: 100,
    height: 100,
    fps: 30,
    duration: 10,
    objects: [object('clip-root', 'group'), object('flame', 'circle', 'clip-root')],
    actions: [
      {
        id: 'pulse',
        target: 'flame',
        kind: 'scale',
        start: 2,
        duration: 2,
        from: [1, 1],
        to: [2, 2],
        ease: 'linear',
        keyframes: [
          { id: 'pulse-start', time: 2, value: [1, 1] },
          { id: 'pulse-end', time: 4, value: [2, 2] },
        ],
      },
    ],
  };
  const converted = createAnimatedClipFromGroup(project, 'clip-root').project;
  const clip = converted.objects[0]!;
  assert.equal(clip.clipContent?.duration, 2);
  assert.equal(clip.clipContent?.objects[0]?.parentId, null);
  assert.deepEqual(
    clip.clipContent?.actions[0]?.keyframes?.map((keyframe) => keyframe.time),
    [0, 2],
  );
  assert.equal(converted.objects.length, 1);
  assert.equal(converted.actions.length, 0);
  assert.equal(parseProjectData(converted).objects[0]?.clipContent?.duration, 2);

  const invalid = structuredClone(project);
  invalid.objects.push({ ...object('external', 'circle'), pathTargetId: 'flame' });
  assert.throws(() => createAnimatedClipFromGroup(invalid, 'clip-root'), /refers to content inside/i);
});

test('clip time wraps deterministically and external transforms compose with internal animation', () => {
  const project: Project = {
    version: 5,
    name: 'wrapped clip',
    width: 100,
    height: 100,
    fps: 30,
    duration: 10,
    objects: [
      {
        ...object('clip-root', 'group'),
        clipContent: {
          version: 1,
          name: 'wrapped clip',
          width: 100,
          height: 100,
          duration: 2,
          objects: [object('flame', 'circle')],
          actions: [
            {
              id: 'pulse',
              target: 'flame',
              kind: 'scale',
              start: 0,
              duration: 2,
              from: [1, 1],
              to: [3, 3],
              ease: 'linear',
              keyframes: [
                { id: 'pulse-start', time: 0, value: [1, 1] },
                { id: 'pulse-end', time: 2, value: [3, 3] },
              ],
            },
          ],
        },
      },
    ],
    actions: [],
  };
  const atOne = evaluateScene(project, 1).find((item) => item.id === 'clip-root::flame');
  const atThree = evaluateScene(project, 3).find((item) => item.id === 'clip-root::flame');
  const atZero = evaluateScene(project, 0).find((item) => item.id === 'clip-root::flame');
  assert.equal(atOne?.scaleX, 2);
  assert.equal(atOne?.x, 110);
  assert.equal(atThree?.scaleX, 2);
  assert.deepEqual([atZero?.x, atZero?.scaleX], [110, 1]);
  assert.equal(wrapClipTime(10, 2), 0);
  assert.equal(wrapClipTime(11, 2), 1);
  assert.equal(wrapClipTime(-1, 2), 1);
  assert.equal(wrapClipTime(Number.NaN, 2), 0);
});

test('clip duration stays positive and cannot truncate an internal animation; imported IDs are independent', () => {
  const content = {
    version: 1 as const,
    name: 'clip',
    width: 100,
    height: 100,
    duration: 2,
    objects: [object('member', 'circle')],
    actions: [
      {
        id: 'move',
        target: 'member',
        kind: 'move' as const,
        start: 0,
        duration: 2,
        locked: false,
        keyframes: [
          { id: 'a', time: 0, value: [0, 0] as [number, number] },
          { id: 'b', time: 2, value: [1, 1] as [number, number] },
        ],
      },
    ],
  };
  assert.equal(updateAnimatedClipDuration(content, 3).duration, 3);
  assert.throws(() => updateAnimatedClipDuration(content, 1), /cannot end before/i);
  const first = remapAnimatedClipIds(content);
  const second = remapAnimatedClipIds(content);
  assert.notEqual(first.objects[0]?.id, second.objects[0]?.id);
  assert.equal(first.actions[0]?.target, first.objects[0]?.id);
});

test('standalone clip files validate embedded resources and remap internal path references', () => {
  const content = {
    version: 1 as const,
    name: 'Satellite',
    width: 120,
    height: 80,
    duration: 2,
    objects: [
      { ...object('support', 'circle'), fillEnabled: false, strokeEnabled: true },
      { ...object('follower', 'circle'), pathTargetId: 'support', pathProgress: 20 },
      { ...object('asset', 'circle'), kind: 'image' as const, src: 'data:image/png;base64,AA==' },
    ],
    actions: [
      {
        id: 'orbit',
        target: 'follower',
        kind: 'pathProgress' as const,
        start: 0,
        duration: 2,
        from: [20],
        to: [120],
        ease: 'linear' as const,
        keyframes: [
          { id: 'orbit-start', time: 0, value: [20] },
          { id: 'orbit-end', time: 2, value: [120] },
        ],
      },
    ],
  };
  const encoded = serializeAnimatedClipFile(content);
  const parsed = parseAnimatedClipFile(JSON.parse(encoded)).clip;
  assert.equal(parsed.duration, 2);
  assert.equal(parsed.objects.find((item) => item.id === 'asset')?.src, 'data:image/png;base64,AA==');
  const remapped = remapAnimatedClipIds(parsed);
  const follower = remapped.objects.find((item) => item.name === 'follower');
  assert.equal(follower?.pathTargetId, remapped.objects.find((item) => item.name === 'support')?.id);
  assert.notEqual(follower?.id, parsed.objects.find((item) => item.name === 'follower')?.id);
  assert.throws(
    () => parseAnimatedClipFile({ format: 'laeclip', version: 1, clip: { ...content, duration: 0 } }),
    /invalid scene object/i,
  );
});
