import { Injectable, inject } from '@angular/core';
import type { AnimationKind, Project, SceneObject, SceneObjectKind } from '../models/project.model';
import { evaluateScene } from '../../engine/animation/animation-evaluator';
import {
  isClosedPathSupport,
  isPathSupport,
  pathLengthForObject,
} from '../../engine/animation/path-geometry';
import { McpBridgeClient, type McpCommandHandler } from './mcp-bridge-client';

export interface McpCreateObjectRequest {
  kind: SceneObjectKind;
  name?: string;
  properties?: Record<string, unknown>;
}

export interface McpCreateAnimationRequest {
  objectId: string;
  kind: AnimationKind;
  start?: number;
  duration?: number;
  from?: number[];
  to?: number[];
  ease?: 'linear' | 'easeIn' | 'easeOut' | 'easeInOut';
  keyframes?: Array<{ time: number; value: number[] }>;
}

export interface McpProjectSettings {
  name?: string;
  width?: number;
  height?: number;
  fps?: number;
  duration?: number;
  backgroundColor?: string | null;
}

export interface McpVideoExportRequest {
  format: 'mov' | 'mp4';
  fileName: string;
  quality: 'standard' | 'high' | 'maximum';
  resolution: 'hd' | 'fullHd' | 'qhd' | 'uhd';
  fps?: number;
  backgroundColor?: string;
}

export interface McpPointAnimationRequest {
  objectId: string;
  pointId: string;
  property: 'position' | 'incomingTangent' | 'outgoingTangent';
  handleId?: string;
  start?: number;
  duration?: number;
  keyframes?: Array<{ time: number; value: [number, number] }>;
}

export interface McpEditorHost {
  readonly project: Project;
  readonly currentTime: number;
  readonly playing: boolean;
  readonly dirty: boolean;
  readonly projectSessionId: string;
  readonly projectRevision: number;
  readonly mcpAccessEnabled: boolean;
  readonly mcpAccessMode: 'read-only' | 'read-write';
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly historyIsBusy: boolean;
  createMcpObject(request: McpCreateObjectRequest): SceneObject;
  importMcpImage(name: string, data: string): Promise<SceneObject>;
  updateMcpObject(objectId: string, changes: Record<string, unknown>): SceneObject;
  deleteMcpObject(objectId: string): void;
  createMcpAnimation(request: McpCreateAnimationRequest): { id: string; kind: AnimationKind; target: string };
  updateMcpAnimation(actionId: string, changes: Record<string, unknown>): unknown;
  deleteMcpAnimation(actionId: string): void;
  updateMcpKeyframe(
    actionId: string,
    keyframeId: string,
    changes: { time?: number; value?: number[] },
  ): unknown;
  deleteMcpKeyframe(actionId: string, keyframeId: string): void;
  createMcpProject(settings: McpProjectSettings): unknown;
  updateMcpProject(changes: Record<string, unknown>): unknown;
  saveMcpProject(): Promise<unknown>;
  saveMcpProjectAs(): unknown;
  openMcpProject(): Promise<unknown>;
  loadMcpExample(): Promise<unknown>;
  startMcpVideoExport(options: McpVideoExportRequest): { taskId: string; state: string };
  getMcpVideoExport(taskId: string): unknown;
  cancelMcpVideoExport(taskId: string): Promise<unknown>;
  createMcpPointAnimation(request: McpPointAnimationRequest): unknown;
  seekMcpTime(time: number): void;
  togglePlayback(): void;
  performMcpSceneOperation(request: McpSceneOperationRequest): unknown;
  describeMcpGeometry(objectId: string, time?: number): unknown;
  performMcpGeometryOperation(request: McpGeometryOperationRequest): unknown;
  runMcpBatch(commands: unknown[]): unknown;
  createMcpAnimatedClip(groupId: string): unknown;
  getMcpAnimatedClip(clipId: string): unknown;
  updateMcpAnimatedClipDuration(clipId: string, duration: number): unknown;
  enterMcpAnimatedClip(clipId: string): unknown;
  exitMcpAnimatedClip(): unknown;
  importMcpAnimatedClip(): Promise<unknown>;
  exportMcpAnimatedClip(clipId: string): Promise<unknown>;
  exportMcpCompositionAsClip(): Promise<unknown>;
  exportMcpSelectionAsClip(objectIds?: string[]): Promise<unknown>;
  getMcpClipLibrary(query?: string, folderId?: string | null): Promise<unknown>;
  getMcpLibraryClipProperties(id: string): Promise<unknown>;
  openMcpLibraryClipForEdit(id: string): Promise<unknown>;
  openMcpLibraryClipAsComposition(id: string): Promise<unknown>;
  saveMcpEditedLibraryClip(): Promise<unknown>;
  saveMcpEditedLibraryClipAsNew(name: string, folderId: string | null): Promise<unknown>;
  addMcpCompositionToClipLibrary(): Promise<unknown>;
  addMcpSelectionToClipLibrary(objectIds?: string[]): Promise<unknown>;
  insertMcpLibraryClip(id: string): Promise<unknown>;
  renameMcpLibraryClip(id: string, name: string): Promise<unknown>;
  duplicateMcpLibraryClip(id: string): Promise<unknown>;
  moveMcpLibraryClip(id: string, folderId: string | null): Promise<unknown>;
  deleteMcpLibraryClip(id: string): Promise<unknown>;
  exportMcpLibraryClip(id: string): Promise<unknown>;
  createMcpLibraryFolder(name: string, parentId?: string | null): Promise<unknown>;
  renameMcpLibraryFolder(id: string, name: string): Promise<unknown>;
  moveMcpLibraryFolder(id: string, parentId: string | null): Promise<unknown>;
  deleteMcpLibraryFolder(id: string): Promise<unknown>;
  renderMcpFrame(
    time: number,
    maxWidth: number,
    maxHeight: number,
    preserveTransparency: boolean,
  ): Promise<{ data: string; width: number; height: number }>;
  renderMcpContactSheet(
    times: number[],
    maxWidth: number,
    maxHeight: number,
  ): Promise<{ data: string; width: number; height: number; times: number[] }>;
  undo(): void;
  redo(): void;
}

export type McpSceneOperationRequest =
  | { operation: 'select'; objectIds: string[] }
  | { operation: 'duplicate' | 'copy' | 'paste' | 'delete'; objectIds?: string[] }
  | {
      operation: 'align';
      objectIds: string[];
      alignment: 'left' | 'centerX' | 'right' | 'top' | 'centerY' | 'bottom';
      reference?: 'selection' | 'composition' | 'parent';
    }
  | { operation: 'distribute'; objectIds: string[]; axis: 'horizontal' | 'vertical' }
  | { operation: 'stack'; objectIds: string[]; direction: 'front' | 'up' | 'down' | 'back' }
  | {
      operation: 'group';
      groupOperation: 'create' | 'dissolve' | 'remove-from-group' | 'reparent';
      objectIds: string[];
      parentId?: string;
    };

export type McpGeometryOperationRequest =
  | { operation: 'set-point'; objectId: string; pointId: string; x?: number; y?: number }
  | {
      operation: 'set-tangent';
      objectId: string;
      pointId: string;
      handleId: string;
      property: 'incomingTangent' | 'outgoingTangent';
      x?: number;
      y?: number;
    }
  | {
      operation: 'insert-point';
      objectId: string;
      startPointId: string;
      endPointId: string;
      progress: number;
    }
  | { operation: 'delete-point'; objectId: string; pointId: string; removePointAnimations: boolean }
  | {
      operation: 'set-tangent-mode';
      objectId: string;
      pointId: string;
      mode: 'symmetric' | 'aligned' | 'independent';
      confirmAnimatedChange: boolean;
    };

@Injectable({ providedIn: 'root' })
export class McpControlService {
  private readonly bridge = inject(McpBridgeClient);
  private host: McpEditorHost | null = null;

  attach(host: McpEditorHost, token: string, mode: 'read-only' | 'read-write'): void {
    this.detach();
    this.host = host;
    if (host.mcpAccessEnabled) this.bridge.connect(token, mode, this.handleCommand);
  }

  async setMode(mode: 'read-only' | 'read-write'): Promise<void> {
    await this.bridge.setMode(mode);
  }

  detach(): void {
    this.bridge.disconnect();
    this.host = null;
  }

  private readonly handleCommand: McpCommandHandler = async (method, params) => {
    const host = this.host;
    if (!host || !host.mcpAccessEnabled)
      throw codedError('LAE_ACCESS_DISABLED', 'MCP access is disabled in LAE Preferences.');
    switch (method) {
      case 'project.get':
        return {
          projectId: host.projectSessionId,
          revision: host.projectRevision,
          name: host.project.name,
          width: host.project.width,
          height: host.project.height,
          fps: host.project.fps,
          duration: host.project.duration,
          backgroundColor: host.project.backgroundColor ?? null,
          dirty: host.dirty,
          objectCount: host.project.objects.length,
          animationCount: host.project.actions.length,
          time: host.currentTime,
          mode: host.mcpAccessMode,
        };
      case 'project.create':
        assertWrite(host, params);
        return host.createMcpProject(parseProjectSettings(requiredRecord(params, 'settings')));
      case 'project.update':
        assertWrite(host, params);
        return host.updateMcpProject(requiredRecord(params, 'changes'));
      case 'project.save':
        assertWrite(host, params);
        return host.saveMcpProject();
      case 'project.save-as':
        assertWrite(host, params);
        return host.saveMcpProjectAs();
      case 'project.open':
        assertWrite(host, params);
        return host.openMcpProject();
      case 'project.example':
        assertWrite(host, params);
        return host.loadMcpExample();
      case 'clips.create':
        assertWrite(host, params);
        return host.createMcpAnimatedClip(requiredString(params, 'groupId'));
      case 'clips.get':
        return host.getMcpAnimatedClip(requiredString(params, 'clipId'));
      case 'clips.update':
        assertWrite(host, params);
        return host.updateMcpAnimatedClipDuration(
          requiredString(params, 'clipId'),
          requiredNumber(params, 'duration'),
        );
      case 'clips.enter':
        assertWrite(host, params);
        return host.enterMcpAnimatedClip(requiredString(params, 'clipId'));
      case 'clips.exit':
        assertWrite(host, params);
        return host.exitMcpAnimatedClip();
      case 'clips.import':
        assertWrite(host, params);
        return host.importMcpAnimatedClip();
      case 'clips.export':
        assertWrite(host, params);
        return host.exportMcpAnimatedClip(requiredString(params, 'clipId'));
      case 'clips.export-composition':
        assertWrite(host, params);
        return host.exportMcpCompositionAsClip();
      case 'clips.export-selection': {
        assertWrite(host, params);
        const objectIds = params['objectIds'];
        if (
          objectIds !== undefined &&
          (!Array.isArray(objectIds) || objectIds.some((id) => typeof id !== 'string'))
        )
          throw codedError('LAE_INVALID_ARGUMENT', 'objectIds must be an array of strings.');
        return host.exportMcpSelectionAsClip(objectIds as string[] | undefined);
      }
      case 'clip-library.list':
        return host.getMcpClipLibrary(
          optionalString(params, 'query'),
          optionalNullableString(params, 'folderId'),
        );
      case 'clip-library.properties':
        return host.getMcpLibraryClipProperties(requiredString(params, 'clipId'));
      case 'clip-library.open-edit':
        assertWrite(host, params);
        return host.openMcpLibraryClipForEdit(requiredString(params, 'clipId'));
      case 'clip-library.open-composition':
        assertWrite(host, params);
        return host.openMcpLibraryClipAsComposition(requiredString(params, 'clipId'));
      case 'clip-library.update-edited':
        assertWrite(host, params);
        return host.saveMcpEditedLibraryClip();
      case 'clip-library.save-edited-as-new':
        assertWrite(host, params);
        return host.saveMcpEditedLibraryClipAsNew(
          requiredString(params, 'name'),
          optionalNullableString(params, 'folderId') ?? null,
        );
      case 'clip-library.add-composition':
        assertWrite(host, params);
        return host.addMcpCompositionToClipLibrary();
      case 'clip-library.add-selection': {
        assertWrite(host, params);
        const objectIds = params['objectIds'];
        if (
          objectIds !== undefined &&
          (!Array.isArray(objectIds) || objectIds.some((id) => typeof id !== 'string'))
        )
          throw codedError('LAE_INVALID_ARGUMENT', 'objectIds must be an array of strings.');
        return host.addMcpSelectionToClipLibrary(objectIds as string[] | undefined);
      }
      case 'clip-library.insert':
        assertWrite(host, params);
        return host.insertMcpLibraryClip(requiredString(params, 'clipId'));
      case 'clip-library.rename':
        assertWrite(host, params);
        return host.renameMcpLibraryClip(requiredString(params, 'clipId'), requiredString(params, 'name'));
      case 'clip-library.duplicate':
        assertWrite(host, params);
        return host.duplicateMcpLibraryClip(requiredString(params, 'clipId'));
      case 'clip-library.move':
        assertWrite(host, params);
        return host.moveMcpLibraryClip(requiredString(params, 'clipId'), optionalNullableString(params, 'folderId') ?? null);
      case 'clip-library.delete':
        assertWrite(host, params);
        return host.deleteMcpLibraryClip(requiredString(params, 'clipId'));
      case 'clip-library.export':
        assertWrite(host, params);
        return host.exportMcpLibraryClip(requiredString(params, 'clipId'));
      case 'clip-library.folder-create':
        assertWrite(host, params);
        return host.createMcpLibraryFolder(
          requiredString(params, 'name'),
          optionalString(params, 'parentId'),
        );
      case 'clip-library.folder-rename':
        assertWrite(host, params);
        return host.renameMcpLibraryFolder(
          requiredString(params, 'folderId'),
          requiredString(params, 'name'),
        );
      case 'clip-library.folder-move':
        assertWrite(host, params);
        return host.moveMcpLibraryFolder(
          requiredString(params, 'folderId'),
          optionalString(params, 'parentId') ?? null,
        );
      case 'clip-library.folder-delete':
        assertWrite(host, params);
        return host.deleteMcpLibraryFolder(requiredString(params, 'folderId'));
      case 'export.start':
        assertWrite(host, params);
        return host.startMcpVideoExport(parseVideoExportRequest(params));
      case 'export.status':
        return host.getMcpVideoExport(requiredString(params, 'taskId'));
      case 'export.cancel':
        assertWrite(host, params);
        return host.cancelMcpVideoExport(requiredString(params, 'taskId'));
      case 'scene.get': {
        const time = optionalNumber(params, 'time') ?? host.currentTime;
        validateTime(host.project, time);
        return {
          projectId: host.projectSessionId,
          revision: host.projectRevision,
          time,
          objects: evaluateScene(host.project, time)
            .filter((object) => !object.id.includes('::'))
            .map((object) => ({
              id: object.id,
              name: object.name,
              kind: object.kind,
              visible: object.visible,
              x: object.x,
              y: object.y,
              width: object.width,
              height: object.height,
              rotation: object.rotation,
              scaleX: object.scaleX,
              scaleY: object.scaleY,
              opacity: object.opacity,
              zIndex: object.zIndex ?? 0,
            })),
        };
      }
      case 'objects.list': {
        const offset = optionalNumber(params, 'offset') ?? 0;
        const limit = optionalNumber(params, 'limit') ?? 100;
        const objects = host.project.objects.filter((object) => {
          if (typeof params['kind'] === 'string' && object.kind !== params['kind']) return false;
          if (Object.hasOwn(params, 'parentId') && object.parentId !== params['parentId']) return false;
          return true;
        });
        return {
          total: objects.length,
          offset,
          limit,
          objects: objects.slice(offset, offset + limit).map(summarizeObject),
        };
      }
      case 'objects.get': {
        const id = requiredString(params, 'objectId');
        const object = requireObject(host.project, id);
        const requestedTime = optionalNumber(params, 'time') ?? host.currentTime;
        validateTime(host.project, requestedTime);
        const evaluatedScene = evaluateScene(host.project, requestedTime);
        const evaluated = evaluatedScene.find((item) => item.id === id);
        const evaluatedById = new Map(evaluatedScene.map((item) => [item.id, item]));
        const summarizePath = (targetId: string | undefined) => {
          const target = targetId ? host.project.objects.find((item) => item.id === targetId) : undefined;
          if (!target || !isPathSupport(target)) return null;
          const path = evaluatedById.get(target.id) ?? target;
          return {
            targetId: target.id,
            name: target.name,
            kind: target.kind,
            closed: isClosedPathSupport(target),
            length: pathLengthForObject(path),
          };
        };
        return {
          projectId: host.projectSessionId,
          revision: host.projectRevision,
          time: requestedTime,
          base: structuredClone(object),
          evaluated: evaluated ? structuredClone(evaluated) : null,
          pathAssociations: {
            followPath: summarizePath(object.pathTargetId),
            textOnPath: summarizePath(object.textPathTargetId),
          },
          animations: host.project.actions.filter((action) => action.target === id),
        };
      }
      case 'geometry.describe':
        return host.describeMcpGeometry(requiredString(params, 'objectId'), optionalNumber(params, 'time'));
      case 'geometry.operation':
        assertWrite(host, params);
        return host.performMcpGeometryOperation(parseGeometryOperation(params));
      case 'objects.create':
        assertWrite(host, params);
        return summarizeObject(host.createMcpObject(parseCreateObject(params)));
      case 'resources.importImage': {
        assertWrite(host, params);
        return summarizeObject(
          await host.importMcpImage(requiredString(params, 'name'), requiredString(params, 'data')),
        );
      }
      case 'objects.update':
        assertWrite(host, params);
        return summarizeObject(
          host.updateMcpObject(requiredString(params, 'objectId'), requiredRecord(params, 'changes')),
        );
      case 'objects.delete':
        assertWrite(host, params);
        host.deleteMcpObject(requiredString(params, 'objectId'));
        return { deleted: requiredString(params, 'objectId'), revision: host.projectRevision };
      case 'animations.list': {
        const objectId = optionalString(params, 'objectId');
        if (objectId) requireObject(host.project, objectId);
        return host.project.actions.filter((action) => {
          if (objectId && action.target !== objectId) return false;
          return typeof params['kind'] !== 'string' || action.kind === params['kind'];
        });
      }
      case 'animations.create':
        assertWrite(host, params);
        return host.createMcpAnimation(parseCreateAnimation(params));
      case 'animations.createPoint':
        assertWrite(host, params);
        return host.createMcpPointAnimation(parsePointAnimation(params));
      case 'animations.update':
        assertWrite(host, params);
        return host.updateMcpAnimation(requiredString(params, 'actionId'), requiredRecord(params, 'changes'));
      case 'animations.delete': {
        assertWrite(host, params);
        const actionId = requiredString(params, 'actionId');
        host.deleteMcpAnimation(actionId);
        return { deleted: actionId };
      }
      case 'keyframes.update': {
        assertWrite(host, params);
        const changes: { time?: number; value?: number[] } = {};
        const time = optionalNumber(params, 'time');
        if (time !== undefined) changes.time = time;
        if (Array.isArray(params['value'])) changes.value = numericArray(params['value'], 'value');
        return host.updateMcpKeyframe(
          requiredString(params, 'actionId'),
          requiredString(params, 'keyframeId'),
          changes,
        );
      }
      case 'keyframes.delete': {
        assertWrite(host, params);
        const actionId = requiredString(params, 'actionId');
        const keyframeId = requiredString(params, 'keyframeId');
        host.deleteMcpKeyframe(actionId, keyframeId);
        return { deleted: keyframeId, actionId };
      }
      case 'timeline.seek': {
        const time = requiredNumber(params, 'time');
        validateTime(host.project, time);
        host.seekMcpTime(time);
        return { time: host.currentTime };
      }
      case 'timeline.playback': {
        const state = requiredString(params, 'state');
        if (state !== 'play' && state !== 'pause' && state !== 'stop')
          throw codedError('LAE_INVALID_ARGUMENT', 'state must be play, pause, or stop.');
        if (state === 'stop') host.seekMcpTime(0);
        if ((state === 'play') !== host.playing) host.togglePlayback();
        return { playing: host.playing, time: host.currentTime };
      }
      case 'resources.list':
        return host.project.objects
          .filter((object) => object.kind === 'image')
          .map((object) => ({
            id: object.id,
            name: object.name,
            width: object.width,
            height: object.height,
            mimeType: object.src?.match(/^data:(image\/[a-z+.-]+);/)?.[1] ?? null,
          }));
      case 'scene.operation':
        assertWrite(host, params);
        return host.performMcpSceneOperation(parseSceneOperation(params));
      case 'history.status':
        return { canUndo: host.canUndo, canRedo: host.canRedo, busy: host.historyIsBusy };
      case 'history.undo':
        assertWrite(host, params);
        if (!host.canUndo) throw codedError('LAE_NOTHING_TO_UNDO', 'There is no LAE operation to undo.');
        host.undo();
        return { canUndo: host.canUndo, canRedo: host.canRedo };
      case 'history.redo':
        assertWrite(host, params);
        if (!host.canRedo) throw codedError('LAE_NOTHING_TO_REDO', 'There is no LAE operation to redo.');
        host.redo();
        return { canUndo: host.canUndo, canRedo: host.canRedo };
      case 'render.frame': {
        const time = requiredNumber(params, 'time');
        validateTime(host.project, time);
        return host.renderMcpFrame(
          time,
          optionalNumber(params, 'maxWidth') ?? 1280,
          optionalNumber(params, 'maxHeight') ?? 720,
          params['preserveTransparency'] !== false,
        );
      }
      case 'render.contactSheet': {
        if (!Array.isArray(params['times']) || params['times'].length < 1 || params['times'].length > 16) {
          throw codedError('LAE_INVALID_ARGUMENT', 'times must contain between 1 and 16 composition times.');
        }
        const times = numericArray(params['times'], 'times');
        times.forEach((time) => validateTime(host.project, time));
        return host.renderMcpContactSheet(
          times,
          optionalNumber(params, 'maxWidth') ?? 1280,
          optionalNumber(params, 'maxHeight') ?? 720,
        );
      }
      case 'batch.execute':
        assertWrite(host, params);
        if (!Array.isArray(params['commands']))
          throw codedError('LAE_INVALID_ARGUMENT', 'commands must be an array.');
        return host.runMcpBatch(params['commands']);
      default:
        throw codedError('LAE_UNSUPPORTED_OPERATION', `Unsupported LAE MCP operation: ${method}.`);
    }
  };
}

function parseCreateObject(params: Record<string, unknown>): McpCreateObjectRequest {
  const kind = requiredString(params, 'kind');
  const kinds: readonly string[] = [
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
  ];
  if (!kinds.includes(kind)) throw codedError('LAE_INVALID_OBJECT_KIND', `Unsupported object kind: ${kind}.`);
  return {
    kind: kind as SceneObjectKind,
    ...(typeof params['name'] === 'string' ? { name: params['name'] } : {}),
    ...(params['properties'] ? { properties: requiredRecord(params, 'properties') } : {}),
  };
}

function parseSceneOperation(params: Record<string, unknown>): McpSceneOperationRequest {
  const operation = requiredString(params, 'operation');
  const objectIds = Array.isArray(params['objectIds'])
    ? params['objectIds'].map((id) => {
        if (typeof id !== 'string' || id.length === 0)
          throw codedError('LAE_INVALID_ARGUMENT', 'objectIds must contain stable object IDs.');
        return id;
      })
    : [];
  if (
    operation === 'select' ||
    operation === 'duplicate' ||
    operation === 'copy' ||
    operation === 'paste' ||
    operation === 'delete'
  ) {
    if (operation === 'select') return { operation, objectIds };
    return { operation, ...(operation !== 'paste' ? { objectIds } : {}) };
  }
  if (operation === 'align') {
    const alignment = requiredString(params, 'alignment');
    const reference = optionalString(params, 'reference');
    if (
      !['left', 'centerX', 'right', 'top', 'centerY', 'bottom'].includes(alignment) ||
      (reference && !['selection', 'composition', 'parent'].includes(reference))
    )
      throw codedError('LAE_INVALID_ARGUMENT', 'Invalid alignment or alignment reference.');
    return {
      operation,
      objectIds,
      alignment: alignment as 'left' | 'centerX' | 'right' | 'top' | 'centerY' | 'bottom',
      ...(reference ? { reference: reference as 'selection' | 'composition' | 'parent' } : {}),
    };
  }
  if (operation === 'distribute') {
    const axis = requiredString(params, 'axis');
    if (axis !== 'horizontal' && axis !== 'vertical')
      throw codedError('LAE_INVALID_ARGUMENT', 'axis must be horizontal or vertical.');
    return { operation, objectIds, axis };
  }
  if (operation === 'stack') {
    const direction = requiredString(params, 'direction');
    if (!['front', 'up', 'down', 'back'].includes(direction))
      throw codedError('LAE_INVALID_ARGUMENT', 'Invalid stacking direction.');
    return { operation, objectIds, direction: direction as 'front' | 'up' | 'down' | 'back' };
  }
  if (operation === 'group') {
    const groupOperation = requiredString(params, 'groupOperation');
    if (!['create', 'dissolve', 'remove-from-group', 'reparent'].includes(groupOperation))
      throw codedError('LAE_INVALID_ARGUMENT', 'Invalid group operation.');
    const parentId = optionalString(params, 'parentId');
    return {
      operation,
      objectIds,
      groupOperation: groupOperation as 'create' | 'dissolve' | 'remove-from-group' | 'reparent',
      ...(parentId ? { parentId } : {}),
    };
  }
  throw codedError('LAE_INVALID_ARGUMENT', `Unsupported scene operation ${operation}.`);
}

function parseGeometryOperation(params: Record<string, unknown>): McpGeometryOperationRequest {
  const operation = requiredString(params, 'operation');
  const objectId = requiredString(params, 'objectId');
  const pointId = optionalString(params, 'pointId');
  if (operation === 'set-point') {
    if (!pointId) throw codedError('LAE_INVALID_ARGUMENT', 'set-point requires pointId.');
    const x = optionalNumber(params, 'x');
    const y = optionalNumber(params, 'y');
    if (x === undefined && y === undefined)
      throw codedError('LAE_INVALID_ARGUMENT', 'set-point requires x or y.');
    return {
      operation,
      objectId,
      pointId,
      ...(x === undefined ? {} : { x }),
      ...(y === undefined ? {} : { y }),
    };
  }
  if (operation === 'set-tangent') {
    if (!pointId) throw codedError('LAE_INVALID_ARGUMENT', 'set-tangent requires pointId.');
    const property = requiredString(params, 'property');
    if (property !== 'incomingTangent' && property !== 'outgoingTangent')
      throw codedError('LAE_INVALID_ARGUMENT', 'Invalid tangent property.');
    const x = optionalNumber(params, 'x');
    const y = optionalNumber(params, 'y');
    if (x === undefined && y === undefined)
      throw codedError('LAE_INVALID_ARGUMENT', 'set-tangent requires x or y.');
    return {
      operation,
      objectId,
      pointId,
      handleId: requiredString(params, 'handleId'),
      property,
      ...(x === undefined ? {} : { x }),
      ...(y === undefined ? {} : { y }),
    };
  }
  if (operation === 'insert-point') {
    const progress = requiredNumber(params, 'progress');
    if (progress < 0 || progress > 1)
      throw codedError('LAE_INVALID_ARGUMENT', 'progress must be between 0 and 1.');
    return {
      operation,
      objectId,
      startPointId: requiredString(params, 'startPointId'),
      endPointId: requiredString(params, 'endPointId'),
      progress,
    };
  }
  if (operation === 'delete-point') {
    if (!pointId) throw codedError('LAE_INVALID_ARGUMENT', 'delete-point requires pointId.');
    return { operation, objectId, pointId, removePointAnimations: params['removePointAnimations'] === true };
  }
  if (operation === 'set-tangent-mode') {
    if (!pointId) throw codedError('LAE_INVALID_ARGUMENT', 'set-tangent-mode requires pointId.');
    const mode = requiredString(params, 'mode');
    if (!['symmetric', 'aligned', 'independent'].includes(mode))
      throw codedError('LAE_INVALID_ARGUMENT', 'Invalid tangent mode.');
    return {
      operation,
      objectId,
      pointId,
      mode: mode as 'symmetric' | 'aligned' | 'independent',
      confirmAnimatedChange: params['confirmAnimatedChange'] === true,
    };
  }
  throw codedError('LAE_INVALID_ARGUMENT', `Unsupported geometry operation ${operation}.`);
}

function parseCreateAnimation(params: Record<string, unknown>): McpCreateAnimationRequest {
  const kind = requiredString(params, 'kind');
  const kinds: readonly string[] = [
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
  ];
  if (!kinds.includes(kind))
    throw codedError('LAE_INVALID_ANIMATION_KIND', `Unsupported animation kind: ${kind}.`);
  const keyframes = params['keyframes'];
  if (
    keyframes !== undefined &&
    (!Array.isArray(keyframes) ||
      keyframes.some(
        (frame) =>
          !isRecord(frame) ||
          typeof frame['time'] !== 'number' ||
          !Array.isArray(frame['value']) ||
          frame['value'].some((value) => typeof value !== 'number' || !Number.isFinite(value)),
      ))
  ) {
    throw codedError(
      'LAE_INVALID_KEYFRAMES',
      'keyframes must contain numeric times and numeric value arrays.',
    );
  }
  return {
    objectId: requiredString(params, 'objectId'),
    kind: kind as AnimationKind,
    ...(optionalNumber(params, 'start') !== undefined ? { start: optionalNumber(params, 'start') } : {}),
    ...(optionalNumber(params, 'duration') !== undefined
      ? { duration: optionalNumber(params, 'duration') }
      : {}),
    ...(Array.isArray(params['from']) ? { from: numericArray(params['from'], 'from') } : {}),
    ...(Array.isArray(params['to']) ? { to: numericArray(params['to'], 'to') } : {}),
    ...(isEase(params['ease']) ? { ease: params['ease'] } : {}),
    ...(Array.isArray(keyframes) ? { keyframes: keyframes as Array<{ time: number; value: number[] }> } : {}),
  };
}

function parseProjectSettings(params: Record<string, unknown>): McpProjectSettings {
  const settings: McpProjectSettings = {};
  if (params['name'] !== undefined) settings.name = requiredString(params, 'name');
  for (const key of ['width', 'height', 'fps', 'duration'] as const) {
    const value = optionalNumber(params, key);
    if (value !== undefined) settings[key] = value;
    else if (params[key] !== undefined)
      throw codedError('LAE_INVALID_ARGUMENT', `${key} must be a finite number.`, { field: key });
  }
  if (params['backgroundColor'] !== undefined) {
    const value = params['backgroundColor'];
    if (value !== null && typeof value !== 'string')
      throw codedError('LAE_INVALID_ARGUMENT', 'backgroundColor must be a hex color or null.');
    settings.backgroundColor = value as string | null;
  }
  return settings;
}

function parseVideoExportRequest(params: Record<string, unknown>): McpVideoExportRequest {
  const format = requiredString(params, 'format');
  const quality = optionalString(params, 'quality') ?? 'high';
  const resolution = optionalString(params, 'resolution') ?? 'fullHd';
  const fps = optionalNumber(params, 'fps');
  const backgroundColor = optionalString(params, 'backgroundColor');
  if (format !== 'mov' && format !== 'mp4')
    throw codedError('LAE_FORMAT_UNSUPPORTED', `Unsupported video format: ${format}.`);
  if (!['standard', 'high', 'maximum'].includes(quality))
    throw codedError('LAE_INVALID_ARGUMENT', 'Unsupported export quality.');
  if (!['hd', 'fullHd', 'qhd', 'uhd'].includes(resolution))
    throw codedError('LAE_INVALID_ARGUMENT', 'Unsupported export resolution.');
  if (fps !== undefined && (!Number.isInteger(fps) || fps < 1 || fps > 240))
    throw codedError('LAE_INVALID_ARGUMENT', 'Export FPS must be an integer from 1 to 240.');
  if (backgroundColor && !/^#[0-9a-f]{6}$/i.test(backgroundColor))
    throw codedError('LAE_INVALID_ARGUMENT', 'Export backgroundColor must be a six-digit hex color.');
  return {
    format,
    fileName: optionalString(params, 'fileName') ?? 'composition',
    quality: quality as McpVideoExportRequest['quality'],
    resolution: resolution as McpVideoExportRequest['resolution'],
    ...(fps !== undefined ? { fps } : {}),
    ...(backgroundColor ? { backgroundColor } : {}),
  };
}

function parsePointAnimation(params: Record<string, unknown>): McpPointAnimationRequest {
  const property = requiredString(params, 'property');
  if (!['position', 'incomingTangent', 'outgoingTangent'].includes(property))
    throw codedError('LAE_INVALID_ARGUMENT', 'Point animation property is unsupported.');
  const handleId = optionalString(params, 'handleId');
  if (property !== 'position' && !handleId)
    throw codedError('LAE_INVALID_ARGUMENT', 'handleId is required for tangent animation.');
  const frames = params['keyframes'];
  if (frames !== undefined && (!Array.isArray(frames) || frames.length < 2 || frames.length > 100))
    throw codedError('LAE_INVALID_KEYFRAMES', 'Point keyframes must contain from 2 to 100 entries.');
  return {
    objectId: requiredString(params, 'objectId'),
    pointId: requiredString(params, 'pointId'),
    property: property as McpPointAnimationRequest['property'],
    ...(handleId ? { handleId } : {}),
    ...(optionalNumber(params, 'start') !== undefined ? { start: optionalNumber(params, 'start') } : {}),
    ...(optionalNumber(params, 'duration') !== undefined
      ? { duration: optionalNumber(params, 'duration') }
      : {}),
    ...(Array.isArray(frames)
      ? {
          keyframes: frames.map((frame) => {
            if (
              !isRecord(frame) ||
              typeof frame['time'] !== 'number' ||
              !Array.isArray(frame['value']) ||
              frame['value'].length !== 2 ||
              frame['value'].some((value) => typeof value !== 'number' || !Number.isFinite(value))
            )
              throw codedError('LAE_INVALID_KEYFRAMES', 'Point keyframes require a time and [x, y] values.');
            return {
              time: frame['time'],
              value: [frame['value'][0] as number, frame['value'][1] as number] as [number, number],
            };
          }),
        }
      : {}),
  };
}

function summarizeObject(object: SceneObject): Record<string, unknown> {
  return {
    id: object.id,
    kind: object.kind,
    name: object.name,
    parentId: object.parentId ?? null,
    x: object.x,
    y: object.y,
    width: object.width,
    height: object.height,
    rotation: object.rotation,
    visible: object.visible,
    locked: object.locked,
  };
}

function requireObject(project: Project, id: string): SceneObject {
  const object = project.objects.find((item) => item.id === id);
  if (!object) throw codedError('LAE_OBJECT_NOT_FOUND', `Object ${id} does not exist.`, { objectId: id });
  return object;
}

function assertWrite(host: McpEditorHost, params: Record<string, unknown>): void {
  if (!host.mcpAccessEnabled)
    throw codedError('LAE_ACCESS_DISABLED', 'MCP access is disabled in LAE Preferences.');
  if (host.mcpAccessMode !== 'read-write')
    throw codedError('LAE_READ_ONLY', 'This LAE instance is in read-only MCP mode.');
  if (host.historyIsBusy)
    throw codedError('LAE_EDITOR_BUSY', 'Finish the current editor gesture before sending an MCP write.');
  const expectedRevision = optionalNumber(params, 'expectedRevision');
  if (expectedRevision !== undefined && expectedRevision !== host.projectRevision) {
    throw codedError(
      'LAE_REVISION_CONFLICT',
      'The project changed after it was read. Fetch the latest project or object state and retry.',
      {
        expectedRevision,
        currentRevision: host.projectRevision,
        projectId: host.projectSessionId,
      },
    );
  }
}

function validateTime(project: Project, time: number): void {
  if (!Number.isFinite(time) || time < 0 || time > project.duration)
    throw codedError('LAE_INVALID_TIME', 'Time must be between zero and the composition duration.', {
      duration: project.duration,
      time,
    });
}

function requiredString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== 'string' || !value.trim())
    throw codedError('LAE_INVALID_ARGUMENT', `${key} must be a non-empty string.`, { field: key });
  return value;
}

function optionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' ? value : undefined;
}

function optionalNullableString(record: Record<string, unknown>, key: string): string | null | undefined {
  if (!(key in record)) return undefined;
  const value = record[key];
  return typeof value === 'string' ? value : value === null ? null : undefined;
}

function requiredNumber(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw codedError('LAE_INVALID_ARGUMENT', `${key} must be a finite number.`, { field: key });
  return value;
}

function optionalNumber(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function requiredRecord(record: Record<string, unknown>, key: string): Record<string, unknown> {
  if (!isRecord(record[key]))
    throw codedError('LAE_INVALID_ARGUMENT', `${key} must be an object.`, { field: key });
  return record[key];
}

function numericArray(value: unknown[], key: string): number[] {
  if (value.some((item) => typeof item !== 'number' || !Number.isFinite(item)))
    throw codedError('LAE_INVALID_ARGUMENT', `${key} must contain finite numbers.`, { field: key });
  return value as number[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isEase(value: unknown): value is McpCreateAnimationRequest['ease'] {
  return value === 'linear' || value === 'easeIn' || value === 'easeOut' || value === 'easeInOut';
}

function codedError(
  code: string,
  message: string,
  details?: Record<string, unknown>,
): Error & { code: string; details?: Record<string, unknown> } {
  return Object.assign(new Error(message), { code, ...(details ? { details } : {}) });
}
