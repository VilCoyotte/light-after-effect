import type { AfterViewInit, OnDestroy } from '@angular/core';
import {
  ChangeDetectorRef,
  Component,
  ElementRef,
  HostListener,
  inject,
  isDevMode,
  NgZone,
  ViewChild,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { TranslatePipe } from '../../core/services/translate.pipe';
import { I18nService, type LanguagePreference } from '../../core/services/i18n.service';
import type {
  AnimationAction,
  AnimationKeyframe,
  AnimationKind,
  AnimatedClipContent,
  EasingKind,
  GeometryPoint,
  KeyframedAnimationAction,
  PointAnimationAction,
  PositionAnimationAction,
  Project,
  SceneObject,
  SceneObjectKind,
  TextAnimationSettings,
  TangentMode,
  TweenAnimationAction,
} from '../../core/models/project.model';
import { DEFAULT_TEXT_ANIMATION_SETTINGS } from '../../core/models/project.model';
import { createDemoProject, createShowcaseProject } from '../../core/models/demo-project';
import {
  createAnimatedClipContentFromProject,
  createAnimatedClipFromGroup,
  parseAnimatedClipFile,
  remapAnimatedClipIds,
  serializeAnimatedClipFile,
  createProjectFromAnimatedClip,
  updateAnimatedClipDuration,
} from '../../core/models/animated-clip';
import { TutorialOverlayComponent } from '../tutorial/tutorial-overlay.component';
import { TutorialService } from '../tutorial/tutorial.service';
import {
  ProjectFileService,
  type ProjectFileDestination,
  type ProjectFileSaveResult,
} from '../../core/services/project-file.service';
import {
  McpControlService,
  type McpCreateAnimationRequest,
  type McpCreateObjectRequest,
  type McpProjectSettings,
  type McpVideoExportRequest,
  type McpPointAnimationRequest,
  type McpSceneOperationRequest,
  type McpGeometryOperationRequest,
} from '../../core/services/mcp-control.service';
import { McpBridgeClient } from '../../core/services/mcp-bridge-client';
import {
  VideoExportService,
  type VideoExportResult,
  type VideoExportSettings,
  type VideoFormat,
  type VideoQuality,
  type VideoResolutionPreset,
} from '../../core/services/video-export.service';
import { evaluateScene } from '../../engine/animation/animation-evaluator';
import {
  isClosedPathSupport,
  isPathSupport,
  pathLengthForObject,
  pathAssociationWouldCycle,
} from '../../engine/animation/path-geometry';
import {
  createAnimationKeyframe,
  createAnimationKeyframePair,
} from '../../engine/animation/animation-keyframes';
import {
  findAnimationConflict,
  findAnimationConflicts,
  type AnimationInterval,
} from '../../engine/animation/animation-conflicts';
import type {
  PrecisionGuide,
  SelectionHandle,
  VideoFrameSession,
} from '../../engine/rendering/pixi-scene-renderer';
import { PixiSceneRenderer } from '../../engine/rendering/pixi-scene-renderer';
import { ShapeDrawingController } from '../../engine/rendering/shape-drawing';
import type { DrawingTool, DrawnShapeGeometry } from '../../engine/rendering/shape-drawing';
import {
  pivotCompensationDelta,
  pivotPercent,
  pivotWorld,
  worldPointToLocal,
} from '../../engine/rendering/pivot-transform';
import { LayersPanelComponent } from '../layers/layers-panel.component';
import { InspectorPanelComponent } from '../inspector/inspector-panel.component';
import { TimelinePanelComponent } from '../timeline/timeline-panel.component';
import { ClipLibraryPanelComponent } from '../clips/clip-library-panel.component';
import { ClipLibraryService } from '../../core/services/clip-library.service';
import type { ClipLibraryEntry } from '../../core/models/clip-library';
import { ClipLibraryRenderService } from '../../core/services/clip-library-render.service';
import {
  PerformanceDiagnostics,
  type PerformanceSnapshot,
} from '../../core/services/performance-diagnostics';

type CanvasInteraction =
  | {
      type: 'pan';
      pointerX: number;
      pointerY: number;
      viewX: number;
      viewY: number;
    }
  | { type: 'pivot'; id: string }
  | {
      type: 'selectionRect';
      startX: number;
      startY: number;
      currentX: number;
      currentY: number;
      initialIds: string[];
      additive: boolean;
    }
  | {
      type: 'group';
      mode: 'move' | 'rotate' | 'scale';
      startX: number;
      startY: number;
      centerX: number;
      centerY: number;
      startAngle: number;
      previousAngle: number;
      accumulatedAngle: number;
      startDistance: number;
      startGroupRotation: number;
      startGroupScale: number;
      objects: GroupTransformSnapshot[];
      lockedAxis?: 'x' | 'y';
    }
  | { type: 'point'; id: string; pointId: string; actionId?: string; keyframeId?: string }
  | {
      type: 'tangent';
      id: string;
      pointId: string;
      handleId: string;
      property: 'incomingTangent' | 'outgoingTangent';
      actionId?: string;
      keyframeId?: string;
    }
  | {
      type: 'move';
      id: string;
      offsetX: number;
      offsetY: number;
      startPointerX: number;
      startPointerY: number;
      startObjectX: number;
      startObjectY: number;
      lockedAxis?: 'x' | 'y';
      keyframeTime?: number;
      keyframeId?: string;
    }
  | {
      type: 'rotate';
      id: string;
      centerX: number;
      centerY: number;
      previousAngle: number;
      accumulatedAngle: number;
      rotation: number;
      actionId?: string;
      keyframeId?: string;
    }
  | {
      type: 'resize';
      id: string;
      handle: Exclude<SelectionHandle, 'rotate'>;
      base: Pick<SceneObject, 'x' | 'y' | 'width' | 'height' | 'rotation' | 'scaleX' | 'scaleY'>;
      anchorX: number;
      anchorY: number;
      positionTime?: number;
      positionKeyframeId?: string;
      scaleActionId?: string;
      scaleKeyframeId?: string;
    };

type GroupTransformSnapshot = {
  id: string;
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  pivotX: number;
  pivotY: number;
};

type ManualGuideDrag = {
  id: string;
  orientation: PrecisionGuide['orientation'];
  fromEdge: boolean;
  movedInward: boolean;
  initialPosition: number | null;
};

type McpExportState = 'starting' | 'rendering' | 'finalizing' | 'succeeded' | 'failed' | 'cancelled';

type McpExportTask = {
  id: string;
  state: McpExportState;
  progress: number;
  generatedFrames: number;
  totalFrames: number;
  width?: number;
  height?: number;
  outputPath?: string;
  result?: VideoExportResult;
  error?: string;
  cancelRequested: boolean;
};

type LibraryClipEditContext = {
  clipId: string;
  name: string;
  folderId: string | null;
  expectedUpdatedAt: number;
};

type PendingProjectTransition = {
  kind: 'new' | 'open' | 'showcase' | 'edit-library-clip' | 'open-clip-as-project' | 'close';
  run: () => Promise<boolean>;
};

@Component({
  selector: 'lae-root',
  standalone: true,
  templateUrl: './editor.component.html',
  styleUrl: './editor.component.scss',
  imports: [
    CommonModule,
    TranslatePipe,
    LayersPanelComponent,
    InspectorPanelComponent,
    TimelinePanelComponent,
    ClipLibraryPanelComponent,
    TutorialOverlayComponent,
  ],
})
export class EditorComponent implements AfterViewInit, OnDestroy {
  @ViewChild('canvas', { static: true }) canvasRef!: ElementRef<HTMLCanvasElement>;
  @ViewChild('stageHolder', { static: true }) stageHolderRef!: ElementRef<HTMLDivElement>;
  @ViewChild('shapeMenuButton', { static: true }) shapeMenuButtonRef!: ElementRef<HTMLButtonElement>;
  @ViewChild('imageInput', { static: true }) imageInputRef!: ElementRef<HTMLInputElement>;
  @ViewChild('timelineResizer', { static: true }) timelineResizerRef!: ElementRef<HTMLDivElement>;
  @ViewChild(TimelinePanelComponent) timelinePanel?: TimelinePanelComponent;
  @ViewChild(ClipLibraryPanelComponent) clipLibraryPanel?: ClipLibraryPanelComponent;
  project: Project = createDemoProject();
  private readonly mcpControl = inject(McpControlService);
  readonly mcpBridge = inject(McpBridgeClient);
  mcpAccessEnabled = false;
  mcpAccessMode: 'read-only' | 'read-write' = 'read-only';
  mcpAccessToken = '';
  mcpTokenVisible = false;
  mcpCopyFeedback = '';
  private mcpCopyFeedbackTimer?: ReturnType<typeof setTimeout>;
  projectSessionId = crypto.randomUUID();
  projectFileDestination: ProjectFileDestination | null = null;
  projectFileNameHint = '';
  projectFileFeedback = '';
  private projectFileFeedbackTimer?: ReturnType<typeof setTimeout>;
  projectRevision = 0;
  openMenu: string | null = null;
  loadShowcaseAtStartup = false;
  performancePanelOpen = false;
  performanceSnapshot: PerformanceSnapshot | null = null;
  private readonly performanceDiagnostics = new PerformanceDiagnostics();
  private readonly mcpExportTasks = new Map<string, McpExportTask>();
  private mcpPreviewSession?: {
    project: Project;
    width: number;
    height: number;
    promise: Promise<VideoFrameSession>;
  };
  private performanceRefreshTimer?: ReturnType<typeof setInterval>;
  selectedObjectIds: string[] = ['title'];
  expandedGroupIds: string[] = [];
  editingGroupId: string | null = null;
  editingClipId: string | null = null;
  private clipEditingContext: { clipId: string; mainProjectSnapshot: string; mainTime: number } | null = null;
  libraryClipEditingContext: LibraryClipEditContext | null = null;
  unsavedTransitionDialogOpen = false;
  unsavedTransitionError = '';
  clipUpdateConfirmationOpen = false;
  clipUpdateError = '';
  clipUpdateProblem: 'missing' | 'conflict' | null = null;
  clipVariantDialogOpen = false;
  clipVariantName = '';
  clipVariantFolderId: string | null = null;
  clipVariantError = '';
  private pendingProjectTransition: PendingProjectTransition | null = null;
  private clipUpdateResumesTransition = false;
  groupRotationValue = 0;
  groupScaleValue = 100;
  get selectedId(): string | null {
    return this.selectedObjectIds.at(-1) ?? null;
  }
  get currentTime(): number {
    return this.time;
  }
  get editingGroupPath(): SceneObject[] {
    if (this.editingClipId && this.clipEditingContext) {
      const mainProject = JSON.parse(this.clipEditingContext.mainProjectSnapshot) as Project;
      const clip = mainProject.objects.find((object) => object.id === this.editingClipId);
      const path: SceneObject[] = [];
      const byId = new Map(mainProject.objects.map((object) => [object.id, object]));
      let current = clip;
      const visited = new Set<string>();
      while (current?.kind === 'group' && !visited.has(current.id)) {
        path.unshift(current);
        visited.add(current.id);
        current = current.parentId ? byId.get(current.parentId) : undefined;
      }
      return path;
    }
    const byId = new Map(this.project.objects.map((object) => [object.id, object]));
    const path: SceneObject[] = [];
    let current = this.editingGroupId ? byId.get(this.editingGroupId) : undefined;
    const visited = new Set<string>();
    while (current?.kind === 'group' && !visited.has(current.id)) {
      path.unshift(current);
      visited.add(current.id);
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }
    return path;
  }
  set selectedId(id: string | null) {
    this.selectedObjectIds = id ? [id] : [];
    this.expandSelectedAncestors(this.selectedObjectIds);
    this.groupRotationValue = 0;
    this.groupScaleValue = 100;
    if (!this.transactionSnapshot) this.historySelectionSnapshot = [...this.selectedObjectIds];
  }
  selectedActionId: string | null = null;
  selectedKeyframeId: string | null = null;
  animationMessage: string | null = null;
  pivotEditing = false;
  pointEditing = false;
  selectedGeometryPointId: string | null = null;
  pathSelectionTargetId: string | null = null;
  pathHoverTargetId: string | null = null;
  textPathSelectionTargetId: string | null = null;
  pivotConfirmationOpen = false;
  time = 0;
  playing = false;
  loop = true;
  dirty = false;
  zoom = 0.56;
  zoomInput = '56';
  timelineHeight = 250;
  videoExportOpen = false;
  videoFileName = '';
  videoFormat: VideoFormat = 'mov';
  videoResolution: VideoResolutionPreset = 'fullHd';
  videoFps = 30;
  videoQuality: VideoQuality = 'high';
  videoBackgroundColor = '#000000';
  videoExportDesktopMode = false;
  browserVideoFormats: VideoFormat[] = [];
  videoToolsChecking = false;
  videoTools: {
    available: boolean;
    ffprobeAvailable: boolean;
    qtrleAvailable: boolean;
    libx264Available: boolean;
  } | null = null;
  videoExportStatus: 'configuring' | 'rendering' | 'finalizing' | 'complete' | 'error' = 'configuring';
  videoExportError = '';
  videoExportPath = '';
  videoProgress = {
    generatedFrames: 0,
    encodedFrames: 0,
    totalFrames: 0,
    elapsedSeconds: 0,
    remainingSeconds: null as number | null,
    percent: 0,
  };
  videoResult: VideoExportResult | null = null;
  pointContextMenu: {
    left: number;
    top: number;
    kind: 'point' | 'segment';
    pointId?: string;
    segment?: { startPointId: string; endPointId: string; progress: number };
  } | null = null;
  pointDeletionConfirmation: string | null = null;
  tangentModeConfirmation: { pointId: string; mode: TangentMode } | null = null;
  pointEditMessage = '';
  shapeMenuOpen = false;
  shapeMenuLeft = 8;
  shapeMenuTop = 58;
  private readonly shapeDrawing = new ShapeDrawingController();
  readonly drawingTools: { tool: DrawingTool; label: string; icon: string }[] = [
    { tool: 'rectangle', label: 'drawing.rectangle', icon: '▭' },
    { tool: 'ellipse', label: 'drawing.ellipse', icon: '◯' },
    { tool: 'triangle', label: 'drawing.triangle', icon: '△' },
    { tool: 'free-line', label: 'drawing.freeLine', icon: '╱' },
    { tool: 'horizontal-line', label: 'drawing.horizontalLine', icon: '─' },
    { tool: 'vertical-line', label: 'drawing.verticalLine', icon: '│' },
    { tool: 'polyline', label: 'drawing.polyline', icon: '⌁' },
    { tool: 'polygon', label: 'drawing.polygon', icon: '⬠' },
    { tool: 'bezier', label: 'drawing.bezier', icon: '⌒' },
    { tool: 'arrow', label: 'drawing.arrow', icon: '➜' },
  ];
  readonly minimumTimelineHeight = 150;
  private readonly minimumPreviewHeight = 240;
  private raf = 0;
  private last = 0;
  private interaction: CanvasInteraction | null = null;
  private readonly renderer = new PixiSceneRenderer();
  private textEditSession?: {
    objectId: string;
    initialText: string;
    isTextPath: boolean;
    composing: boolean;
  };
  private textEditElement?: HTMLTextAreaElement;
  private textEditStatus?: HTMLDivElement;
  private textEditListeners?: AbortController;
  private readonly projectFiles = inject(ProjectFileService);
  private readonly clipLibrary = inject(ClipLibraryService);
  private readonly clipLibraryRenderer = inject(ClipLibraryRenderService);
  get clipLibraryFolders() {
    return this.clipLibrary.snapshot().folders;
  }
  readonly isDesktop = !!window.lae;
  clipLibraryVisible = localStorage.getItem('lae.clip-library.visible') !== 'false';
  clipLibraryWidth = Math.max(
    220,
    Math.min(480, Number(localStorage.getItem('lae.clip-library.width')) || 300),
  );
  readonly i18n = inject(I18nService);
  private readonly visibleObjectCountFormatters = new Map<string, Intl.NumberFormat>();
  private readonly videoExports = inject(VideoExportService);
  readonly tutorial = inject(TutorialService);
  private readonly host = inject(ElementRef<HTMLElement>);
  private readonly zone = inject(NgZone);
  private readonly changeDetector = inject(ChangeDetectorRef);
  private previewResizeObserver?: ResizeObserver;
  private resizeStart: { pointerY: number; height: number } | null = null;
  private readonly listenerController = new AbortController();
  private nativeMenuActionCleanup?: () => void;
  private nativeCloseRequestCleanup?: () => void;
  private objectClipboard: { objects: SceneObject[]; actions: AnimationAction[] } | null = null;
  private fittedProjectSize = { width: 0, height: 0 };
  private readonly undoHistory: string[] = [];
  private readonly redoHistory: string[] = [];
  private readonly undoSelectionHistory: string[][] = [];
  private readonly redoSelectionHistory: string[][] = [];
  private historySnapshot = '';
  private historySelectionSnapshot: string[] = ['title'];
  private transactionSnapshot: string | null = null;
  private transactionSelectionSnapshot: string[] = [];
  private transactionDirtyBefore = false;
  private imageAssignmentTarget: string | null = null;
  private pivotEditSnapshot: string | null = null;
  private pivotEditDirtyBefore = false;
  private pivotEditWasPlaying = false;
  private pivotEditInitial?: { x: number; y: number; offsetX: number; offsetY: number };
  private readonly minimumCanvasZoom = 0.1;
  private readonly maximumCanvasZoom = 16;
  private viewportSize = { width: 0, height: 0 };
  private spacePressed = false;
  private pointerOverWorkArea = false;
  private lifetimeShiftObjectId: string | null = null;
  private keyboardNudgeCode: string | null = null;
  private readonly precisionPreferenceKey = 'lae.precisionPreferences';
  private readonly showcaseStartupPreferenceKey = 'lae.loadShowcaseAtStartup';
  private readonly mcpEnabledPreferenceKey = 'lae.mcp.enabled';
  private readonly mcpModePreferenceKey = 'lae.mcp.mode';
  private readonly mcpTokenPreferenceKey = 'lae.mcp.token';
  gridVisible = false;
  snappingEnabled = false;
  smartGuidesEnabled = true;
  gridSpacing = 20;
  gridSpacingInput = '20';
  private activeGuideLines: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
  manualGuides: PrecisionGuide[] = [];
  selectedManualGuideId: string | null = null;
  private manualGuideDrag: ManualGuideDrag | null = null;
  private readonly gridSpacingOptions = [5, 10, 20, 25, 50, 100];
  gridSpacingChoice = '20';
  alignmentReference: 'selection' | 'composition' | 'parent' = 'selection';

  constructor() {
    this.project = this.createBlankProject();
    this.selectedObjectIds = [];
    this.loadShowcaseAtStartup = this.readShowcaseStartupPreference();
    this.readMcpPreferences();
    this.historySnapshot = this.serializeProject();
    this.historySelectionSnapshot = [];
    this.readPrecisionPreferences();
  }

  get historyIsBusy(): boolean {
    return this.transactionSnapshot !== null;
  }

  private readMcpPreferences(): void {
    try {
      this.mcpAccessEnabled = localStorage.getItem(this.mcpEnabledPreferenceKey) === 'true';
      this.mcpAccessMode =
        localStorage.getItem(this.mcpModePreferenceKey) === 'read-write' ? 'read-write' : 'read-only';
      this.mcpAccessToken = localStorage.getItem(this.mcpTokenPreferenceKey) ?? '';
    } catch {
      this.mcpAccessEnabled = false;
      this.mcpAccessMode = 'read-only';
      this.mcpAccessToken = '';
    }
  }

  setMcpAccessPreference(event: Event): void {
    this.mcpAccessEnabled = (event.target as HTMLInputElement).checked;
    if (this.mcpAccessEnabled && this.mcpAccessToken.length < 32) this.mcpAccessToken = this.createMcpToken();
    try {
      localStorage.setItem(this.mcpEnabledPreferenceKey, String(this.mcpAccessEnabled));
      localStorage.setItem(this.mcpModePreferenceKey, this.mcpAccessMode);
      if (this.mcpAccessToken) localStorage.setItem(this.mcpTokenPreferenceKey, this.mcpAccessToken);
    } catch {
      this.mcpAccessEnabled = false;
    }
    if (this.mcpAccessEnabled) this.mcpControl.attach(this, this.mcpAccessToken, this.mcpAccessMode);
    else this.mcpControl.detach();
  }

  async setMcpAccessMode(event: Event): Promise<void> {
    this.mcpAccessMode =
      (event.target as HTMLSelectElement).value === 'read-write' ? 'read-write' : 'read-only';
    try {
      localStorage.setItem(this.mcpModePreferenceKey, this.mcpAccessMode);
    } catch {
      /* Keep the current-session permission when persistence is unavailable. */
    }
    await this.mcpControl.setMode(this.mcpAccessMode);
  }

  async copyMcpToken(): Promise<void> {
    if (!this.mcpAccessToken) return;
    this.clearMcpCopyFeedback();
    try {
      await navigator.clipboard.writeText(this.mcpAccessToken);
      this.showMcpCopyFeedback('mcp.copySuccess');
    } catch {
      if (this.copyMcpTokenWithFallback()) this.showMcpCopyFeedback('mcp.copySuccess');
      else this.showMcpCopyFeedback('mcp.copyFailure');
    }
  }

  toggleMcpTokenVisibility(): void {
    this.mcpTokenVisible = !this.mcpTokenVisible;
  }

  private copyMcpTokenWithFallback(): boolean {
    const textarea = document.createElement('textarea');
    textarea.value = this.mcpAccessToken;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.append(textarea);
    textarea.select();
    textarea.setSelectionRange(0, textarea.value.length);
    try {
      return document.execCommand('copy');
    } catch {
      return false;
    } finally {
      textarea.remove();
    }
  }

  private showMcpCopyFeedback(messageKey: string): void {
    this.mcpCopyFeedback = messageKey;
    this.mcpCopyFeedbackTimer = setTimeout(() => {
      this.mcpCopyFeedback = '';
      this.changeDetector.detectChanges();
    }, 2500);
  }

  private clearMcpCopyFeedback(): void {
    if (this.mcpCopyFeedbackTimer) clearTimeout(this.mcpCopyFeedbackTimer);
    this.mcpCopyFeedbackTimer = undefined;
    this.mcpCopyFeedback = '';
  }

  private createMcpToken(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    return [...bytes].map((value) => value.toString(16).padStart(2, '0')).join('');
  }

  private createBlankProject(): Project {
    return {
      ...createDemoProject(),
      name: this.i18n.translate('project.newProject'),
      objects: [],
      actions: [],
    };
  }

  private readShowcaseStartupPreference(): boolean {
    try {
      return localStorage.getItem(this.showcaseStartupPreferenceKey) === 'true';
    } catch {
      return false;
    }
  }

  async setLanguagePreference(event: Event): Promise<void> {
    const value = (event.currentTarget as HTMLSelectElement).value;
    if (value === 'auto' || value === 'en' || value === 'fr' || value === 'es') {
      await this.i18n.setPreference(value as LanguagePreference);
    }
  }

  async setMenuLanguage(preference: LanguagePreference): Promise<void> {
    await this.i18n.setPreference(preference);
    this.closeMenu();
  }

  selectAllObjects(): void {
    const ids = this.project.objects
      .filter(
        (object) =>
          object.kind !== 'empty' &&
          (this.editingGroupId ? object.parentId === this.editingGroupId : !object.parentId),
      )
      .map((object) => object.id);
    this.setObjectSelection(ids, ids.at(-1));
    this.selectedActionId = null;
    this.selectedKeyframeId = null;
    this.render();
    this.changeDetector.detectChanges();
  }

  toggleMenu(menu: string): void {
    this.openMenu = this.openMenu === menu ? null : menu;
    this.changeDetector.detectChanges();
  }

  openMenuFromKeyboard(event: Event, menu: string): void {
    const keyboardEvent = event as KeyboardEvent;
    keyboardEvent.preventDefault();
    keyboardEvent.stopPropagation();
    this.openMenu = menu;
    this.changeDetector.detectChanges();
    const firstItem = (keyboardEvent.currentTarget as HTMLElement).parentElement?.querySelector(
      '[role="menu"] [role="menuitem"]',
    );
    (firstItem as HTMLButtonElement | null)?.focus();
  }

  closeMenu(): void {
    this.openMenu = null;
  }

  handleMenuKeydown(event: KeyboardEvent): void {
    const menu = event.currentTarget as HTMLElement;
    const items = Array.from(
      menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"], [role="menuitemradio"]'),
    ).filter((item) => !item.disabled && item.getClientRects().length > 0);
    const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      const activeMenu = this.openMenu;
      this.closeMenu();
      (menu.querySelector(`[data-menu-button="${activeMenu}"]`) as HTMLButtonElement | null)?.focus();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const target = event.target;
      if (target instanceof HTMLElement && ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName)) return;
      event.preventDefault();
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      items[(currentIndex + direction + items.length) % items.length]?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      items.at(-1)?.focus();
    }
  }

  setStartupScreenPreference(event: Event): void {
    this.tutorial.setWelcomeEnabled((event.currentTarget as HTMLInputElement).checked);
  }

  setShowcaseStartupPreference(event: Event): void {
    const enabled = (event.currentTarget as HTMLInputElement).checked;
    this.loadShowcaseAtStartup = enabled;
    try {
      localStorage.setItem(this.showcaseStartupPreferenceKey, String(enabled));
    } catch {
      /* Keep the current-session preference when persistence is unavailable. */
    }
  }

  private localizedShowcase(): Project {
    return createShowcaseProject(this.i18n.language());
  }

  private clearHistoryForProject(): void {
    this.undoHistory.length = 0;
    this.redoHistory.length = 0;
    this.undoSelectionHistory.length = 0;
    this.redoSelectionHistory.length = 0;
    this.historySnapshot = this.serializeProject();
    this.historySelectionSnapshot = [...this.selectedObjectIds];
    this.transactionSnapshot = null;
  }

  async openShowcase(): Promise<boolean> {
    this.finishTextEditing(true);
    if (this.tutorial.active()) this.exitTutorial();
    if (this.queueProjectTransition('showcase', () => this.openShowcaseNow())) return false;
    return this.openShowcaseNow();
  }

  private async openShowcaseNow(): Promise<boolean> {
    this.setPointEditing(false);
    this.renderer.setEditingGroup(null);
    this.clearManualGuides();
    this.objectClipboard = null;
    this.selectedGeometryPointId = null;
    this.pathSelectionTargetId = null;
    this.textPathSelectionTargetId = null;
    this.clipEditingContext = null;
    this.editingClipId = null;
    this.libraryClipEditingContext = null;
    this.editingGroupId = null;
    this.project = this.localizedShowcase();
    this.projectSessionId = crypto.randomUUID();
    this.projectFileDestination = null;
    this.projectFileNameHint = '';
    this.projectRevision = 0;
    this.selectedId = 'title';
    this.selectedActionId = null;
    this.selectedKeyframeId = null;
    this.time = 0;
    this.playing = false;
    this.dirty = false;
    this.clearHistoryForProject();
    this.fit();
    await this.renderer.prepareImages(this.project);
    this.render();
    return true;
  }

  createProjectFromStartup(): void {
    if (this.newProject()) this.tutorial.skipWelcome();
  }

  private queueProjectTransition(
    kind: PendingProjectTransition['kind'],
    run: () => Promise<boolean>,
  ): boolean {
    if (!this.dirty) return false;
    this.pendingProjectTransition = { kind, run };
    this.unsavedTransitionError = '';
    this.unsavedTransitionDialogOpen = true;
    this.changeDetector.detectChanges();
    return true;
  }

  async resolveUnsavedTransition(choice: 'save' | 'discard' | 'cancel'): Promise<void> {
    const pending = this.pendingProjectTransition;
    if (!pending) return;
    if (choice === 'cancel') {
      this.pendingProjectTransition = null;
      this.unsavedTransitionDialogOpen = false;
      this.unsavedTransitionError = '';
      if (pending.kind === 'close') await window.lae?.resolveCloseRequest(false);
      return;
    }
    if (choice === 'save' && this.libraryClipEditingContext) {
      this.unsavedTransitionDialogOpen = false;
      this.clipUpdateResumesTransition = true;
      this.openClipUpdateConfirmation();
      return;
    }
    if (choice === 'save') {
      this.finishTextEditing(true);
      const saved = await this.save();
      if (!saved) {
        this.unsavedTransitionError = this.i18n.translate('project.saveBeforeContinueFailed');
        return;
      }
    } else if (pending.kind === 'close') {
      this.dirty = false;
    }
    this.pendingProjectTransition = null;
    this.unsavedTransitionDialogOpen = false;
    this.unsavedTransitionError = '';
    const completed = await pending.run();
    if (!completed && pending.kind === 'close') await window.lae?.resolveCloseRequest(false);
  }

  private async continuePendingTransition(): Promise<void> {
    const pending = this.pendingProjectTransition;
    this.pendingProjectTransition = null;
    this.clipUpdateResumesTransition = false;
    if (!pending) return;
    const completed = await pending.run();
    if (!completed && pending.kind === 'close') await window.lae?.resolveCloseRequest(false);
  }

  private async onDesktopCloseRequest(): Promise<void> {
    this.finishTextEditing(true);
    if (!this.dirty) {
      await window.lae?.resolveCloseRequest(true);
      return;
    }
    this.queueProjectTransition('close', async () => {
      await window.lae?.resolveCloseRequest(true);
      return true;
    });
  }

  @HostListener('window:beforeunload', ['$event'])
  onBrowserBeforeUnload(event: BeforeUnloadEvent): void {
    this.finishTextEditing(true);
    if (window.lae || !this.dirty) return;
    event.preventDefault();
    event.returnValue = '';
  }

  async openProjectFromStartup(): Promise<void> {
    if (await this.open()) this.tutorial.skipWelcome();
  }

  async openShowcaseFromStartup(): Promise<void> {
    if (await this.openShowcase()) this.tutorial.skipWelcome();
  }

  startTutorial(): void {
    this.tutorial.start();
    this.changeDetector.detectChanges();
  }

  exitTutorial(): void {
    this.tutorial.stop();
    this.changeDetector.detectChanges();
  }

  restartTutorial(): void {
    this.tutorial.start();
    this.changeDetector.detectChanges();
  }
  toggleGrid(): void {
    this.gridVisible = !this.gridVisible;
    this.savePrecisionPreferences();
    this.render();
  }

  toggleSnapping(): void {
    this.snappingEnabled = !this.snappingEnabled;
    this.activeGuideLines = [];
    this.savePrecisionPreferences();
    this.render();
  }

  toggleSmartGuides(): void {
    this.smartGuidesEnabled = !this.smartGuidesEnabled;
    if (!this.smartGuidesEnabled) this.activeGuideLines = [];
    this.savePrecisionPreferences();
    this.render();
  }

  changeGridSpacing(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    this.gridSpacingChoice = value;
    if (value !== 'custom') {
      this.gridSpacing = Number(value);
      this.gridSpacingInput = value;
      this.savePrecisionPreferences();
      this.render();
    }
  }

  updateCustomGridSpacing(event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    this.gridSpacingInput = value;
    const spacing = Number(value);
    if (!Number.isFinite(spacing) || spacing <= 0) return;
    this.gridSpacing = spacing;
    this.savePrecisionPreferences();
    this.render();
  }

  private readPrecisionPreferences(): void {
    try {
      const raw = localStorage.getItem(this.precisionPreferenceKey);
      if (!raw) return;
      const value = JSON.parse(raw) as Partial<{
        gridVisible: boolean;
        snappingEnabled: boolean;
        smartGuidesEnabled: boolean;
        gridSpacing: number;
      }>;
      if (typeof value.gridVisible === 'boolean') this.gridVisible = value.gridVisible;
      if (typeof value.snappingEnabled === 'boolean') this.snappingEnabled = value.snappingEnabled;
      if (typeof value.smartGuidesEnabled === 'boolean') this.smartGuidesEnabled = value.smartGuidesEnabled;
      if (
        typeof value.gridSpacing === 'number' &&
        Number.isFinite(value.gridSpacing) &&
        value.gridSpacing > 0
      ) {
        this.gridSpacing = value.gridSpacing;
        this.gridSpacingInput = String(value.gridSpacing);
        this.gridSpacingChoice = this.gridSpacingOptions.includes(value.gridSpacing)
          ? String(value.gridSpacing)
          : 'custom';
      }
    } catch {
      // Invalid browser preferences fall back to the documented defaults.
    }
  }

  private savePrecisionPreferences(): void {
    try {
      localStorage.setItem(
        this.precisionPreferenceKey,
        JSON.stringify({
          gridVisible: this.gridVisible,
          snappingEnabled: this.snappingEnabled,
          smartGuidesEnabled: this.smartGuidesEnabled,
          gridSpacing: this.gridSpacing,
        }),
      );
    } catch {
      // Precision tools remain available for this session when storage is disabled.
    }
  }

  private startManualGuideDrag(
    orientation: PrecisionGuide['orientation'],
    fromEdge: boolean,
    guide?: PrecisionGuide,
  ): void {
    const id = guide?.id ?? crypto.randomUUID();
    this.selectedManualGuideId = guide?.id ?? null;
    this.manualGuideDrag = {
      id,
      orientation,
      fromEdge,
      movedInward: false,
      initialPosition: guide?.position ?? null,
    };
  }

  private updateManualGuideDrag(x: number, y: number): void {
    const drag = this.manualGuideDrag;
    if (!drag) return;
    const screenPosition = drag.orientation === 'horizontal' ? y : x;
    const position =
      drag.orientation === 'horizontal' ? this.screenToComposition(0, y).y : this.screenToComposition(x, 0).x;
    if (drag.fromEdge && screenPosition <= 12) return;
    if (screenPosition > 12) drag.movedInward = true;
    let guide = this.manualGuides.find((item) => item.id === drag.id);
    if (!guide) {
      guide = { id: drag.id, orientation: drag.orientation, position };
      this.manualGuides = [...this.manualGuides, guide];
    }
    guide.position = position;
    this.selectedManualGuideId = guide.id;
    this.render();
  }

  private finishManualGuideDrag(x: number, y: number, canceled = false): void {
    const drag = this.manualGuideDrag;
    if (!drag) return;
    const guide = this.manualGuides.find((item) => item.id === drag.id);
    if (canceled) {
      if (drag.initialPosition === null) {
        this.manualGuides = this.manualGuides.filter((item) => item.id !== drag.id);
      } else if (guide) {
        guide.position = drag.initialPosition;
      }
      this.selectedManualGuideId = drag.initialPosition === null ? null : drag.id;
    } else {
      const screenPosition = drag.orientation === 'horizontal' ? y : x;
      if (guide && screenPosition <= 12 && (drag.initialPosition !== null || drag.movedInward)) {
        this.manualGuides = this.manualGuides.filter((item) => item.id !== guide.id);
        this.selectedManualGuideId = null;
      } else if (guide) {
        guide.position =
          drag.orientation === 'horizontal'
            ? this.screenToComposition(0, y).y
            : this.screenToComposition(x, 0).x;
        this.selectedManualGuideId = guide.id;
      }
    }
    this.manualGuideDrag = null;
    this.render();
  }

  private manualGuideAt(x: number, y: number): PrecisionGuide | undefined {
    const tolerance = 7;
    return [...this.manualGuides]
      .reverse()
      .map((guide) => ({
        guide,
        distance: Math.abs(
          (guide.orientation === 'vertical' ? this.renderer.viewOffset.x : this.renderer.viewOffset.y) +
            guide.position * this.zoom -
            (guide.orientation === 'vertical' ? x : y),
        ),
      }))
      .filter((entry) => entry.distance <= tolerance)
      .sort((a, b) => a.distance - b.distance)[0]?.guide;
  }

  private clearManualGuides(): void {
    this.manualGuides = [];
    this.selectedManualGuideId = null;
    this.manualGuideDrag = null;
  }

  private handlePrecisionArrowKeyDown(event: KeyboardEvent): boolean {
    const target = event.target;
    if (
      target instanceof Element &&
      (target.closest('lae-timeline-panel') || target.closest('[role="dialog"]'))
    )
      return false;
    const activeElement = document.activeElement;
    if (activeElement instanceof Element && activeElement.closest('lae-timeline-panel')) return false;
    if (this.shapeDrawing.tool) return false;
    const horizontal = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
    const direction = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
    const distance = (event.shiftKey ? 10 : 1) / this.zoom;
    const dx = horizontal ? direction * distance : 0;
    const dy = horizontal ? 0 : direction * distance;
    const selected = this.selected;
    if (this.pointEditing || this.pivotEditing) {
      if (!selected || selected.locked) return false;
      const current = this.evaluatedSelected;
      if (!current) return false;
      const pivot = pivotWorld(current);
      const localOrigin = worldPointToLocal(current, pivot);
      const localNext = worldPointToLocal(current, { x: pivot.x + dx, y: pivot.y + dy });
      const localDx = localNext.x - localOrigin.x;
      const localDy = localNext.y - localOrigin.y;
      if (this.pivotEditing) {
        event.preventDefault();
        this.beginKeyboardNudge(event.code);
        this.updatePivot({
          x: (current.pivotX ?? 50) + (localDx / Math.max(1, current.width)) * 100,
          y: (current.pivotY ?? 50) + (localDy / Math.max(1, current.height)) * 100,
        });
        return true;
      }
      const point = current.geometryPoints?.find((item) => item.id === this.selectedGeometryPointId);
      if (!point) return false;
      event.preventDefault();
      this.beginKeyboardNudge(event.code);
      const pointAction = this.project.actions.find(
        (action): action is PointAnimationAction =>
          action.id === this.selectedActionId && action.kind === 'point' && action.pointId === point.id,
      );
      if (pointAction?.property === 'incomingTangent' || pointAction?.property === 'outgoingTangent') {
        const tangent = point[pointAction.property];
        if (tangent && tangent.id === pointAction.handleId) {
          this.updateSelectedTangent({
            handleId: tangent.id,
            property: pointAction.property,
            x: tangent.x + localDx,
            y: tangent.y + localDy,
          });
        }
      } else {
        this.updateSelectedPoint({ x: point.x + localDx, y: point.y + localDy });
      }
      return true;
    }
    if (!selected) return false;
    if (this.selectedTransformObjects.length > 1) {
      if (!this.canCollectiveTransform('move')) return false;
      event.preventDefault();
      this.beginKeyboardNudge(event.code);
      this.applyCollectiveTranslation(dx, dy);
      return true;
    }
    if (selected.locked || this.positionAction(selected.id)?.locked) return false;
    const current = this.evaluatedSelected;
    if (!current) return false;
    event.preventDefault();
    this.beginKeyboardNudge(event.code);
    const pivot = pivotWorld(current);
    this.writeObjectPosition(selected.id, pivot.x + dx, pivot.y + dy);
    this.changed();
    return true;
  }

  private beginKeyboardNudge(code: string): void {
    if (this.keyboardNudgeCode && this.keyboardNudgeCode !== code) this.finishKeyboardNudge();
    if (!this.keyboardNudgeCode) {
      this.keyboardNudgeCode = code;
      this.beginHistoryTransaction();
    }
  }

  private finishKeyboardNudge(): void {
    if (!this.keyboardNudgeCode) return;
    this.keyboardNudgeCode = null;
    this.endHistoryTransaction();
  }

  get selected() {
    return this.project.objects.find((o) => o.id === this.selectedId);
  }

  setAlignmentReference(reference: 'selection' | 'composition' | 'parent'): void {
    this.alignmentReference = reference;
  }

  alignSelectedObjects(alignment: 'left' | 'centerX' | 'right' | 'top' | 'centerY' | 'bottom'): void {
    const objects = this.selectedTransformObjects;
    if (objects.length < 2 || !this.canCollectiveTransform('move')) return;
    const evaluated = evaluateScene(this.project, this.time);
    let parent: SceneObject | undefined;
    if (this.alignmentReference === 'parent') {
      const parentIds = new Set(objects.map((object) => object.parentId ?? null));
      const parentId = parentIds.size === 1 ? [...parentIds][0] : null;
      parent = parentId ? evaluated.find((item) => item.id === parentId && item.kind === 'group') : undefined;
    }
    const bounds = objects.flatMap((object) => {
      const state = evaluated.find((item) => item.id === object.id);
      if (!state) return [];
      const corners = parent
        ? this.renderer
            .getObjectScreenCorners(state)
            .map((point) => this.parentLocalPoint(this.screenToComposition(point.x, point.y), parent))
        : undefined;
      const objectBounds = corners?.length
        ? {
            left: Math.min(...corners.map((point) => point.x)),
            top: Math.min(...corners.map((point) => point.y)),
            right: Math.max(...corners.map((point) => point.x)),
            bottom: Math.max(...corners.map((point) => point.y)),
          }
        : this.compositionBounds(state);
      return [{ object, state, bounds: objectBounds }];
    });
    if (bounds.length < 2) return;
    const allBounds = this.combineBounds(bounds.map((item) => item.bounds));
    let reference = allBounds;
    if (this.alignmentReference === 'composition') {
      reference = { left: 0, top: 0, right: this.project.width, bottom: this.project.height };
    } else if (parent) {
      reference = { left: 0, top: 0, right: parent.width, bottom: parent.height };
    }

    const commands = bounds.map(({ state, bounds: objectBounds }) => {
      let dx = 0;
      let dy = 0;
      if (alignment === 'left') dx = reference.left - objectBounds.left;
      if (alignment === 'centerX')
        dx = (reference.left + reference.right - objectBounds.left - objectBounds.right) / 2;
      if (alignment === 'right') dx = reference.right - objectBounds.right;
      if (alignment === 'top') dy = reference.top - objectBounds.top;
      if (alignment === 'centerY')
        dy = (reference.top + reference.bottom - objectBounds.top - objectBounds.bottom) / 2;
      if (alignment === 'bottom') dy = reference.bottom - objectBounds.bottom;
      const pivot = pivotWorld(state);
      const worldDelta = parent ? this.parentWorldVector({ x: dx, y: dy }, parent) : { x: dx, y: dy };
      return { id: state.id, x: pivot.x + worldDelta.x, y: pivot.y + worldDelta.y };
    });
    this.beginHistoryTransaction();
    for (const command of commands) this.writeObjectPosition(command.id, command.x, command.y);
    this.changed();
    this.endHistoryTransaction();
  }

  distributeSelectedObjects(axis: 'horizontal' | 'vertical'): void {
    const objects = this.selectedTransformObjects;
    if (objects.length < 3 || !this.canCollectiveTransform('move')) return;
    const evaluated = evaluateScene(this.project, this.time);
    const entries = objects.flatMap((object, index) => {
      const state = evaluated.find((item) => item.id === object.id);
      return state ? [{ id: object.id, state, bounds: this.compositionBounds(state), index }] : [];
    });
    if (entries.length < 3) return;
    const horizontal = axis === 'horizontal';
    const startKey = horizontal ? 'left' : 'top';
    const endKey = horizontal ? 'right' : 'bottom';
    const sorted = entries.sort((a, b) => a.bounds[startKey] - b.bounds[startKey] || a.index - b.index);
    const first = sorted[0]!;
    const last = sorted.at(-1)!;
    const totalSpan = last.bounds[endKey] - first.bounds[startKey];
    const totalObjectSpan = sorted.reduce(
      (sum, item) => sum + item.bounds[endKey] - item.bounds[startKey],
      0,
    );
    const gap = (totalSpan - totalObjectSpan) / (sorted.length - 1);
    let cursor = first.bounds[startKey];
    const commands = sorted.map((item, index) => {
      const nextStart = index === 0 ? item.bounds[startKey] : cursor + gap;
      const offset = nextStart - item.bounds[startKey];
      cursor = nextStart + item.bounds[endKey] - item.bounds[startKey];
      const pivot = pivotWorld(item.state);
      return { id: item.id, x: pivot.x + (horizontal ? offset : 0), y: pivot.y + (horizontal ? 0 : offset) };
    });
    this.beginHistoryTransaction();
    for (const command of commands) this.writeObjectPosition(command.id, command.x, command.y);
    this.changed();
    this.endHistoryTransaction();
  }

  private compositionBounds(object: SceneObject): {
    left: number;
    top: number;
    right: number;
    bottom: number;
  } {
    const screen = this.renderer.getObjectScreenBounds(object);
    const first = this.screenToComposition(screen.left, screen.top);
    const second = this.screenToComposition(screen.right, screen.bottom);
    return { left: first.x, top: first.y, right: second.x, bottom: second.y };
  }

  private combineBounds(bounds: readonly { left: number; top: number; right: number; bottom: number }[]) {
    return {
      left: Math.min(...bounds.map((item) => item.left)),
      top: Math.min(...bounds.map((item) => item.top)),
      right: Math.max(...bounds.map((item) => item.right)),
      bottom: Math.max(...bounds.map((item) => item.bottom)),
    };
  }

  private snapCompositionPoint(
    point: { x: number; y: number },
    altKey: boolean,
    excludedObjectIds: readonly string[] = this.selectedObjectIds,
  ): { x: number; y: number } {
    this.activeGuideLines = [];
    const showGuides = this.smartGuidesEnabled;
    if (!this.snappingEnabled && !showGuides) return point;
    const tolerance = 8 / this.zoom;
    const excluded = new Set(excludedObjectIds);
    const xTargets: Array<{ value: number; priority: number }> = [
      { value: 0, priority: 2 },
      { value: this.project.width / 2, priority: 2 },
      { value: this.project.width, priority: 2 },
    ];
    const yTargets: Array<{ value: number; priority: number }> = [
      { value: 0, priority: 2 },
      { value: this.project.height / 2, priority: 2 },
      { value: this.project.height, priority: 2 },
    ];
    for (const object of evaluateScene(this.project, this.time)) {
      if (!object.visible || excluded.has(object.id)) continue;
      const bounds = this.compositionBounds(object);
      for (const value of [bounds.left, (bounds.left + bounds.right) / 2, bounds.right]) {
        xTargets.push({ value, priority: 2 });
      }
      for (const value of [bounds.top, (bounds.top + bounds.bottom) / 2, bounds.bottom]) {
        yTargets.push({ value, priority: 2 });
      }
    }
    for (const geometryPoint of this.renderer.visibleGeometryPoints()) {
      if (excluded.has(geometryPoint.objectId)) continue;
      const scenePoint = this.screenToComposition(geometryPoint.x, geometryPoint.y);
      xTargets.push({ value: scenePoint.x, priority: 3 });
      yTargets.push({ value: scenePoint.y, priority: 3 });
    }
    for (const guide of this.manualGuides) {
      (guide.orientation === 'vertical' ? xTargets : yTargets).push({ value: guide.position, priority: 2 });
    }
    const x = this.closestSnap(point.x, xTargets, tolerance);
    const y = this.closestSnap(point.y, yTargets, tolerance);
    const gridX = Math.round(point.x / this.gridSpacing) * this.gridSpacing;
    const gridY = Math.round(point.y / this.gridSpacing) * this.gridSpacing;
    const nextX =
      this.snappingEnabled && !altKey
        ? this.closestSnap(point.x, [...xTargets, { value: gridX, priority: 1 }], tolerance)
        : x;
    const nextY =
      this.snappingEnabled && !altKey
        ? this.closestSnap(point.y, [...yTargets, { value: gridY, priority: 1 }], tolerance)
        : y;
    if (showGuides && !altKey) {
      if (Math.abs(nextX - point.x) <= tolerance) {
        const screenX = this.renderer.viewOffset.x + nextX * this.zoom;
        this.activeGuideLines.push({ x1: screenX, y1: 0, x2: screenX, y2: this.viewportSize.height });
      }
      if (Math.abs(nextY - point.y) <= tolerance) {
        const screenY = this.renderer.viewOffset.y + nextY * this.zoom;
        this.activeGuideLines.push({ x1: 0, y1: screenY, x2: this.viewportSize.width, y2: screenY });
      }
    }
    return this.snappingEnabled && !altKey ? { x: nextX, y: nextY } : point;
  }

  private closestSnap(
    value: number,
    targets: readonly { value: number; priority: number }[],
    tolerance: number,
  ): number {
    return (
      [...targets]
        .map((target) => ({ ...target, distance: Math.abs(target.value - value) }))
        .filter((target) => target.distance <= tolerance)
        .sort((a, b) => a.distance - b.distance || b.priority - a.priority)[0]?.value ?? value
    );
  }
  get selectedObjects(): SceneObject[] {
    const ids = new Set(this.selectedObjectIds);
    return this.project.objects.filter((object) => ids.has(object.id));
  }
  get groupPositionX(): number {
    const bounds = this.currentCollectiveCompositionBounds();
    return bounds ? (bounds.left + bounds.right) / 2 : 0;
  }
  get groupPositionY(): number {
    const bounds = this.currentCollectiveCompositionBounds();
    return bounds ? (bounds.top + bounds.bottom) / 2 : 0;
  }
  get groupRotation(): number {
    return this.groupRotationValue;
  }
  get groupScale(): number {
    return this.groupScaleValue;
  }
  get commonOpacity(): number | null {
    return this.commonNumber(this.selectedObjects.map((object) => object.opacity));
  }
  get commonZIndex(): number | null {
    const evaluated = evaluateScene(this.project, this.time);
    return this.commonNumber(
      this.selectedObjects.map(
        (object) => evaluated.find((item) => item.id === object.id)?.zIndex ?? object.zIndex ?? 0,
      ),
    );
  }
  get canChangeStacking(): boolean {
    return this.selectedObjects.some(
      (object) => !object.locked && !this.zIndexActionForProperty(object.id)?.locked,
    );
  }
  get collectiveFillCompatible(): boolean {
    return (
      this.selectedObjects.length > 1 && this.selectedObjects.every((object) => this.isFillCapable(object))
    );
  }
  get collectiveStrokeCompatible(): boolean {
    return (
      this.selectedObjects.length > 1 && this.selectedObjects.every((object) => this.isStrokeCapable(object))
    );
  }
  get commonFillColor(): string | null {
    return this.collectiveFillCompatible
      ? this.commonString(this.selectedObjects.map((object) => object.fillColor ?? object.color))
      : null;
  }
  get commonStrokeColor(): string | null {
    return this.collectiveStrokeCompatible
      ? this.commonString(this.selectedObjects.map((object) => object.strokeColor ?? object.color))
      : null;
  }
  get commonStrokeWidth(): number | null {
    return this.collectiveStrokeCompatible
      ? this.commonNumber(this.selectedObjects.map((object) => object.strokeWidth ?? 2))
      : null;
  }
  get canCollectiveMove(): boolean {
    return this.hasCollectiveLock('move') === false;
  }
  get canCollectiveRotate(): boolean {
    return this.hasCollectiveLock('rotate') === false;
  }
  get canCollectiveScale(): boolean {
    return this.hasCollectiveLock('scale') === false;
  }
  get canCollectiveOpacity(): boolean {
    return this.hasCollectiveLock('opacity') === false;
  }
  get canCollectiveStyle(): boolean {
    return this.selectedObjects.every((object) => !object.locked);
  }
  get selectedActions() {
    return this.project.actions.filter((a) => a.target === this.selectedId);
  }
  get selectedGeometryPoint() {
    return this.evaluatedSelected?.geometryPoints?.find((point) => point.id === this.selectedGeometryPointId);
  }
  get compatiblePathObjects(): SceneObject[] {
    const followerId = this.pathSelectionTargetId ?? this.textPathSelectionTargetId ?? this.selectedId;
    if (!followerId) return [];
    return this.project.objects.filter(
      (object) =>
        isPathSupport(object) && !pathAssociationWouldCycle(this.project.objects, followerId, object.id),
    );
  }
  get pathTargetName(): string {
    const targetId = this.selected?.pathTargetId;
    return targetId ? (this.project.objects.find((object) => object.id === targetId)?.name ?? targetId) : '';
  }
  get pathIsClosed(): boolean {
    const target = this.project.objects.find((object) => object.id === this.selected?.pathTargetId);
    return target ? isClosedPathSupport(target) : false;
  }
  get pathProgressLocked(): boolean {
    return !!this.pathProgressActionFor(this.selectedId ?? '')?.locked;
  }
  get pathAnimationExists(): boolean {
    return (
      !!this.selectedId &&
      this.project.actions.some(
        (action) => action.target === this.selectedId && action.kind === 'pathProgress',
      )
    );
  }
  get pathAnimationDurationAvailable(): number {
    const object = this.selected;
    if (!object) return 0;
    const lifetimeEnd =
      object.lifetimeEndLinked === false
        ? Math.min(this.project.duration, object.lifetimeEnd ?? this.project.duration)
        : this.project.duration;
    return Math.max(0, lifetimeEnd - this.time);
  }
  get textPathTargetName(): string {
    const targetId = this.selected?.textPathTargetId;
    return targetId ? (this.project.objects.find((object) => object.id === targetId)?.name ?? targetId) : '';
  }
  get textPathAnimationExists(): boolean {
    return (
      !!this.selectedId &&
      this.project.actions.some(
        (action) => action.target === this.selectedId && action.kind === 'textPathOffset',
      )
    );
  }
  get textPathDurationAvailable(): number {
    const object = this.selected;
    if (!object) return 0;
    const lifetimeEnd =
      object.lifetimeEndLinked === false
        ? Math.min(this.project.duration, object.lifetimeEnd ?? this.project.duration)
        : this.project.duration;
    return Math.max(0, lifetimeEnd - this.time);
  }
  get selectedTextPathIsMultiline(): boolean {
    return !!this.selected?.textPathTargetId && /[\r\n]/u.test(this.selected.text);
  }
  get selectedTextPathTooLong(): boolean {
    return !!this.selectedId && this.renderer.isTextPathTooLong(this.selectedId);
  }
  get currentTextPathOffset(): number {
    return this.evaluatedSelected?.textPathOffset ?? this.selected?.textPathOffset ?? 0;
  }
  get currentTextPathDistance(): number {
    return this.evaluatedSelected?.textPathDistance ?? this.selected?.textPathDistance ?? 0;
  }
  get currentTextPathSpacing(): number {
    return this.evaluatedSelected?.textPathSpacing ?? this.selected?.textPathSpacing ?? 0;
  }
  get textPathOffsetLocked(): boolean {
    return !!this.textPathActionFor(this.selectedId ?? '', 'textPathOffset')?.locked;
  }
  get textPathDistanceLocked(): boolean {
    return !!this.textPathActionFor(this.selectedId ?? '', 'textPathDistance')?.locked;
  }
  get textPathSpacingLocked(): boolean {
    return !!this.textPathActionFor(this.selectedId ?? '', 'textPathSpacing')?.locked;
  }
  get evaluatedSelected(): SceneObject | undefined {
    return evaluateScene(this.project, this.time).find((object) => object.id === this.selectedId);
  }
  get positionX(): number {
    return this.evaluatedSelected?.x ?? 0;
  }
  get positionY(): number {
    return this.evaluatedSelected?.y ?? 0;
  }
  get rotationValue(): number {
    return this.evaluatedSelected?.rotation ?? 0;
  }
  get scaleXValue(): number {
    return this.evaluatedSelected?.scaleX ?? 1;
  }
  get scaleYValue(): number {
    return this.evaluatedSelected?.scaleY ?? 1;
  }
  get opacityValue(): number {
    return this.evaluatedSelected?.opacity ?? 1;
  }
  get pivotXValue(): number {
    return this.selected?.pivotX ?? 50;
  }
  get pivotYValue(): number {
    return this.selected?.pivotY ?? 50;
  }
  get pivotLocked(): boolean {
    return this.pivotEditing ? false : (this.selected?.pivotLocked ?? true);
  }
  get hasRenderableObjects(): boolean {
    return evaluateScene(this.project, this.time).some(
      (object) => object.kind !== 'empty' && object.kind !== 'group' && object.visible && object.opacity > 0,
    );
  }
  get canBeginPathSelection(): boolean {
    return !!this.selected && !this.selected.locked;
  }
  get canBeginTextPathSelection(): boolean {
    return (
      this.selected?.kind === 'text' && !this.selected.locked && this.project.objects.some(isPathSupport)
    );
  }
  canAddAnimation(kind: AnimationKind): boolean {
    const object = this.selected;
    if (!object || object.locked) return false;
    if (kind === 'move' && (object.pathTargetId || object.textPathTargetId)) return false;
    if (
      object.kind === 'group' &&
      !['move', 'rotate', 'scale', 'fade', 'zIndex', 'pathProgress'].includes(kind)
    ) {
      return false;
    }
    if (kind === 'typewriter' && object.kind !== 'text') return false;
    if (kind === 'textProgress' && object.kind !== 'text') return false;
    if (kind === 'stroke' && !isStrokeProgressObject(object)) return false;
    return true;
  }
  get drawingTool(): DrawingTool | null {
    return this.shapeDrawing.tool;
  }
  get drawingInstruction(): string | null {
    const instruction = this.shapeDrawing.instruction;
    const tool = this.shapeDrawing.tool;
    if (!instruction || !tool) return null;
    const toolKeys: Record<DrawingTool, string> = {
      rectangle: 'drawing.rectangle',
      ellipse: 'drawing.ellipse',
      triangle: 'drawing.triangle',
      'free-line': 'drawing.freeLine',
      'horizontal-line': 'drawing.horizontalLine',
      'vertical-line': 'drawing.verticalLine',
      polyline: 'drawing.polyline',
      polygon: 'drawing.polygon',
      bezier: 'drawing.bezier',
      arrow: 'drawing.arrow',
    };
    const message = instruction.split(' — ').slice(1).join(' — ');
    const messageKeys: Record<string, string> = {
      'Sélectionnez le premier sommet': 'drawing.selectFirstVertex',
      'Sélectionnez le deuxième sommet': 'drawing.selectSecondVertex',
      'Sélectionnez le troisième sommet': 'drawing.selectThird',
      'Cliquez pour ajouter des sommets · 3 minimum · Entrée pour fermer': 'drawing.addMinimumVertices',
      'Cliquez le premier sommet ou appuyez sur Entrée pour fermer': 'drawing.closePolygon',
      'Cliquez pour ajouter des sommets · Entrée pour valider': 'drawing.addPoints',
      'Cliquez pour ajouter des sommets · Entrée pour terminer': 'drawing.addPoints',
      'Sélectionnez le premier point': 'drawing.selectFirstPoint',
      'Sélectionnez le coin opposé': 'drawing.oppositeCorner',
      'Sélectionnez le point d’arrivée': 'drawing.arrival',
    };
    const messageKey = messageKeys[message];
    return messageKey
      ? `${this.i18n.translate(toolKeys[tool])} — ${this.i18n.translate(messageKey)}`
      : instruction;
  }
  get canUndo(): boolean {
    return this.undoHistory.length > 0;
  }
  get canRedo(): boolean {
    return this.redoHistory.length > 0;
  }
  get maximumTimelineHeight(): number {
    const shell = this.host.nativeElement.querySelector('.app-shell');
    const toolbar = this.host.nativeElement.querySelector('.topbar');
    const separator = this.timelineResizerRef?.nativeElement;
    if (!shell || !toolbar || !separator) return this.minimumTimelineHeight;
    return Math.max(
      this.minimumTimelineHeight,
      shell.clientHeight - toolbar.clientHeight - separator.clientHeight - this.minimumPreviewHeight,
    );
  }

  async ngAfterViewInit() {
    await this.renderer.initialize(this.canvasRef.nativeElement);
    await this.i18n.initialize();
    if (this.loadShowcaseAtStartup) await this.openShowcase();
    else {
      this.project.name = this.i18n.translate('project.newProject');
      await this.renderer.prepareImages(this.project);
    }
    this.historySnapshot = this.serializeProject();
    this.historySelectionSnapshot = [...this.selectedObjectIds];
    this.tutorial.initializeWelcome();
    this.timelineHeight = this.clampTimelineHeight(this.timelineHeight);
    this.fit();
    const preview = this.canvasRef.nativeElement.parentElement?.parentElement;
    if (preview) {
      this.previewResizeObserver = new ResizeObserver(() =>
        this.zone.run(() => this.resizeViewportKeepingView()),
      );
      this.previewResizeObserver.observe(preview);
    }
    this.bindCanvas();
    this.bindTimelineResizer();
    this.bindShortcuts();
    this.mcpControl.attach(this, this.mcpAccessToken, this.mcpAccessMode);
    this.nativeMenuActionCleanup = window.lae?.onMenuAction((action) => {
      switch (action) {
        case 'new':
          this.newProject();
          break;
        case 'open':
          void this.open();
          break;
        case 'save':
          void this.save();
          break;
        case 'saveAs':
          void this.saveAs();
          break;
        case 'undo':
          this.undo();
          break;
        case 'redo':
          this.redo();
          break;
        case 'fit':
          this.fit();
          break;
        case 'resetZoom':
          this.resetCanvasZoom();
          break;
        case 'tutorial':
          this.startTutorial();
          break;
        case 'demo':
          this.openShowcase();
          break;
        case 'performanceDiagnostics':
          this.togglePerformancePanel();
          break;
        default:
          console.warn('Unsupported native menu action.', action);
      }
    });
    this.nativeCloseRequestCleanup = window.lae?.onCloseRequest(() => {
      void this.zone.run(() => this.onDesktopCloseRequest());
    });
    this.render();
    this.loopFrame();
  }
  ngOnDestroy() {
    this.mcpControl.detach();
    this.clearMcpCopyFeedback();
    this.clearProjectFileFeedback();
    this.finishTextEditing(false);
    cancelAnimationFrame(this.raf);
    this.listenerController.abort();
    this.nativeMenuActionCleanup?.();
    this.previewResizeObserver?.disconnect();
    if (this.performanceRefreshTimer) clearInterval(this.performanceRefreshTimer);
    this.performanceDiagnostics.stop(performance.now());
    this.releaseMcpPreviewSession();
    this.renderer.destroy();
  }
  private bindShortcuts(): void {
    document.addEventListener(
      'pointerdown',
      (event) => {
        const target = event.target;
        if (this.textEditSession && !(target instanceof Node && this.textEditElement?.contains(target))) {
          this.finishTextEditing(true);
        }
      },
      { capture: true, signal: this.listenerController.signal },
    );
    window.addEventListener(
      'resize',
      () => {
        if (this.shapeMenuOpen) this.updateShapeMenuPosition();
      },
      { signal: this.listenerController.signal },
    );
    window.addEventListener(
      'blur',
      () => {
        this.spacePressed = false;
        this.finishKeyboardNudge();
        if (this.interaction?.type !== 'pan') {
          this.canvasRef.nativeElement.style.cursor = this.drawingTool ? 'crosshair' : '';
        }
      },
      { signal: this.listenerController.signal },
    );
    this.host.nativeElement.querySelector('.toolbar')?.addEventListener(
      'scroll',
      () => {
        if (this.shapeMenuOpen) this.updateShapeMenuPosition();
      },
      { signal: this.listenerController.signal },
    );
    document.addEventListener(
      'pointerdown',
      (event) => {
        const target = event.target;
        if (
          !(target instanceof Element) ||
          !target.closest('.app-menu-bar, .export-tools .app-menu-control')
        ) {
          this.zone.run(() => {
            this.openMenu = null;
          });
        }
        if (
          !(target instanceof Element) ||
          !this.host.nativeElement.contains(target) ||
          !target.closest('.shape-tool-control')
        ) {
          this.zone.run(() => {
            this.shapeMenuOpen = false;
            this.changeDetector.detectChanges();
          });
        }
      },
      { signal: this.listenerController.signal },
    );
    document.addEventListener(
      'keydown',
      (event) => {
        if (this.textEditSession) return;
        if (event.key === 'Escape' && this.openMenu) {
          event.preventDefault();
          const menu = this.openMenu;
          this.openMenu = null;
          this.changeDetector.detectChanges();
          (
            this.host.nativeElement.querySelector(
              `[data-menu-button="${menu}"], .export-tools button[aria-expanded]`,
            ) as HTMLButtonElement | null
          )?.focus();
          return;
        }
        if (event.key === 'Escape' && this.manualGuideDrag) {
          event.preventDefault();
          this.finishManualGuideDrag(0, 0, true);
          return;
        }
        if (this.pivotConfirmationOpen && event.key === 'Escape') {
          event.preventDefault();
          this.cancelPivotConfirmation();
          return;
        }
        if (this.pivotEditing && event.key === 'Escape') {
          event.preventDefault();
          this.cancelPivotEditing();
          return;
        }
        if (event.key === 'Escape' && this.interaction) {
          event.preventDefault();
          this.cancelCanvasInteraction();
          return;
        }
        if (this.pivotEditing) return;
        if (event.key === 'Escape' && (this.pathSelectionTargetId || this.textPathSelectionTargetId)) {
          event.preventDefault();
          if (this.pathSelectionTargetId) this.cancelPathSelection();
          else this.cancelTextPathSelection();
          return;
        }
        if (event.key === 'Escape' && this.pointContextMenu) {
          event.preventDefault();
          this.pointContextMenu = null;
          this.changeDetector.detectChanges();
          return;
        }
        if (event.key === 'Escape' && this.pointEditing) {
          event.preventDefault();
          this.finishPointEditing();
          return;
        }
        if (event.key === 'Escape') {
          if (this.shapeMenuOpen) {
            this.shapeMenuOpen = false;
            this.changeDetector.detectChanges();
            return;
          }
          if (this.shapeDrawing.tool) {
            event.preventDefault();
            if (this.shapeDrawing.hasConstruction) this.shapeDrawing.cancelConstruction();
            else this.shapeDrawing.deactivate();
            this.updateDrawingPreview();
            this.changeDetector.detectChanges();
            return;
          }
        }
        if (event.key === 'Escape' && this.editingClipId) {
          event.preventDefault();
          this.exitAnimatedClip();
          return;
        }
        if (event.key === 'Escape' && this.editingGroupId) {
          event.preventDefault();
          const current = this.project.objects.find((object) => object.id === this.editingGroupId);
          this.editingGroupId = current?.parentId ?? null;
          this.renderer.setEditingGroup(this.editingGroupId);
          this.setObjectSelection(current ? [current.id] : []);
          this.selectedActionId = null;
          this.selectedKeyframeId = null;
          this.render();
          this.changeDetector.detectChanges();
          return;
        }
        const target = event.target;
        const editingText =
          target instanceof HTMLElement &&
          (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
        if (
          event.key === 'Enter' &&
          (this.drawingTool === 'polyline' ||
            this.drawingTool === 'polygon' ||
            this.drawingTool === 'bezier') &&
          !editingText
        ) {
          event.preventDefault();
          const geometry = this.shapeDrawing.finish();
          if (geometry) this.createDrawnShape(geometry);
          this.updateDrawingPreview();
          this.changeDetector.detectChanges();
          return;
        }
        if (event.code === 'Space' && this.pointerOverWorkArea && !editingText) {
          this.spacePressed = true;
          event.preventDefault();
          if (this.interaction?.type !== 'pan') this.canvasRef.nativeElement.style.cursor = 'grab';
        }
        if (editingText) return;
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'n') {
          event.preventDefault();
          this.newProject();
          return;
        }
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'o') {
          event.preventDefault();
          void this.open();
          return;
        }
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
          event.preventDefault();
          if (event.shiftKey) void this.saveAs();
          else void this.save();
          return;
        }
        if (event.key.startsWith('Arrow') && this.handlePrecisionArrowKeyDown(event)) return;
        const objectShortcutContext = !this.pointEditing && !this.pivotEditing && !this.shapeDrawing.tool;
        if (objectShortcutContext && event.key === 'F2' && this.selected?.kind === 'group') {
          event.preventDefault();
          this.renameSelectedGroup();
          return;
        }
        if (objectShortcutContext && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
          event.preventDefault();
          this.selectAllObjects();
          return;
        }
        if (objectShortcutContext && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'd') {
          event.preventDefault();
          this.duplicateSelected();
          return;
        }
        if (objectShortcutContext && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'g') {
          event.preventDefault();
          if (event.shiftKey) this.dissolveSelectedGroup();
          else this.groupSelectedObjects();
          return;
        }
        if (objectShortcutContext && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c') {
          event.preventDefault();
          this.copySelectedObjects();
          return;
        }
        if (objectShortcutContext && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'x') {
          event.preventDefault();
          this.cutSelectedObjects();
          return;
        }
        if (objectShortcutContext && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') {
          event.preventDefault();
          this.pasteObjects();
          return;
        }
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
          event.preventDefault();
          if (event.shiftKey) this.redo();
          else this.undo();
        } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
          event.preventDefault();
          this.redo();
        } else if (event.key === 'Delete') {
          event.preventDefault();
          event.stopPropagation();
          if (this.selectedManualGuideId) {
            this.manualGuides = this.manualGuides.filter((guide) => guide.id !== this.selectedManualGuideId);
            this.selectedManualGuideId = null;
            this.render();
            return;
          }
          if (this.pointEditing) {
            this.requestRemoveGeometryPoint();
            return;
          }
          if (this.shapeDrawing.tool) return;
          if (this.findSelectedKeyframe()) {
            this.removeSelectedKeyframe();
          } else if (this.selectedActionId) {
            this.removeAction(this.selectedActionId);
          } else if (this.selectedObjectIds.length > 1) {
            this.removeSelectedObjects();
          } else if (this.selectedId) {
            this.remove(this.selectedId);
          }
          return;
        }
        if (event.key === 'Escape' && this.selectedObjectIds.length > 0) {
          event.preventDefault();
          this.setObjectSelection([]);
          this.selectedActionId = null;
          this.selectedKeyframeId = null;
          this.render();
          this.changeDetector.detectChanges();
        }
      },
      { signal: this.listenerController.signal },
    );
    document.addEventListener(
      'keyup',
      (event) => {
        if (this.textEditSession) return;
        if (event.code === this.keyboardNudgeCode) this.finishKeyboardNudge();
        if (event.code !== 'Space') return;
        this.spacePressed = false;
        if (this.interaction?.type !== 'pan') {
          this.canvasRef.nativeElement.style.cursor = this.drawingTool ? 'crosshair' : '';
        }
      },
      { signal: this.listenerController.signal },
    );
  }

  beginHistoryTransaction(): void {
    if (!this.transactionSnapshot) {
      this.transactionSnapshot = this.historySnapshot;
      this.transactionSelectionSnapshot = [...this.historySelectionSnapshot];
      this.transactionDirtyBefore = this.dirty;
    }
  }

  cancelHistoryTransaction(): void {
    if (!this.transactionSnapshot) return;
    const snapshot = this.transactionSnapshot;
    const wasDirty = this.transactionDirtyBefore;
    this.restoreHistory(snapshot, this.transactionSelectionSnapshot);
    this.dirty = wasDirty;
    this.transactionSnapshot = null;
    this.transactionSelectionSnapshot = [];
    this.render();
    this.changeDetector.detectChanges();
  }

  private cancelCanvasInteraction(): void {
    this.interaction = null;
    this.activeGuideLines = [];
    this.renderer.setSelectionMarquee(undefined);
    if (this.transactionSnapshot) {
      const snapshot = this.transactionSnapshot;
      if (this.clipEditingContext) this.restoreHistory(snapshot, this.transactionSelectionSnapshot);
      else this.project = JSON.parse(snapshot) as Project;
      this.selectedObjectIds = this.transactionSelectionSnapshot.filter((id) =>
        this.project.objects.some((object) => object.id === id),
      );
      this.selectedActionId = null;
      this.selectedKeyframeId = null;
      this.dirty = this.transactionDirtyBefore;
      this.historySnapshot = snapshot;
      this.historySelectionSnapshot = [...this.selectedObjectIds];
      this.transactionSnapshot = null;
      this.transactionSelectionSnapshot = [];
    }
    this.canvasRef.nativeElement.style.cursor = this.drawingTool ? 'crosshair' : '';
    this.render();
    this.changeDetector.detectChanges();
  }

  endHistoryTransaction(): void {
    if (!this.transactionSnapshot) return;
    const current = this.serializeProject();
    if (current !== this.transactionSnapshot) {
      this.undoHistory.push(this.transactionSnapshot);
      this.undoSelectionHistory.push([...this.transactionSelectionSnapshot]);
      this.redoHistory.length = 0;
      this.redoSelectionHistory.length = 0;
    }
    this.historySnapshot = current;
    this.historySelectionSnapshot = [...this.selectedObjectIds];
    this.transactionSnapshot = null;
  }

  undo(): void {
    this.endHistoryTransaction();
    const previous = this.undoHistory.pop();
    if (!previous) return;
    this.redoHistory.push(this.serializeProject());
    this.redoSelectionHistory.push([...this.selectedObjectIds]);
    this.restoreHistory(previous, this.undoSelectionHistory.pop() ?? []);
  }

  redo(): void {
    this.endHistoryTransaction();
    const next = this.redoHistory.pop();
    if (!next) return;
    this.undoHistory.push(this.serializeProject());
    this.undoSelectionHistory.push([...this.selectedObjectIds]);
    this.restoreHistory(next, this.redoSelectionHistory.pop() ?? []);
  }

  private restoreHistory(snapshot: string, selectionIds: readonly string[] = []): void {
    this.projectRevision += 1;
    const restoredProject = JSON.parse(snapshot) as Project;
    if (this.clipEditingContext) {
      this.clipEditingContext.mainProjectSnapshot = snapshot;
      const clip = restoredProject.objects.find((object) => object.id === this.clipEditingContext?.clipId);
      if (clip?.clipContent) {
        this.project = {
          version: 5,
          name: clip.name,
          width: restoredProject.width,
          height: restoredProject.height,
          fps: restoredProject.fps,
          duration: clip.clipContent.duration,
          backgroundColor: restoredProject.backgroundColor ?? null,
          objects: structuredClone(clip.clipContent.objects),
          actions: structuredClone(clip.clipContent.actions),
        };
      } else {
        this.clipEditingContext = null;
        this.editingClipId = null;
        this.project = restoredProject;
      }
    } else {
      this.project = restoredProject;
    }
    this.selectedObjectIds = selectionIds.filter((id) =>
      this.project.objects.some((object) => object.id === id),
    );
    this.groupRotationValue = 0;
    this.groupScaleValue = 100;
    const selectedKeyframe = this.findSelectedKeyframe();
    if (selectedKeyframe) {
      this.time = selectedKeyframe.keyframe.time;
      this.selectedActionId = selectedKeyframe.action.id;
    } else {
      this.selectedKeyframeId = null;
      if (!this.project.actions.some((action) => action.id === this.selectedActionId)) {
        this.selectedActionId = null;
      }
    }
    this.time = Math.min(this.time, this.project.duration);
    this.historySnapshot = snapshot;
    this.historySelectionSnapshot = [...this.selectedObjectIds];
    this.playing = false;
    this.dirty = true;
    this.fit();
  }

  private serializeProject(): string {
    if (this.clipEditingContext) {
      const mainProject = JSON.parse(this.clipEditingContext.mainProjectSnapshot) as Project;
      const clipId = this.clipEditingContext.clipId;
      mainProject.objects = mainProject.objects.map((object) =>
        object.id === clipId && object.clipContent
          ? {
              ...object,
              name: this.project.name,
              width: this.project.width,
              height: this.project.height,
              clipContent: {
                ...object.clipContent,
                name: this.project.name,
                width: this.project.width,
                height: this.project.height,
                duration: this.project.duration,
                objects: this.project.objects,
                actions: this.project.actions,
              },
            }
          : object,
      );
      return JSON.stringify(mainProject);
    }
    return JSON.stringify(this.project);
  }

  private readFileAsDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () =>
        typeof reader.result === 'string'
          ? resolve(reader.result)
          : reject(new Error('Le fichier image est illisible.'));
      reader.onerror = () => reject(new Error('Le fichier image est illisible.'));
      reader.readAsDataURL(file);
    });
  }
  fit() {
    const host = this.canvasRef.nativeElement.parentElement;
    if (!host) return;
    if (host.clientWidth === 0 || host.clientHeight === 0) return;
    this.timelineHeight = this.clampTimelineHeight(this.timelineHeight);
    const fitZoom = Math.min(host.clientWidth / this.project.width, host.clientHeight / this.project.height);
    this.zoom = this.clampCanvasZoom(fitZoom);
    this.renderer.resize(this.project, host.clientWidth, host.clientHeight);
    this.renderer.setView(
      this.zoom,
      (host.clientWidth - this.project.width * this.zoom) / 2,
      (host.clientHeight - this.project.height * this.zoom) / 2,
    );
    this.viewportSize = { width: host.clientWidth, height: host.clientHeight };
    this.zoomInput = this.formatZoomPercent(this.zoom);
    this.fittedProjectSize = { width: this.project.width, height: this.project.height };
    this.render();
    this.changeDetector.detectChanges();
  }

  private resizeViewportKeepingView(): void {
    const host = this.canvasRef.nativeElement.parentElement;
    if (!host || host.clientWidth === 0 || host.clientHeight === 0) return;
    if (host.clientWidth === this.viewportSize.width && host.clientHeight === this.viewportSize.height)
      return;
    const center = this.screenToComposition(this.viewportSize.width / 2, this.viewportSize.height / 2);
    this.renderer.resize(this.project, host.clientWidth, host.clientHeight);
    this.renderer.setView(
      this.zoom,
      host.clientWidth / 2 - center.x * this.zoom,
      host.clientHeight / 2 - center.y * this.zoom,
    );
    this.viewportSize = { width: host.clientWidth, height: host.clientHeight };
    this.render();
  }

  private clampCanvasZoom(zoom: number): number {
    return Math.max(this.minimumCanvasZoom, Math.min(this.maximumCanvasZoom, zoom));
  }

  private formatZoomPercent(zoom: number): string {
    return String(Math.round(zoom * 10000) / 100);
  }

  private zoomAround(screenX: number, screenY: number, zoom: number): void {
    const nextZoom = this.clampCanvasZoom(zoom);
    const scenePoint = this.screenToComposition(screenX, screenY);
    this.zoom = nextZoom;
    this.renderer.setView(nextZoom, screenX - scenePoint.x * nextZoom, screenY - scenePoint.y * nextZoom);
    this.zoomInput = this.formatZoomPercent(nextZoom);
    this.render();
    this.changeDetector.detectChanges();
  }

  private viewportCenter(): { x: number; y: number } {
    return { x: this.viewportSize.width / 2, y: this.viewportSize.height / 2 };
  }

  stepCanvasZoom(direction: -1 | 1): void {
    const center = this.viewportCenter();
    this.zoomAround(center.x, center.y, this.zoom * Math.pow(1.2, direction));
  }

  resetCanvasZoom(): void {
    const center = this.viewportCenter();
    this.zoomAround(center.x, center.y, 1);
  }

  updateZoomInput(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.zoomInput = input.value;
    const percent = Number(input.value);
    if (!Number.isFinite(percent) || percent < 10 || percent > 1600) return;
    const center = this.viewportCenter();
    this.zoomAround(center.x, center.y, percent / 100);
  }

  commitZoomInput(): void {
    const percent = Number(this.zoomInput);
    if (!Number.isFinite(percent)) {
      this.zoomInput = this.formatZoomPercent(this.zoom);
      this.changeDetector.detectChanges();
      return;
    }
    const center = this.viewportCenter();
    this.zoomAround(center.x, center.y, percent / 100);
  }
  render(playbackIntervalMs = 0) {
    this.renderer.setSelection(this.selectedObjectIds);
    this.renderer.setPrecisionOverlay(
      this.gridVisible,
      this.gridSpacing,
      this.activeGuideLines,
      this.manualGuides,
      this.selectedManualGuideId,
    );
    this.renderer.render(this.project, this.time, this.selectedGeometryPointId, playbackIntervalMs);
    this.updateTextEditingPosition();
  }

  private beginTextEditing(objectId: string): void {
    const object = this.project.objects.find((item) => item.id === objectId);
    if (!object || object.kind !== 'text') return;
    this.finishTextEditing(true);
    this.setObjectSelection([objectId], objectId);
    this.selectedActionId = null;
    this.selectedKeyframeId = null;
    this.beginHistoryTransaction();
    const session = {
      objectId,
      initialText: object.text,
      isTextPath: !!object.textPathTargetId,
      composing: false,
    };
    this.textEditSession = session;
    this.renderer.setTextEditingObjectId(objectId);
    const listeners = new AbortController();
    this.textEditListeners = listeners;
    const input = document.createElement('textarea');
    input.className = 'inline-text-editor';
    input.value = object.text;
    input.spellcheck = false;
    input.wrap = 'soft';
    input.setAttribute('aria-label', this.i18n.translate('textEditing.label'));
    input.style.fontFamily = object.fontFamily || 'Arial';
    input.style.fontSize = `${Math.max(18, object.height * 0.58)}px`;
    input.style.fontWeight = '700';
    input.style.color = object.color;
    input.style.textAlign = 'center';
    input.style.lineHeight = '1.2';
    input.style.width = `${Math.max(1, object.width)}px`;
    input.style.height = `${Math.max(1, object.height, input.scrollHeight)}px`;
    input.style.whiteSpace = 'pre-wrap';
    input.style.overflow = 'hidden';
    this.textEditElement = input;
    this.stageHolderRef.nativeElement.append(input);
    if (session.isTextPath) {
      const status = document.createElement('div');
      status.className = 'inline-text-edit-status';
      status.setAttribute('aria-live', 'polite');
      this.textEditStatus = status;
      this.stageHolderRef.nativeElement.append(status);
    }
    input.addEventListener('compositionstart', () => (session.composing = true), {
      signal: listeners.signal,
    });
    input.addEventListener(
      'compositionend',
      () => {
        session.composing = false;
        this.updateTextEditValue();
      },
      { signal: listeners.signal },
    );
    input.addEventListener('input', () => this.updateTextEditValue(), { signal: listeners.signal });
    input.addEventListener(
      'keydown',
      (event) => {
        event.stopPropagation();
        if (session.composing || event.isComposing) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          this.finishTextEditing(false);
        } else if (event.key === 'Enter' && (session.isTextPath || event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          this.finishTextEditing(true);
        }
      },
      { signal: listeners.signal },
    );
    input.addEventListener('keyup', (event) => event.stopPropagation(), { signal: listeners.signal });
    input.addEventListener('blur', () => this.finishTextEditing(true), { signal: listeners.signal });
    this.render();
    this.changeDetector.detectChanges();
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
  }

  private updateTextEditValue(): void {
    const session = this.textEditSession;
    const input = this.textEditElement;
    if (!session || !input || session.composing) return;
    const object = this.project.objects.find((item) => item.id === session.objectId);
    if (!object || object.kind !== 'text') {
      this.finishTextEditing(false);
      return;
    }
    object.text = input.value;
    if (this.textEditStatus) {
      this.textEditStatus.textContent = /[\r\n]/u.test(input.value)
        ? this.i18n.translate('textEditing.pathMultiline')
        : '';
    }
    this.render();
    this.changeDetector.detectChanges();
  }

  private finishTextEditing(commit: boolean): void {
    const session = this.textEditSession;
    if (!session) return;
    const object = this.project.objects.find((item) => item.id === session.objectId);
    if (!commit && object?.kind === 'text') object.text = session.initialText;
    const changed = commit && object?.kind === 'text' && object.text !== session.initialText;
    this.textEditSession = undefined;
    this.textEditListeners?.abort();
    this.textEditListeners = undefined;
    this.textEditElement?.remove();
    this.textEditElement = undefined;
    this.textEditStatus?.remove();
    this.textEditStatus = undefined;
    this.renderer.setTextEditingObjectId(null);
    if (changed) this.changed();
    else this.render();
    this.endHistoryTransaction();
    this.changeDetector.detectChanges();
  }

  private updateTextEditingPosition(): void {
    const session = this.textEditSession;
    const input = this.textEditElement;
    if (!session || !input) return;
    const object = this.project.objects.find((item) => item.id === session.objectId);
    if (!object || object.kind !== 'text') {
      this.finishTextEditing(false);
      return;
    }
    const canvasRect = this.canvasRef.nativeElement.getBoundingClientRect();
    const holderRect = this.stageHolderRef.nativeElement.getBoundingClientRect();
    const logical = this.renderer.canvasLogicalSize();
    if (logical.width <= 0 || logical.height <= 0) return;
    const scaleX = canvasRect.width / logical.width;
    const scaleY = canvasRect.height / logical.height;
    if (session.isTextPath) {
      const bounds = this.renderer.textPathScreenBounds(session.objectId);
      if (!bounds) return;
      const left = canvasRect.left - holderRect.left + bounds.left * scaleX;
      const top = canvasRect.top - holderRect.top + bounds.top * scaleY;
      const availableWidth = Math.max(1, this.stageHolderRef.nativeElement.clientWidth - Math.max(0, left));
      const width = Math.min(availableWidth, Math.max(bounds.right - bounds.left, input.scrollWidth));
      input.style.position = 'absolute';
      input.style.left = `${Math.max(0, Math.min(left, this.stageHolderRef.nativeElement.clientWidth - width))}px`;
      input.style.top = `${Math.max(0, top - input.offsetHeight)}px`;
      input.style.width = `${Math.max(1, width)}px`;
      input.style.height = `${Math.max(input.scrollHeight, Math.max(1, bounds.bottom - bounds.top) * scaleY)}px`;
      input.style.transform = 'none';
      if (this.textEditStatus) {
        this.textEditStatus.style.left = input.style.left;
        this.textEditStatus.style.top = `${Number.parseFloat(input.style.top) + input.offsetHeight}px`;
      }
      return;
    }
    const matrix = this.renderer.textEditingTransform(session.objectId);
    if (!matrix) return;
    input.style.position = 'absolute';
    input.style.left = '0';
    input.style.top = '0';
    input.style.width = `${Math.max(1, object.width)}px`;
    input.style.height = `${Math.max(1, object.height, input.scrollHeight)}px`;
    input.style.transformOrigin = '0 0';
    input.style.transform = `matrix(${matrix.a * scaleX},${matrix.b * scaleY},${matrix.c * scaleX},${matrix.d * scaleY},${canvasRect.left - holderRect.left + matrix.tx * scaleX},${canvasRect.top - holderRect.top + matrix.ty * scaleY})`;
  }

  private loopFrame() {
    this.raf = this.zone.runOutsideAngular(() =>
      requestAnimationFrame((now) => {
        if (this.performanceDiagnostics.running) this.performanceDiagnostics.recordAnimationFrameCallback();
        if (this.playing) {
          this.groupRotationValue = 0;
          this.groupScaleValue = 100;
          const rawDeltaMs = this.last ? now - this.last : 0;
          const dt = Math.min(0.1, rawDeltaMs / 1000);
          this.time += dt;
          if (this.time >= this.project.duration) this.time = this.loop ? 0 : this.project.duration;
          this.clearSelectedKeyframeIfTimeChanged(this.time);
          this.render(rawDeltaMs);
          if (!this.loop && this.time === this.project.duration) this.playing = false;
          const timelineStarted = this.performanceDiagnostics.running ? performance.now() : 0;
          this.timelinePanel?.syncPlaybackState(this.time, this.playing, this.selectedKeyframeId);
          if (timelineStarted && rawDeltaMs > 0)
            this.performanceDiagnostics.recordAngularTimeline(performance.now() - timelineStarted);
        }
        this.last = now;
        this.loopFrame();
      }),
    );
  }

  togglePerformancePanel(): void {
    this.performancePanelOpen = !this.performancePanelOpen;
    if (!this.performancePanelOpen) this.performanceDiagnostics.stop(performance.now());
    this.renderer.setPerformanceRecorder(
      (frame, targetFps) => this.performanceDiagnostics.record(frame, targetFps),
      this.performancePanelOpen && this.performanceDiagnostics.running,
    );
    if (this.performancePanelOpen) {
      this.performanceSnapshot = this.performanceDiagnostics.snapshot(performance.now(), this.project.fps);
      this.performanceRefreshTimer = setInterval(() => {
        this.performanceSnapshot = this.performanceDiagnostics.snapshot(performance.now(), this.project.fps);
        this.changeDetector.detectChanges();
      }, 500);
    } else {
      if (this.performanceRefreshTimer) clearInterval(this.performanceRefreshTimer);
      this.performanceRefreshTimer = undefined;
      this.performanceSnapshot = null;
    }
  }

  startPerformanceMeasurement(): void {
    this.performanceDiagnostics.start(performance.now());
    this.renderer.resetPerformanceCounters();
    this.renderer.setPerformanceRecorder(
      (frame, targetFps) => this.performanceDiagnostics.record(frame, targetFps),
      true,
    );
    this.performanceSnapshot = this.performanceDiagnostics.snapshot(performance.now(), this.project.fps);
  }

  stopPerformanceMeasurement(): void {
    this.performanceDiagnostics.stop(performance.now());
    this.renderer.setPerformanceRecorder(
      (frame, targetFps) => this.performanceDiagnostics.record(frame, targetFps),
      false,
    );
    this.performanceSnapshot = this.performanceDiagnostics.snapshot(performance.now(), this.project.fps);
  }

  resetPerformanceMeasurement(): void {
    this.performanceDiagnostics.reset(performance.now());
    this.renderer.resetPerformanceCounters();
    this.performanceSnapshot = this.performanceDiagnostics.snapshot(performance.now(), this.project.fps);
  }

  async copyPerformanceReport(): Promise<void> {
    const snapshot = this.performanceDiagnostics.snapshot(performance.now(), this.project.fps);
    const desktopInfo = await window.lae?.getPerformanceInfo().catch(() => undefined);
    const gpuDevices = desktopInfo?.devices?.map((device) =>
      [
        device.vendorString,
        device.deviceString,
        device.vendorId === undefined ? undefined : `vendor ID ${device.vendorId}`,
        device.deviceId === undefined ? undefined : `device ID ${device.deviceId}`,
        device.driverVersion === undefined ? undefined : `driver ${device.driverVersion}`,
      ]
        .filter(Boolean)
        .join(' / '),
    );
    const report = [
      'Light After Effect performance report',
      `LAE: 0.1.0; PixiJS: ${this.renderer.version}; Electron: ${desktopInfo?.electronVersion ?? 'not running in Electron'}; OS: ${navigator.platform || 'unavailable'}`,
      `Backend: ${this.renderer.backend}; DPR: ${window.devicePixelRatio}; preview buffer: ${this.renderer.bufferSize}`,
      `Composition: ${this.project.width}x${this.project.height} @ ${this.project.fps} fps; zoom: ${(this.zoom * 100).toFixed(1)}%; mode: ${isDevMode() ? 'development' : 'production'}`,
      `Measured duration: ${(snapshot.elapsedMs / 1000).toFixed(2)} s; frames: ${snapshot.renderedFrames}; measured preview FPS: ${snapshot.fps.toFixed(2)}; target FPS: ${snapshot.targetFps}`,
      `Animation frame callbacks: ${snapshot.requestAnimationFrameCallbacks}; explicit playback Pixi render calls: ${snapshot.renderedFrames}; composition frame skips are estimated from evaluated time and may differ from physically displayed frames.`,
      `Frame intervals ms (last ${snapshot.sampleWindowFrames} samples, 900 max): mean ${snapshot.meanIntervalMs.toFixed(2)}, median ${snapshot.medianIntervalMs.toFixed(2)}, p95 ${snapshot.p95IntervalMs.toFixed(2)}, max ${snapshot.maxIntervalMs.toFixed(2)}; over budget cumulative: ${snapshot.overBudget}; estimated skipped composition frames: ${snapshot.estimatedSkippedFrames}`,
      `Mean phase ms (evaluation inclusive; graphics/text sync per kind; render CPU submission only): evaluation ${snapshot.meanEvaluationMs.toFixed(3)}, synchronization ${snapshot.meanSynchronizationMs.toFixed(3)}, geometry ${snapshot.meanGeometryMs.toFixed(3)}, text ${snapshot.meanTextMs.toFixed(3)}, render CPU ${snapshot.meanRenderCpuMs.toFixed(3)}, overlays ${snapshot.meanOverlayMs.toFixed(3)}, timeline Angular sync ${snapshot.meanAngularTimelineMs.toFixed(3)}`,
      `Objects: ${snapshot.objectCount}; visible: ${snapshot.visibleCount}; animated: ${snapshot.animatedCount}; groups: ${snapshot.groupCount}; created/frame: ${snapshot.createdPerFrame.toFixed(3)}; destroyed/frame: ${snapshot.destroyedPerFrame.toFixed(3)}; vector geometry redraws/frame: ${snapshot.geometryRebuildsPerFrame.toFixed(3)}; hierarchy changes/frame: ${snapshot.hierarchyChangesPerFrame.toFixed(3)}`,
      `Pixi ticker callbacks during measurement: ${this.renderer.pixiTickerCallbackCount} (callback count only; not a presentation count). Electron GPU feature status: ${desktopInfo?.featureStatus ? JSON.stringify(desktopInfo.featureStatus) : 'unavailable'}. GPU devices reported by Electron: ${gpuDevices?.length ? gpuDevices.join('; ') : 'unavailable'}. Electron can report several devices; this list does not prove which GPU drove this renderer. GPU execution/presentation time is not measured. JS heap: start ${snapshot.memoryAtStartMb?.toFixed(1) ?? 'unavailable'} MB; current ${snapshot.memoryUsedMb?.toFixed(1) ?? 'unavailable'} MB; change ${snapshot.memoryChangeMb?.toFixed(1) ?? 'unavailable'} MB. Garbage-collector pauses are not exposed by this API.`,
      `Playback durations: measured ${(snapshot.elapsedMs / 1000).toFixed(2)} s; full composition theoretical ${this.project.duration.toFixed(2)} s.`,
      'This report contains no project object names, text content, paths, or telemetry.',
    ].join('\n');
    await navigator.clipboard.writeText(report);
  }

  formatVisibleObjectCount(count: number): string {
    const language = this.i18n.language();
    let formatter = this.visibleObjectCountFormatters.get(language);
    if (!formatter) {
      const locale = { en: 'en-US', fr: 'fr-FR', es: 'es-ES' }[language];
      formatter = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
      this.visibleObjectCountFormatters.set(language, formatter);
    }
    return formatter.format(count);
  }
  private bindCanvas() {
    const el = this.canvasRef.nativeElement;
    const workArea = this.stageHolderRef.nativeElement;
    const bindGuideEdge = (selector: string, orientation: PrecisionGuide['orientation']): void => {
      workArea.querySelector<HTMLElement>(selector)?.addEventListener(
        'pointerdown',
        (event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          this.finishKeyboardNudge();
          this.startManualGuideDrag(orientation, true);
          workArea.setPointerCapture(event.pointerId);
          this.canvasRef.nativeElement.style.cursor =
            orientation === 'horizontal' ? 'row-resize' : 'col-resize';
        },
        { signal: this.listenerController.signal },
      );
    };
    bindGuideEdge('.guide-drag-edge-horizontal', 'horizontal');
    bindGuideEdge('.guide-drag-edge-vertical', 'vertical');
    workArea.addEventListener(
      'pointerenter',
      () => {
        this.pointerOverWorkArea = true;
        if (this.interaction?.type !== 'pan') {
          this.canvasRef.nativeElement.style.cursor = this.spacePressed
            ? 'grab'
            : this.drawingTool
              ? 'crosshair'
              : '';
        }
      },
      { signal: this.listenerController.signal },
    );
    workArea.addEventListener(
      'pointerleave',
      () => {
        this.pointerOverWorkArea = false;
        if (this.pathSelectionTargetId || this.textPathSelectionTargetId) {
          this.pathHoverTargetId = null;
          this.renderer.setPathSelectionHoverId(null);
          this.render();
        }
        if (this.interaction?.type !== 'pan') {
          this.canvasRef.nativeElement.style.cursor = this.drawingTool ? 'crosshair' : '';
        }
      },
      { signal: this.listenerController.signal },
    );
    workArea.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault();
        const rect = el.getBoundingClientRect();
        const delta =
          event.deltaMode === WheelEvent.DOM_DELTA_LINE
            ? event.deltaY * 16
            : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
              ? event.deltaY * workArea.clientHeight
              : event.deltaY;
        const factor = Math.exp((-delta * Math.log(1.2)) / 100);
        this.zone.run(() =>
          this.zoomAround(event.clientX - rect.left, event.clientY - rect.top, this.zoom * factor),
        );
      },
      { passive: false, signal: this.listenerController.signal },
    );
    el.addEventListener(
      'contextmenu',
      (event) => {
        if (this.shapeDrawing.tool) {
          event.preventDefault();
          this.zone.run(() => this.selectMode());
          return;
        }
        if (
          !this.pointEditing ||
          (this.selected?.kind !== 'polyline' &&
            this.selected?.kind !== 'polygon' &&
            this.selected?.kind !== 'bezier')
        )
          return;
        event.preventDefault();
        this.zone.run(() => {
          const rect = el.getBoundingClientRect();
          const screenX = event.clientX - rect.left;
          const screenY = event.clientY - rect.top;
          const pointId = this.renderer.geometryPointHandleAt(
            this.project,
            this.time,
            this.selected!.id,
            screenX,
            screenY,
            this.selectedGeometryPointId,
          );
          if (pointId) {
            this.selectGeometryPoint(pointId);
            this.pointContextMenu = { left: event.clientX, top: event.clientY, kind: 'point', pointId };
          } else {
            const segment = this.renderer.geometrySegmentAt(
              this.project,
              this.time,
              this.selected!.id,
              screenX,
              screenY,
            );
            this.pointContextMenu = segment
              ? { left: event.clientX, top: event.clientY, kind: 'segment', segment }
              : null;
          }
          this.pointEditMessage = '';
          this.changeDetector.detectChanges();
        });
      },
      { signal: this.listenerController.signal },
    );
    workArea.addEventListener(
      'click',
      (event) => {
        if (
          event.detail < 2 ||
          this.textEditSession ||
          this.shapeDrawing.tool ||
          this.pointEditing ||
          this.pivotEditing
        )
          return;
        const rect = el.getBoundingClientRect();
        if (
          event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom
        )
          return;
        const x = event.clientX - rect.left;
        const y = event.clientY - rect.top;
        const text =
          this.renderer.textObjectAt(this.project, this.time, x, y) ??
          this.renderer.pickObject(this.project, this.time, x, y, (object) => object.kind === 'text');
        if (!text) return;
        window.setTimeout(() => {
          if (!this.textEditSession) this.zone.run(() => this.beginTextEditing(text.id));
        }, 0);
      },
      { signal: this.listenerController.signal },
    );
    el.addEventListener(
      'pointerdown',
      (e) => {
        this.finishKeyboardNudge();
        const r = el.getBoundingClientRect();
        const x = e.clientX - r.left;
        const y = e.clientY - r.top;
        this.pointContextMenu = null;
        if (e.button === 2) return;
        if (this.pathSelectionTargetId && e.button === 0) {
          e.preventDefault();
          const picked = this.renderer.pickObject(this.project, this.time, x, y, isPathSupport);
          if (picked) this.zone.run(() => this.associateSelectedObjectToPath(picked.id));
          else this.animationMessage = this.i18n.translate('errors.selectPathSupport');
          this.changeDetector.detectChanges();
          return;
        }
        if (this.textPathSelectionTargetId && e.button === 0) {
          e.preventDefault();
          const targetId = this.textPathSelectionTargetId;
          const picked = this.renderer.pickObject(
            this.project,
            this.time,
            x,
            y,
            (object) =>
              isPathSupport(object) && !pathAssociationWouldCycle(this.project.objects, targetId, object.id),
          );
          if (picked) this.zone.run(() => this.associateSelectedTextToPath(picked.id));
          else this.animationMessage = this.i18n.translate('errors.selectPathSupport');
          this.changeDetector.detectChanges();
          return;
        }
        if (e.button === 1 || (e.button === 0 && this.spacePressed)) {
          e.preventDefault();
          this.interaction = {
            type: 'pan',
            pointerX: x,
            pointerY: y,
            viewX: this.renderer.viewOffset.x,
            viewY: this.renderer.viewOffset.y,
          };
          el.style.cursor = 'grabbing';
          workArea.setPointerCapture(e.pointerId);
          return;
        }
        if (e.button === 0 && !this.shapeDrawing.tool && !this.pointEditing && !this.pivotEditing) {
          const guide = this.manualGuideAt(x, y);
          if (guide) {
            e.preventDefault();
            this.startManualGuideDrag(guide.orientation, false, guide);
            workArea.setPointerCapture(e.pointerId);
            this.canvasRef.nativeElement.style.cursor =
              guide.orientation === 'horizontal' ? 'row-resize' : 'col-resize';
            return;
          }
        }
        if (e.button === 0) this.selectedManualGuideId = null;
        if (e.button === 2 && this.shapeDrawing.tool) return;
        if (this.shapeDrawing.tool) {
          e.preventDefault();
          this.zone.run(() => {
            const geometry = this.shapeDrawing.click(
              this.snapCompositionPoint(this.screenToComposition(x, y), e.altKey),
              e.shiftKey,
              this.drawingTool === 'polygon' ? 12 / this.zoom : 0,
            );
            if (geometry) this.createDrawnShape(geometry);
            this.activeGuideLines = [];
            this.updateDrawingPreview();
          });
          return;
        }
        const selected = this.selected;
        if (this.pointEditing) {
          const selectedPointId = this.selectedGeometryPointId;
          const tangentHandle =
            selected?.kind === 'bezier' && selectedPointId
              ? this.renderer.geometryTangentHandleAt(
                  this.project,
                  this.time,
                  selected.id,
                  selectedPointId,
                  x,
                  y,
                )
              : undefined;
          if (selected && tangentHandle) {
            const point = selected.geometryPoints?.find((item) => item.id === tangentHandle.pointId);
            if (!point || selected.locked) return;
            const tangentActions = this.tangentAnimationActions(selected.id, point, tangentHandle.property);
            if (tangentActions.some((action) => action.locked)) return;
            const action = this.tangentAnimationFor(selected.id, point, tangentHandle.property);
            this.zone.run(() => {
              this.selectedActionId = action?.id ?? null;
              this.selectedKeyframeId = action ? (this.keyframeAtTime(action, this.time)?.id ?? null) : null;
              this.interaction = {
                type: 'tangent',
                id: selected.id,
                pointId: point.id,
                handleId: tangentHandle.handleId,
                property: tangentHandle.property,
                ...(action ? { actionId: action.id, keyframeId: this.selectedKeyframeId ?? undefined } : {}),
              };
              this.beginHistoryTransaction();
              this.render();
              this.changeDetector.detectChanges();
            });
            workArea.setPointerCapture(e.pointerId);
            return;
          }
          const pointId = selected
            ? this.renderer.geometryPointHandleAt(
                this.project,
                this.time,
                selected.id,
                x,
                y,
                this.selectedGeometryPointId,
              )
            : undefined;
          if (!selected || !pointId) return;
          const action = this.pointAnimationFor(selected.id, pointId);
          if (selected.locked || action?.locked) return;
          this.zone.run(() => {
            this.selectedGeometryPointId = pointId;
            this.selectedActionId = action?.id ?? null;
            this.selectedKeyframeId = action ? (this.keyframeAtTime(action, this.time)?.id ?? null) : null;
            this.interaction = {
              type: 'point',
              id: selected.id,
              pointId,
              ...(action ? { actionId: action.id, keyframeId: this.selectedKeyframeId ?? undefined } : {}),
            };
            this.beginHistoryTransaction();
            this.render();
            this.changeDetector.detectChanges();
          });
          workArea.setPointerCapture(e.pointerId);
          return;
        }
        const selectedPositionAction = selected ? this.positionAction(selected.id) : undefined;
        const selectedRotationAction = selected
          ? this.keyframedActionForProperty(selected.id, 'rotate')
          : undefined;
        const selectedScaleAction = selected
          ? this.keyframedActionForProperty(selected.id, 'scale')
          : undefined;
        const transformIds = new Set(this.selectedTransformObjects.map((object) => object.id));
        const selectedStates = evaluateScene(this.project, this.time).filter((object) =>
          transformIds.has(object.id),
        );
        const groupSelection = this.selectedObjectIds.length > 1 || selected?.kind === 'group';
        const handle = groupSelection
          ? this.renderer.collectiveHandleAt(selectedStates, x, y)
          : selected
            ? this.renderer.selectionHandleAt(this.project, this.time, selected.id, x, y)
            : undefined;

        if (this.pivotEditing) {
          if (selected && this.renderer.pivotHandleAt(this.project, this.time, selected.id, x, y)) {
            this.interaction = { type: 'pivot', id: selected.id };
            workArea.setPointerCapture(e.pointerId);
          }
          return;
        }

        if (handle && groupSelection) {
          const mode = handle === 'rotate' ? 'rotate' : 'scale';
          if (!this.canCollectiveTransform(mode)) return;
          const bounds = this.renderer.collectiveBounds(selectedStates);
          if (!bounds) return;
          const centerScreenX = (bounds.left + bounds.right) / 2;
          const centerScreenY = (bounds.top + bounds.bottom) / 2;
          const selectedGroup =
            this.selectedObjectIds.length === 1 && selectedStates[0]?.kind === 'group'
              ? selectedStates[0]
              : undefined;
          const pivotScreen = selectedGroup
            ? this.renderer.getObjectPivotScreenPoint(selectedGroup)
            : { x: centerScreenX, y: centerScreenY };
          const center = this.screenToComposition(pivotScreen.x, pivotScreen.y);
          const world = this.screenToComposition(x, y);
          const startAngle = Math.atan2(world.y - center.y, world.x - center.x);
          this.beginHistoryTransaction();
          this.interaction = {
            type: 'group',
            mode,
            startX: world.x,
            startY: world.y,
            centerX: center.x,
            centerY: center.y,
            startAngle,
            previousAngle: startAngle,
            accumulatedAngle: 0,
            startDistance: Math.max(1, Math.hypot(world.x - center.x, world.y - center.y)),
            startGroupRotation: this.groupRotationValue,
            startGroupScale: this.groupScaleValue,
            objects: this.captureGroupTransform(),
          };
          workArea.setPointerCapture(e.pointerId);
          return;
        }

        if (handle && selected && !selected.locked) {
          if (
            (handle === 'rotate' && selectedRotationAction?.locked) ||
            (handle !== 'rotate' && selectedScaleAction?.locked)
          ) {
            return;
          }
          if (handle === 'rotate') {
            const current = evaluateScene(this.project, this.time).find((item) => item.id === selected.id);
            if (current) {
              const selectedRotationKeyframe = selectedRotationAction
                ? this.keyframeAtActionTime(selectedRotationAction, this.time)
                : undefined;
              this.beginHistoryTransaction();
              this.interaction = {
                type: 'rotate',
                id: selected.id,
                centerX: current.x + (current.pivotOffsetX ?? 0),
                centerY: current.y + (current.pivotOffsetY ?? 0),
                previousAngle: Math.atan2(
                  y - (this.renderer.viewOffset.y + (current.y + (current.pivotOffsetY ?? 0)) * this.zoom),
                  x - (this.renderer.viewOffset.x + (current.x + (current.pivotOffsetX ?? 0)) * this.zoom),
                ),
                accumulatedAngle: 0,
                rotation: current.rotation,
                ...(selectedRotationAction
                  ? {
                      actionId: selectedRotationAction.id,
                      keyframeId: selectedRotationKeyframe?.id,
                    }
                  : {}),
              };
            }
          } else {
            const signs = this.resizeHandleSigns(handle);
            const current = evaluateScene(this.project, this.time).find((item) => item.id === selected.id);
            if (!current) return;
            this.beginHistoryTransaction();
            this.interaction = {
              type: 'resize',
              id: selected.id,
              handle,
              base: {
                x: current.x,
                y: current.y,
                width: current.width,
                height: current.height,
                rotation: current.rotation,
                scaleX: current.scaleX,
                scaleY: current.scaleY,
              },
              anchorX: (-signs[0] * current.width * Math.abs(current.scaleX)) / 2,
              anchorY: (-signs[1] * current.height * Math.abs(current.scaleY)) / 2,
              ...(selectedPositionAction
                ? {
                    positionTime: this.time,
                    positionKeyframeId: this.keyframeAtTime(selectedPositionAction, this.time)?.id,
                  }
                : {}),
              ...(selectedScaleAction
                ? {
                    scaleActionId: selectedScaleAction.id,
                    scaleKeyframeId: this.keyframeAtActionTime(selectedScaleAction, this.time)?.id,
                  }
                : {}),
            };
          }
          workArea.setPointerCapture(e.pointerId);
          return;
        }

        const picked = this.renderer.pickObject(this.project, this.time, x, y);
        const hit = picked ? this.canvasSelectionTarget(picked) : undefined;
        this.zone.run(() => {
          if (hit) {
            if (e.detail >= 2 && hit.kind === 'group') {
              this.enterGroup(hit.id);
              return;
            }
            if (e.ctrlKey || e.metaKey) {
              const next = new Set(this.selectedObjectIds);
              if (next.has(hit.id)) next.delete(hit.id);
              else next.add(hit.id);
              this.setObjectSelection([...next], hit.id);
              this.selectedActionId = null;
              this.selectedKeyframeId = null;
              this.render();
              this.changeDetector.detectChanges();
              return;
            }
            const wasSelected = this.selectedObjectIds.includes(hit.id);
            const activeAction = this.project.actions.find(
              (action) => action.id === this.selectedActionId && action.target === hit.id,
            );
            const positionAction = this.positionAction(hit.id);
            if (!wasSelected) this.select(hit.id);
            else if (this.selectedObjectIds.length > 1) {
              if (!this.canCollectiveTransform('move')) return;
              this.beginHistoryTransaction();
              const world = this.screenToComposition(x, y);
              this.interaction = {
                type: 'group',
                mode: 'move',
                startX: world.x,
                startY: world.y,
                centerX: 0,
                centerY: 0,
                startAngle: 0,
                previousAngle: 0,
                accumulatedAngle: 0,
                startDistance: 1,
                startGroupRotation: this.groupRotationValue,
                startGroupScale: this.groupScaleValue,
                objects: this.captureGroupTransform(),
              };
              workArea.setPointerCapture(e.pointerId);
              return;
            }
            this.selectedActionId = activeAction?.id ?? positionAction?.id ?? null;
            if (!hit.locked && !positionAction?.locked && !hit.pathTargetId && !hit.textPathTargetId) {
              this.beginHistoryTransaction();
              const world = this.screenToComposition(x, y);
              const hitPivot = pivotWorld(hit);
              this.interaction = {
                type: 'move',
                id: hit.id,
                offsetX: world.x - hitPivot.x,
                offsetY: world.y - hitPivot.y,
                startPointerX: world.x,
                startPointerY: world.y,
                startObjectX: hitPivot.x,
                startObjectY: hitPivot.y,
                ...(positionAction
                  ? {
                      keyframeTime: this.time,
                      keyframeId: this.keyframeAtTime(positionAction, this.time)?.id,
                    }
                  : {}),
              };
              workArea.setPointerCapture(e.pointerId);
            }
          } else {
            this.interaction = {
              type: 'selectionRect',
              startX: x,
              startY: y,
              currentX: x,
              currentY: y,
              initialIds: e.ctrlKey || e.metaKey ? [...this.selectedObjectIds] : [],
              additive: e.ctrlKey || e.metaKey,
            };
            this.renderer.setSelectionMarquee({ left: x, top: y, right: x, bottom: y });
            this.render();
            workArea.setPointerCapture(e.pointerId);
          }
        });
      },
      { signal: this.listenerController.signal },
    );
    workArea.addEventListener(
      'click',
      (event) => {
        if (
          event.button !== 0 ||
          this.drawingTool ||
          this.pointEditing ||
          this.pivotEditing ||
          this.spacePressed
        )
          return;
        const rect = el.getBoundingClientRect();
        const picked = this.renderer.pickObject(
          this.project,
          this.time,
          event.clientX - rect.left,
          event.clientY - rect.top,
        );
        const hit = picked ? this.canvasSelectionTarget(picked) : undefined;
        if (hit)
          this.zone.run(() => {
            this.changeDetector.detectChanges();
          });
      },
      { signal: this.listenerController.signal },
    );
    window.addEventListener(
      'pointermove',
      (e) => {
        const r = el.getBoundingClientRect();
        const x = e.clientX - r.left;
        const y = e.clientY - r.top;
        if (this.pathSelectionTargetId) {
          const hit = this.renderer.pickObject(
            this.project,
            this.time,
            x,
            y,
            (object) =>
              isPathSupport(object) &&
              !pathAssociationWouldCycle(this.project.objects, this.pathSelectionTargetId!, object.id),
          );
          if (this.pathHoverTargetId !== hit?.id) {
            this.pathHoverTargetId = hit?.id ?? null;
            this.renderer.setPathSelectionHoverId(this.pathHoverTargetId);
            this.render();
          }
          return;
        }
        if (this.textPathSelectionTargetId) {
          const targetId = this.textPathSelectionTargetId;
          const hit = this.renderer.pickObject(
            this.project,
            this.time,
            x,
            y,
            (object) =>
              isPathSupport(object) && !pathAssociationWouldCycle(this.project.objects, targetId, object.id),
          );
          if (this.pathHoverTargetId !== hit?.id) {
            this.pathHoverTargetId = hit?.id ?? null;
            this.renderer.setPathSelectionHoverId(this.pathHoverTargetId);
            this.render();
          }
          return;
        }
        if (this.manualGuideDrag) {
          this.zone.run(() => this.updateManualGuideDrag(x, y));
          return;
        }
        if (this.interaction?.type === 'selectionRect') {
          this.interaction.currentX = x;
          this.interaction.currentY = y;
          this.renderer.setSelectionMarquee({
            left: Math.min(this.interaction.startX, x),
            top: Math.min(this.interaction.startY, y),
            right: Math.max(this.interaction.startX, x),
            bottom: Math.max(this.interaction.startY, y),
          });
          this.render();
          return;
        }
        if (this.interaction?.type === 'group') {
          const world = this.screenToComposition(x, y);
          this.applyGroupDrag(this.interaction, world.x, world.y, e.shiftKey, e.altKey);
          return;
        }
        if (this.interaction?.type === 'pan') {
          const interaction = this.interaction;
          this.renderer.setView(
            this.zoom,
            interaction.viewX + x - interaction.pointerX,
            interaction.viewY + y - interaction.pointerY,
          );
          this.render();
          return;
        }
        if (this.shapeDrawing.tool && !this.interaction) {
          this.zone.run(() => {
            this.shapeDrawing.move(
              this.snapCompositionPoint(this.screenToComposition(x, y), e.altKey),
              e.shiftKey,
              this.drawingTool === 'polygon' ? 12 / this.zoom : 0,
            );
            this.updateDrawingPreview();
          });
          return;
        }
        if (!this.interaction) return;
        const interaction = this.interaction;
        const o = this.project.objects.find((object) => object.id === interaction.id);
        if (!o) return;
        if (interaction.type === 'pivot') {
          this.zone.run(() => this.updatePivotFromPointer(x, y, e.altKey));
          return;
        }
        this.zone.run(() => {
          if (interaction.type === 'point') {
            const current = evaluateScene(this.project, this.time).find((item) => item.id === interaction.id);
            const point = current?.geometryPoints?.find((item) => item.id === interaction.pointId);
            if (!point) return;
            const local = worldPointToLocal(
              current!,
              this.snapCompositionPoint(this.screenToComposition(x, y), e.altKey, [interaction.id]),
            );
            const action = interaction.actionId
              ? this.project.actions.find(
                  (item): item is PointAnimationAction =>
                    item.id === interaction.actionId && item.kind === 'point',
                )
              : undefined;
            if (action) {
              const start = Math.min(action.start, this.time);
              const end = Math.max(action.start + action.duration, this.time);
              if (this.reportAnimationConflict({ ...action, start, duration: end - start })) return;
              const keyframe = this.writePositionKeyframe(
                action,
                this.time,
                local.x,
                local.y,
                interaction.keyframeId,
              );
              interaction.keyframeId = keyframe.id;
              this.selectedKeyframeId = keyframe.id;
            } else {
              const base = o.geometryPoints?.find((item) => item.id === interaction.pointId);
              if (base) {
                base.x = local.x;
                base.y = local.y;
              }
            }
          } else if (interaction.type === 'tangent') {
            const current = evaluateScene(this.project, this.time).find((item) => item.id === interaction.id);
            const point = current?.geometryPoints?.find((item) => item.id === interaction.pointId);
            const tangent = point?.[interaction.property];
            if (!current || !point || tangent?.id !== interaction.handleId) return;
            const local = worldPointToLocal(
              current,
              this.snapCompositionPoint(this.screenToComposition(x, y), e.altKey, [interaction.id]),
            );
            const tangentX = local.x - point.x;
            const tangentY = local.y - point.y;
            const action = interaction.actionId
              ? this.project.actions.find(
                  (item): item is PointAnimationAction =>
                    item.id === interaction.actionId && item.kind === 'point',
                )
              : undefined;
            if (action) {
              const isEditingLinkedPartner =
                action.handleId !== interaction.handleId &&
                (point.tangentMode ?? 'aligned') !== 'independent';
              const start = Math.min(action.start, this.time);
              const end = Math.max(action.start + action.duration, this.time);
              if (this.reportAnimationConflict({ ...action, start, duration: end - start })) return;
              const keyframe = this.writePositionKeyframe(
                action,
                this.time,
                isEditingLinkedPartner ? -tangentX : tangentX,
                isEditingLinkedPartner ? -tangentY : tangentY,
                interaction.keyframeId,
              );
              interaction.keyframeId = keyframe.id;
              this.selectedKeyframeId = keyframe.id;
            } else {
              const basePoint = o.geometryPoints?.find((item) => item.id === interaction.pointId);
              const baseTangent = basePoint?.[interaction.property];
              if (!basePoint || baseTangent?.id !== interaction.handleId) return;
              baseTangent.x = tangentX;
              baseTangent.y = tangentY;
              this.applyTangentLink(basePoint, interaction.property);
            }
          } else if (interaction.type === 'move') {
            const world = this.screenToComposition(x, y);
            let nextX = world.x - interaction.offsetX;
            let nextY = world.y - interaction.offsetY;
            const deltaX = world.x - interaction.startPointerX;
            const deltaY = world.y - interaction.startPointerY;
            if (e.shiftKey) {
              if (!interaction.lockedAxis && Math.hypot(deltaX, deltaY) > 2 / this.zoom) {
                interaction.lockedAxis = Math.abs(deltaX) >= Math.abs(deltaY) ? 'x' : 'y';
              }
              if (interaction.lockedAxis === 'x') nextY = interaction.startObjectY;
              else if (interaction.lockedAxis === 'y') nextX = interaction.startObjectX;
            } else interaction.lockedAxis = undefined;
            const snapped = this.snapCompositionPoint({ x: nextX, y: nextY }, e.altKey, [o.id]);
            if (!e.shiftKey || interaction.lockedAxis === 'x') nextX = snapped.x;
            if (!e.shiftKey || interaction.lockedAxis === 'y') nextY = snapped.y;
            const positionAction = this.positionAction(o.id);
            if (positionAction) {
              if (positionAction.locked) return;
              const time = interaction.keyframeTime ?? this.time;
              const start = Math.min(positionAction.start, time);
              const end = Math.max(positionAction.start + positionAction.duration, time);
              if (this.reportAnimationConflict({ ...positionAction, start, duration: end - start })) return;
              this.writeObjectPosition(o.id, nextX, nextY);
              interaction.keyframeId = this.selectedKeyframeId ?? undefined;
              this.selectedActionId = positionAction.id;
            } else {
              this.writeObjectPosition(o.id, nextX, nextY);
            }
          } else if (interaction.type === 'rotate') {
            const world = this.screenToComposition(x, y);
            const angle = Math.atan2(world.y - interaction.centerY, world.x - interaction.centerX);
            let angleStep = angle - interaction.previousAngle;
            if (angleStep > Math.PI) angleStep -= Math.PI * 2;
            else if (angleStep < -Math.PI) angleStep += Math.PI * 2;
            interaction.previousAngle = angle;
            interaction.accumulatedAngle += angleStep;
            const angleDelta = (interaction.accumulatedAngle * 180) / Math.PI;
            const rotation =
              interaction.rotation + (e.shiftKey ? Math.round(angleDelta / 15) * 15 : angleDelta);
            const action = interaction.actionId
              ? this.project.actions.find((item) => item.id === interaction.actionId)
              : undefined;
            if (action && action.kind === 'rotate' && action.keyframes) {
              const start = Math.min(action.start, this.time);
              const end = Math.max(action.start + action.duration, this.time);
              if (this.reportAnimationConflict({ ...action, start, duration: end - start })) return;
              const keyframe = this.writeTweenKeyframe(
                action as TweenAnimationAction & {
                  kind: 'rotate' | 'scale' | 'fade';
                  keyframes: AnimationKeyframe<number[]>[];
                },
                this.time,
                [rotation],
                interaction.keyframeId,
              );
              interaction.keyframeId = keyframe.id;
              this.selectedActionId = action.id;
              this.selectedKeyframeId = keyframe.id;
            } else {
              o.rotation = rotation;
            }
          } else {
            const preview = evaluateScene(this.project, this.time).find((item) => item.id === o.id);
            if (!preview) return;
            const previousWidth = o.width;
            const previousHeight = o.height;
            const snappedPointer = this.snapCompositionPoint(this.screenToComposition(x, y), e.altKey, [
              o.id,
            ]);
            const snappedScreenX = this.renderer.viewOffset.x + snappedPointer.x * this.zoom;
            const snappedScreenY = this.renderer.viewOffset.y + snappedPointer.y * this.zoom;
            this.resizeObject(preview, interaction, snappedScreenX, snappedScreenY, e.shiftKey);
            if (!interaction.scaleActionId && o.geometryPoints) {
              this.scaleLocalGeometry(
                o,
                previousWidth > 1e-8 ? preview.width / previousWidth : 1,
                previousHeight > 1e-8 ? preview.height / previousHeight : 1,
              );
            }
            o.width = preview.width;
            o.height = preview.height;
            const scaleAction = interaction.scaleActionId
              ? this.project.actions.find((item) => item.id === interaction.scaleActionId)
              : undefined;
            if (scaleAction && scaleAction.kind === 'scale' && scaleAction.keyframes) {
              const start = Math.min(scaleAction.start, this.time);
              const end = Math.max(scaleAction.start + scaleAction.duration, this.time);
              if (this.reportAnimationConflict({ ...scaleAction, start, duration: end - start })) return;
              const keyframe = this.writeTweenKeyframe(
                scaleAction as TweenAnimationAction & {
                  kind: 'rotate' | 'scale' | 'fade';
                  keyframes: AnimationKeyframe<number[]>[];
                },
                this.time,
                [preview.scaleX, preview.scaleY],
                interaction.scaleKeyframeId,
              );
              interaction.scaleKeyframeId = keyframe.id;
              this.selectedActionId = scaleAction.id;
              this.selectedKeyframeId = keyframe.id;
            }
            const positionAction = this.positionAction(o.id);
            if (!positionAction?.locked) {
              if (positionAction) {
                const start = Math.min(positionAction.start, interaction.positionTime ?? this.time);
                const end = Math.max(
                  positionAction.start + positionAction.duration,
                  interaction.positionTime ?? this.time,
                );
                if (this.reportAnimationConflict({ ...positionAction, start, duration: end - start })) return;
                const keyframe = this.writePositionKeyframe(
                  positionAction,
                  interaction.positionTime ?? this.time,
                  preview.x,
                  preview.y,
                  interaction.positionKeyframeId,
                );
                interaction.positionKeyframeId = keyframe.id;
                this.selectedKeyframeId = keyframe.id;
                this.selectedActionId = positionAction.id;
              } else {
                o.x = preview.x;
                o.y = preview.y;
              }
            }
          }
          this.changed();
        });
      },
      { signal: this.listenerController.signal },
    );
    const stopInteraction = (event: PointerEvent) => {
      if (this.manualGuideDrag) {
        const rect = el.getBoundingClientRect();
        this.zone.run(() =>
          this.finishManualGuideDrag(
            event.clientX - rect.left,
            event.clientY - rect.top,
            event.type === 'pointercancel',
          ),
        );
        el.style.cursor = this.drawingTool ? 'crosshair' : '';
        return;
      }
      if (!this.interaction) return;
      const completedInteraction = this.interaction;
      const wasPivotEdit = this.interaction.type === 'pivot';
      this.interaction = null;
      el.style.cursor = this.drawingTool
        ? this.spacePressed
          ? 'grab'
          : 'crosshair'
        : this.pointEditing
          ? 'crosshair'
          : this.spacePressed
            ? 'grab'
            : '';
      if (completedInteraction.type === 'selectionRect') {
        const width = Math.abs(completedInteraction.currentX - completedInteraction.startX);
        const height = Math.abs(completedInteraction.currentY - completedInteraction.startY);
        if (width < 3 && height < 3) {
          if (!completedInteraction.additive) this.setObjectSelection([]);
        } else {
          const rect = {
            left: Math.min(completedInteraction.startX, completedInteraction.currentX),
            top: Math.min(completedInteraction.startY, completedInteraction.currentY),
            right: Math.max(completedInteraction.startX, completedInteraction.currentX),
            bottom: Math.max(completedInteraction.startY, completedInteraction.currentY),
          };
          const visible = evaluateScene(this.project, this.time).filter((object) => object.visible);
          const hits = visible
            .filter((object) => {
              const bounds = this.renderer.getObjectScreenBounds(object);
              return (
                bounds.right >= rect.left &&
                bounds.left <= rect.right &&
                bounds.bottom >= rect.top &&
                bounds.top <= rect.bottom
              );
            })
            .map((object) => object.id);
          this.setObjectSelection(
            completedInteraction.additive ? [...completedInteraction.initialIds, ...hits] : hits,
            hits.at(-1),
          );
        }
        this.renderer.setSelectionMarquee(undefined);
        this.render();
        this.changeDetector.detectChanges();
      }
      if (!wasPivotEdit) this.endHistoryTransaction();
      this.activeGuideLines = [];
      this.render();
    };
    window.addEventListener('pointerup', stopInteraction, { signal: this.listenerController.signal });
    window.addEventListener('pointercancel', stopInteraction, { signal: this.listenerController.signal });
  }

  private screenToComposition(x: number, y: number): { x: number; y: number } {
    const offset = this.renderer.viewOffset;
    return { x: (x - offset.x) / this.zoom, y: (y - offset.y) / this.zoom };
  }

  private captureGroupTransform(): GroupTransformSnapshot[] {
    const evaluated = evaluateScene(this.project, this.time);
    return this.selectedTransformObjects.flatMap(({ id }) => {
      const object = evaluated.find((item) => item.id === id);
      if (!object) return [];
      const pivot = pivotWorld(object);
      return [
        {
          id,
          x: object.x,
          y: object.y,
          rotation: object.rotation,
          scaleX: object.scaleX,
          scaleY: object.scaleY,
          pivotX: pivot.x,
          pivotY: pivot.y,
        },
      ];
    });
  }

  private canCollectiveTransform(mode: 'move' | 'rotate' | 'scale' | 'opacity'): boolean {
    const blocked = this.selectedObjects.find((object) => this.objectBlocksCollectiveTransform(object, mode));
    if (!blocked) {
      if (this.animationMessage?.startsWith(this.i18n.translate('errors.lockedTransformPrefix')))
        this.animationMessage = null;
      return true;
    }
    const propertyName = this.i18n.translate(
      mode === 'move'
        ? 'errors.transformPosition'
        : mode === 'scale'
          ? 'errors.transformPositionScale'
          : mode === 'rotate'
            ? 'errors.transformPositionRotation'
            : 'errors.transformOpacity',
    );
    this.animationMessage = this.i18n.translate('errors.lockedTransform', {
      property: propertyName,
      name: blocked.name,
    });
    return false;
  }

  private hasCollectiveLock(mode: 'move' | 'rotate' | 'scale' | 'opacity'): boolean {
    return this.selectedTransformObjects.some((object) => this.objectBlocksCollectiveTransform(object, mode));
  }

  get selectedTransformObjects(): SceneObject[] {
    return this.selectedHierarchyRoots(this.selectedObjectIds);
  }

  private objectBlocksCollectiveTransform(
    object: SceneObject,
    mode: 'move' | 'rotate' | 'scale' | 'opacity',
  ): boolean {
    const requiredKinds: Record<typeof mode, AnimationKind[]> = {
      move: ['move', 'bounce', 'shake'],
      rotate: ['move', 'bounce', 'shake', 'rotate'],
      scale: ['move', 'bounce', 'shake', 'scale', 'pulse'],
      opacity: ['fade'],
    };
    return (
      object.locked ||
      (mode === 'move' && !!object.pathTargetId) ||
      this.project.actions.some(
        (action) =>
          action.target === object.id &&
          action.locked &&
          action.kind !== 'point' &&
          requiredKinds[mode].includes(action.kind),
      )
    );
  }

  private isFillCapable(object: SceneObject): boolean {
    return ['rect', 'circle', 'triangle', 'polygon'].includes(object.kind);
  }

  private isStrokeCapable(object: SceneObject): boolean {
    return ['line', 'arrow', 'polyline', 'bezier', 'rect', 'circle', 'triangle', 'polygon'].includes(
      object.kind,
    );
  }

  private commonNumber(values: readonly number[]): number | null {
    if (values.length === 0 || values.some((value) => Math.abs(value - values[0]!) > 1e-8)) return null;
    return values[0] ?? null;
  }

  private commonString(values: readonly string[]): string | null {
    if (values.length === 0 || values.some((value) => value !== values[0])) return null;
    return values[0] ?? null;
  }

  updateCollectiveProperty(
    property: 'opacity' | 'fillColor' | 'strokeColor' | 'strokeWidth',
    value: number | string,
  ): void {
    if (property === 'opacity') {
      if (typeof value !== 'number' || !Number.isFinite(value) || !this.canCollectiveTransform('opacity'))
        return;
      const opacity = Math.max(0, Math.min(1, value));
      this.beginHistoryTransaction();
      for (const object of this.selectedObjects) {
        const state = evaluateScene(this.project, this.time).find((item) => item.id === object.id);
        const action = this.keyframedActionForProperty(object.id, 'fade');
        if (action?.kind === 'fade' && action.keyframes && state) {
          this.writeTweenKeyframe(action, this.time, [opacity]);
        } else object.opacity = opacity;
      }
      this.changed();
      this.endHistoryTransaction();
      return;
    }
    if (this.selectedObjects.some((object) => object.locked)) return;
    this.beginHistoryTransaction();
    for (const object of this.selectedObjects) {
      if (property === 'fillColor' && this.isFillCapable(object) && typeof value === 'string')
        object.fillColor = value;
      else if (property === 'strokeColor' && this.isStrokeCapable(object) && typeof value === 'string')
        object.strokeColor = value;
      else if (
        property === 'strokeWidth' &&
        this.isStrokeCapable(object) &&
        typeof value === 'number' &&
        Number.isFinite(value)
      )
        object.strokeWidth = Math.max(0, value);
    }
    this.changed();
    this.endHistoryTransaction();
  }

  private applyGroupDrag(
    interaction: Extract<CanvasInteraction, { type: 'group' }>,
    pointerX: number,
    pointerY: number,
    shiftKey = false,
    altKey = false,
  ): void {
    let deltaX = 0;
    let deltaY = 0;
    let angleDelta = 0;
    let scaleFactor = 1;
    if (interaction.mode === 'move') {
      deltaX = pointerX - interaction.startX;
      deltaY = pointerY - interaction.startY;
      if (shiftKey) {
        if (!interaction.lockedAxis && Math.hypot(deltaX, deltaY) > 2 / this.zoom) {
          interaction.lockedAxis = Math.abs(deltaX) >= Math.abs(deltaY) ? 'x' : 'y';
        }
        if (interaction.lockedAxis === 'x') deltaY = 0;
        else if (interaction.lockedAxis === 'y') deltaX = 0;
      } else interaction.lockedAxis = undefined;
      const currentCenter = {
        x: interaction.objects.reduce((sum, object) => sum + object.pivotX, 0) / interaction.objects.length,
        y: interaction.objects.reduce((sum, object) => sum + object.pivotY, 0) / interaction.objects.length,
      };
      const movedCenter = this.snapCompositionPoint(
        { x: currentCenter.x + deltaX, y: currentCenter.y + deltaY },
        altKey,
        interaction.objects.map((object) => object.id),
      );
      if (!shiftKey || interaction.lockedAxis === 'x') deltaX = movedCenter.x - currentCenter.x;
      if (!shiftKey || interaction.lockedAxis === 'y') deltaY = movedCenter.y - currentCenter.y;
    } else if (interaction.mode === 'rotate') {
      const angle = Math.atan2(pointerY - interaction.centerY, pointerX - interaction.centerX);
      let step = angle - interaction.previousAngle;
      if (step > Math.PI) step -= Math.PI * 2;
      else if (step < -Math.PI) step += Math.PI * 2;
      interaction.previousAngle = angle;
      interaction.accumulatedAngle += step;
      const continuousAngle = (interaction.accumulatedAngle * 180) / Math.PI;
      angleDelta = shiftKey ? Math.round(continuousAngle / 15) * 15 : continuousAngle;
      this.groupRotationValue = interaction.startGroupRotation + angleDelta;
    } else {
      const snappedPointer = this.snapCompositionPoint(
        { x: pointerX, y: pointerY },
        altKey,
        interaction.objects.map((object) => object.id),
      );
      scaleFactor = Math.max(
        0.01,
        Math.hypot(snappedPointer.x - interaction.centerX, snappedPointer.y - interaction.centerY) /
          interaction.startDistance,
      );
      this.groupScaleValue = interaction.startGroupScale * scaleFactor;
    }
    this.applyGroupTransform(
      interaction.objects,
      interaction.centerX,
      interaction.centerY,
      deltaX,
      deltaY,
      angleDelta,
      scaleFactor,
    );
    this.changed();
  }

  private applyGroupTransform(
    snapshots: readonly GroupTransformSnapshot[],
    centerX: number,
    centerY: number,
    translateX: number,
    translateY: number,
    angleDegrees: number,
    scaleFactor: number,
  ): void {
    const angleRadians = (angleDegrees * Math.PI) / 180;
    const cosine = Math.cos(angleRadians);
    const sine = Math.sin(angleRadians);
    for (const snapshot of snapshots) {
      const dx = (snapshot.pivotX - centerX) * scaleFactor;
      const dy = (snapshot.pivotY - centerY) * scaleFactor;
      const positionX = centerX + dx * cosine - dy * sine + translateX;
      const positionY = centerY + dx * sine + dy * cosine + translateY;
      this.writeObjectPosition(snapshot.id, positionX, positionY);
      if (angleDegrees !== 0) this.writeObjectRotation(snapshot.id, snapshot.rotation + angleDegrees, true);
      if (scaleFactor !== 1)
        this.writeObjectScale(
          snapshot.id,
          snapshot.scaleX * scaleFactor,
          snapshot.scaleY * scaleFactor,
          true,
        );
    }
  }

  private writeObjectPosition(id: string, pivotX: number, pivotY: number): void {
    const object = this.project.objects.find((item) => item.id === id);
    if (!object) return;
    const parent = object.parentId
      ? this.project.objects.find((item) => item.id === object.parentId)
      : undefined;
    const localPivot = this.parentLocalPoint({ x: pivotX, y: pivotY }, parent);
    const x = localPivot.x - (object.pivotOffsetX ?? 0);
    const y = localPivot.y - (object.pivotOffsetY ?? 0);
    const action = this.positionAction(id);
    if (action) {
      const keyframe = this.writePositionKeyframe(action, this.time, x, y);
      this.selectedActionId = action.id;
      this.selectedKeyframeId = keyframe.id;
    } else {
      object.x = x;
      object.y = y;
    }
  }

  private writeObjectRotation(id: string, rotation: number, ignoreSelectedAction = false): void {
    const object = this.project.objects.find((item) => item.id === id);
    if (!object) return;
    const parent = object.parentId
      ? evaluateScene(this.project, this.time).find((item) => item.id === object.parentId)
      : undefined;
    const localRotation = rotation - (parent?.rotation ?? 0);
    const action = this.keyframedActionForProperty(id, 'rotate', ignoreSelectedAction);
    if (action?.kind === 'rotate' && action.keyframes) {
      const keyframe = this.writeTweenKeyframe(action, this.time, [localRotation]);
      this.selectedActionId = action.id;
      this.selectedKeyframeId = keyframe.id;
    } else object.rotation = localRotation;
  }

  private writeObjectScale(id: string, scaleX: number, scaleY: number, ignoreSelectedAction = false): void {
    const object = this.project.objects.find((item) => item.id === id);
    if (!object) return;
    const parent = object.parentId
      ? evaluateScene(this.project, this.time).find((item) => item.id === object.parentId)
      : undefined;
    const localScaleX = scaleX / (parent?.scaleX ?? 1);
    const localScaleY = scaleY / (parent?.scaleY ?? 1);
    const action = this.keyframedActionForProperty(id, 'scale', ignoreSelectedAction);
    if (action?.kind === 'scale' && action.keyframes) {
      const keyframe = this.writeTweenKeyframe(action, this.time, [localScaleX, localScaleY]);
      this.selectedActionId = action.id;
      this.selectedKeyframeId = keyframe.id;
    } else {
      object.scaleX = localScaleX;
      object.scaleY = localScaleY;
    }
  }

  private applyCollectiveTranslation(dx: number, dy: number): void {
    const snapshots = this.captureGroupTransform();
    for (const snapshot of snapshots)
      this.writeObjectPosition(snapshot.id, snapshot.pivotX + dx, snapshot.pivotY + dy);
    this.changed();
  }

  updateCollectiveTransform(property: 'x' | 'y' | 'rotation' | 'scale', value: number): void {
    if (!Number.isFinite(value) || this.selectedObjectIds.length < 2) return;
    if (property === 'x' || property === 'y') {
      if (!this.canCollectiveTransform('move')) return;
      const bounds = this.currentCollectiveCompositionBounds();
      if (!bounds) return;
      const dx = property === 'x' ? value - (bounds.left + bounds.right) / 2 : 0;
      const dy = property === 'y' ? value - (bounds.top + bounds.bottom) / 2 : 0;
      this.applyCollectiveTranslation(dx, dy);
    } else if (property === 'rotation') {
      if (!this.canCollectiveTransform('rotate')) return;
      const delta = value - this.groupRotationValue;
      if (delta === 0) return;
      this.groupRotationValue = value;
      const bounds = this.currentCollectiveCompositionBounds();
      if (!bounds) return;
      this.applyGroupTransform(
        this.captureGroupTransform(),
        (bounds.left + bounds.right) / 2,
        (bounds.top + bounds.bottom) / 2,
        0,
        0,
        delta,
        1,
      );
      this.changed();
    } else {
      if (!this.canCollectiveTransform('scale') || value <= 0) return;
      const nextFactor = value / 100;
      const ratio = nextFactor / (this.groupScaleValue / 100);
      if (!Number.isFinite(ratio) || ratio <= 0) return;
      this.groupScaleValue = value;
      const bounds = this.currentCollectiveCompositionBounds();
      if (!bounds) return;
      this.applyGroupTransform(
        this.captureGroupTransform(),
        (bounds.left + bounds.right) / 2,
        (bounds.top + bounds.bottom) / 2,
        0,
        0,
        0,
        ratio,
      );
      this.changed();
    }
  }

  private currentCollectiveCompositionBounds():
    { left: number; top: number; right: number; bottom: number } | undefined {
    const ids = new Set(this.selectedTransformObjects.map((object) => object.id));
    const selected = evaluateScene(this.project, this.time).filter((object) => ids.has(object.id));
    const states = selected.some((object) => object.visible)
      ? selected.filter((object) => object.visible)
      : selected;
    if (states.length === 0) return undefined;
    const objectBounds = states.map((object) => this.renderer.getObjectScreenBounds(object));
    const screen = {
      left: Math.min(...objectBounds.map((bounds) => bounds.left)),
      top: Math.min(...objectBounds.map((bounds) => bounds.top)),
      right: Math.max(...objectBounds.map((bounds) => bounds.right)),
      bottom: Math.max(...objectBounds.map((bounds) => bounds.bottom)),
    };
    const first = this.screenToComposition(screen.left, screen.top);
    const second = this.screenToComposition(screen.right, screen.bottom);
    return { left: first.x, top: first.y, right: second.x, bottom: second.y };
  }

  private resizeObject(
    object: SceneObject,
    interaction: Extract<CanvasInteraction, { type: 'resize' }>,
    screenX: number,
    screenY: number,
    preserveRatio: boolean,
  ): void {
    const base = interaction.base;
    const pointer = this.screenToComposition(screenX, screenY);
    const dx = pointer.x - base.x;
    const dy = pointer.y - base.y;
    const radians = (base.rotation * Math.PI) / 180;
    const pointX = dx * Math.cos(radians) + dy * Math.sin(radians);
    const pointY = -dx * Math.sin(radians) + dy * Math.cos(radians);
    const signs = this.resizeHandleSigns(interaction.handle);
    let width =
      signs[0] === 0
        ? base.width * Math.abs(base.scaleX)
        : Math.max(8, Math.abs(pointX - interaction.anchorX));
    let height =
      signs[1] === 0
        ? base.height * Math.abs(base.scaleY)
        : Math.max(8, Math.abs(pointY - interaction.anchorY));
    const baseWidth = base.width * Math.abs(base.scaleX);
    const baseHeight = base.height * Math.abs(base.scaleY);
    const ratio = baseHeight > 1e-8 ? baseWidth / baseHeight : 0;
    if (preserveRatio && baseWidth > 1e-8 && baseHeight > 1e-8) {
      if (signs[0] === 0) width = height * ratio;
      else if (signs[1] === 0) height = width / ratio;
      else if (width / height > ratio) width = height * ratio;
      else height = width / ratio;
    }
    const centerOffsetX = signs[0] === 0 ? 0 : (pointX + interaction.anchorX) / 2;
    const centerOffsetY = signs[1] === 0 ? 0 : (pointY + interaction.anchorY) / 2;
    object.x = base.x + centerOffsetX * Math.cos(radians) - centerOffsetY * Math.sin(radians);
    object.y = base.y + centerOffsetX * Math.sin(radians) + centerOffsetY * Math.cos(radians);
    if (interaction.scaleActionId) {
      object.width = base.width;
      object.height = base.height;
      object.scaleX = Math.sign(base.scaleX || 1) * (width / Math.max(0.001, base.width));
      object.scaleY = Math.sign(base.scaleY || 1) * (height / Math.max(0.001, base.height));
    } else {
      object.width = width / Math.max(0.001, Math.abs(base.scaleX));
      object.height = height / Math.max(0.001, Math.abs(base.scaleY));
    }
  }

  private scaleLocalGeometry(object: SceneObject, scaleX: number, scaleY: number): void {
    for (const point of object.geometryPoints ?? []) {
      point.x *= scaleX;
      point.y *= scaleY;
    }
    for (const action of this.project.actions) {
      if (action.kind !== 'point' || action.target !== object.id) continue;
      for (const keyframe of action.keyframes) {
        keyframe.value = [keyframe.value[0] * scaleX, keyframe.value[1] * scaleY];
      }
    }
  }

  private resizeHandleSigns(handle: Exclude<SelectionHandle, 'rotate'>): [number, number] {
    switch (handle) {
      case 'top-left':
        return [-1, -1];
      case 'top':
        return [0, -1];
      case 'top-right':
        return [1, -1];
      case 'right':
        return [1, 0];
      case 'bottom-right':
        return [1, 1];
      case 'bottom':
        return [0, 1];
      case 'bottom-left':
        return [-1, 1];
      case 'left':
        return [-1, 0];
    }
  }

  private bindTimelineResizer(): void {
    const handle = this.timelineResizerRef.nativeElement;
    handle.addEventListener(
      'pointerdown',
      (event) => {
        event.preventDefault();
        this.resizeStart = { pointerY: event.clientY, height: this.timelineHeight };
        handle.setPointerCapture(event.pointerId);
      },
      { signal: this.listenerController.signal },
    );
    handle.addEventListener(
      'pointermove',
      (event) => {
        if (!this.resizeStart) return;
        const delta = this.resizeStart.pointerY - event.clientY;
        this.zone.run(() => {
          this.setTimelineHeight(this.resizeStart!.height + delta);
        });
      },
      { signal: this.listenerController.signal },
    );
    const stopResizing = () => {
      this.resizeStart = null;
    };
    handle.addEventListener('pointerup', stopResizing, { signal: this.listenerController.signal });
    handle.addEventListener('lostpointercapture', stopResizing, { signal: this.listenerController.signal });
  }

  adjustTimelineHeight(event: KeyboardEvent): void {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    const step = event.key === 'ArrowUp' ? 16 : -16;
    this.setTimelineHeight(this.timelineHeight + step);
  }

  private setTimelineHeight(height: number): void {
    this.timelineHeight = Math.min(this.maximumTimelineHeight, Math.max(this.minimumTimelineHeight, height));
    this.changeDetector.detectChanges();
  }

  private clampTimelineHeight(height: number): number {
    return Math.min(this.maximumTimelineHeight, Math.max(this.minimumTimelineHeight, height));
  }
  select(id: string) {
    if (this.pivotEditing) return;
    if (id !== this.selectedId || this.selectedObjectIds.length > 1) {
      this.setPointEditing(false);
      this.selectedGeometryPointId = null;
    }
    this.selectedObjectIds = id ? [id] : [];
    this.expandSelectedAncestors(this.selectedObjectIds);
    this.selectedActionId = null;
    this.selectedKeyframeId = null;
    this.render();
    this.changeDetector.detectChanges();
  }

  private canvasSelectionTarget(hit: SceneObject): SceneObject | undefined {
    const byId = new Map(this.project.objects.map((object) => [object.id, object]));
    let target = byId.get(hit.id);
    if (!target && hit.id.includes('::')) target = byId.get(hit.id.slice(0, hit.id.indexOf('::')));
    if (!target) return undefined;
    if (this.editingGroupId) {
      const visited = new Set<string>();
      while (target?.parentId && target.parentId !== this.editingGroupId && !visited.has(target.id)) {
        visited.add(target.id);
        target = byId.get(target.parentId);
      }
      return target?.parentId === this.editingGroupId ? target : undefined;
    }
    const visited = new Set<string>();
    while (target?.parentId && !visited.has(target.id)) {
      visited.add(target.id);
      target = byId.get(target.parentId);
    }
    return target;
  }

  selectObjectsFromLayer(request: { id: string; control: boolean; shift: boolean }): void {
    if (this.pivotEditing) return;
    if (this.pathSelectionTargetId) {
      this.associateSelectedObjectToPath(request.id);
      return;
    }
    if (this.textPathSelectionTargetId) {
      this.associateSelectedTextToPath(request.id);
      return;
    }
    const requestedObject = this.project.objects.find((object) => object.id === request.id);
    const ids = this.project.objects.map((object) => object.id);
    const current = new Set(this.selectedObjectIds);
    if (request.shift) {
      const anchor =
        this.layerSelectionAnchorId && ids.includes(this.layerSelectionAnchorId)
          ? this.layerSelectionAnchorId
          : (this.selectedId ?? request.id);
      const start = ids.indexOf(anchor);
      const end = ids.indexOf(request.id);
      if (start >= 0 && end >= 0) {
        const range = ids.slice(Math.min(start, end), Math.max(start, end) + 1);
        this.setObjectSelection(request.control ? [...current, ...range] : range, request.id);
      }
    } else if (request.control) {
      if (current.has(request.id)) current.delete(request.id);
      else current.add(request.id);
      this.setObjectSelection([...current], request.id);
    } else {
      this.setObjectSelection([request.id], request.id);
    }
    this.layerSelectionAnchorId = request.id;
    if (requestedObject?.parentId) {
      this.editingGroupId = requestedObject.parentId;
      this.renderer.setEditingGroup(this.editingGroupId);
      let parent = this.project.objects.find((object) => object.id === requestedObject.parentId);
      while (parent?.kind === 'group') {
        if (!this.expandedGroupIds.includes(parent.id)) this.expandedGroupIds.push(parent.id);
        parent = parent.parentId
          ? this.project.objects.find((object) => object.id === parent?.parentId)
          : undefined;
      }
    }
    this.selectedActionId = null;
    this.selectedKeyframeId = null;
    this.render();
    this.changeDetector.detectChanges();
  }

  private layerSelectionAnchorId: string | null = null;

  toggleGroupExpansion(id: string): void {
    this.expandedGroupIds = this.expandedGroupIds.includes(id)
      ? this.expandedGroupIds.filter((expandedId) => expandedId !== id)
      : [...this.expandedGroupIds, id];
    this.changeDetector.detectChanges();
  }

  enterGroup(id: string): void {
    const group = this.project.objects.find((object) => object.id === id && object.kind === 'group');
    if (!group) return;
    if (group.clipContent) {
      this.enterAnimatedClip(group);
      return;
    }
    this.editingGroupId = group.id;
    if (!this.expandedGroupIds.includes(group.id)) this.expandedGroupIds.push(group.id);
    this.setObjectSelection([]);
    this.selectedActionId = null;
    this.selectedKeyframeId = null;
    this.renderer.setEditingGroup(group.id);
    this.render();
    this.changeDetector.detectChanges();
  }

  private enterAnimatedClip(group: SceneObject): void {
    if (!group.clipContent || this.clipEditingContext) return;
    const mainProjectSnapshot = this.serializeProject();
    this.clipEditingContext = { clipId: group.id, mainProjectSnapshot, mainTime: this.time };
    this.editingClipId = group.id;
    this.project = {
      version: 5,
      name: group.name,
      width: group.clipContent.width,
      height: group.clipContent.height,
      fps: this.project.fps,
      duration: group.clipContent.duration,
      backgroundColor: this.project.backgroundColor ?? null,
      objects: structuredClone(group.clipContent.objects),
      actions: structuredClone(group.clipContent.actions),
    };
    this.time = 0;
    this.playing = false;
    this.editingGroupId = null;
    this.selectedObjectIds = [];
    this.selectedActionId = null;
    this.selectedKeyframeId = null;
    this.historySnapshot = mainProjectSnapshot;
    this.historySelectionSnapshot = [];
    this.renderer.setEditingGroup(null);
    this.fit();
    this.render();
    this.changeDetector.detectChanges();
  }

  exitAnimatedClip(): void {
    const context = this.clipEditingContext;
    if (!context) return;
    const snapshot = this.serializeProject();
    this.project = JSON.parse(snapshot) as Project;
    this.clipEditingContext = null;
    this.editingClipId = null;
    this.time = Math.min(context.mainTime, this.project.duration);
    this.playing = false;
    this.editingGroupId = null;
    this.selectedObjectIds = [context.clipId];
    this.selectedActionId = null;
    this.selectedKeyframeId = null;
    this.historySnapshot = snapshot;
    this.historySelectionSnapshot = [...this.selectedObjectIds];
    this.renderer.setEditingGroup(null);
    this.fit();
    this.render();
    this.changeDetector.detectChanges();
  }

  setEditingGroup(id: string | null): void {
    if (id && !this.project.objects.some((object) => object.id === id && object.kind === 'group')) return;
    this.editingGroupId = id;
    this.renderer.setEditingGroup(id);
    this.render();
    this.changeDetector.detectChanges();
  }

  renameSelectedGroup(): void {
    const group = this.selected;
    if (!group || group.kind !== 'group') return;
    const value = window.prompt(this.i18n.translate('project.groupName'), group.name);
    if (value === null || !value.trim()) return;
    group.name = value.trim();
    this.changed();
  }

  handleLayerContextAction(action: 'group' | 'dissolve' | 'remove-from-group' | 'create-clip'): void {
    if (action === 'group') this.groupSelectedObjects();
    else if (action === 'dissolve') this.dissolveSelectedGroup();
    else if (action === 'remove-from-group') this.removeSelectedFromGroup();
    else this.createAnimatedClipFromSelection();
  }

  createAnimatedClipFromSelection(): void {
    if (this.selectedObjectIds.length > 1) this.groupSelectedObjects();
    const selected = this.selected;
    if (!selected || selected.kind !== 'group' || selected.clipContent) {
      this.animationMessage = this.i18n.translate('clips.createRequiresGroup');
      this.changeDetector.detectChanges();
      return;
    }
    try {
      this.beginHistoryTransaction();
      this.project = createAnimatedClipFromGroup(this.project, selected.id).project;
      this.animationMessage = null;
      this.changed();
      this.endHistoryTransaction();
    } catch (error) {
      this.cancelHistoryTransaction();
      this.animationMessage = this.i18n.translate(
        error instanceof Error && /external|outside this group/i.test(error.message)
          ? 'clips.externalDependency'
          : 'clips.createFailed',
      );
      this.changeDetector.detectChanges();
    }
  }

  changeAnimatedClipDuration(duration: number): void {
    const clip = this.selected;
    if (!clip?.clipContent) return;
    try {
      this.beginHistoryTransaction();
      clip.clipContent = updateAnimatedClipDuration(clip.clipContent, duration);
      this.changed();
      this.endHistoryTransaction();
    } catch {
      this.cancelHistoryTransaction();
      this.animationMessage = this.i18n.translate('clips.durationFailed');
      this.changeDetector.detectChanges();
    }
  }

  async importAnimatedClip(): Promise<boolean> {
    if (this.editingClipId) return false;
    this.animationMessage = null;
    try {
      const file = await this.projectFiles.openAnimatedClipFile();
      if (!file) return false;
      const source = parseAnimatedClipFile(JSON.parse(file.json) as unknown).clip;
      const clipContent = remapAnimatedClipIds(source);
      await this.renderer.prepareImages({
        version: 5,
        name: source.name,
        width: source.width,
        height: source.height,
        fps: this.project.fps,
        duration: source.duration,
        backgroundColor: null,
        objects: clipContent.objects,
        actions: clipContent.actions,
      });
      const siblingObjects = this.project.objects.filter((object) => !object.parentId);
      const nextStackOrder =
        siblingObjects.reduce((maximum, object) => Math.max(maximum, object.stackOrder ?? -1), -1) + 1;
      const imported: SceneObject = {
        id: crypto.randomUUID(),
        name: this.uniqueImportedClipName(source.name),
        kind: 'group',
        x: this.project.width / 2,
        y: this.project.height / 2,
        width: source.width,
        height: source.height,
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
        pivotX: 50,
        pivotY: 50,
        pivotLocked: true,
        opacity: 1,
        color: '#ffffff',
        text: '',
        visible: true,
        locked: false,
        zIndex: nextStackOrder,
        stackOrder: nextStackOrder,
        clipContent: { ...clipContent, name: source.name },
      };
      this.beginHistoryTransaction();
      this.project.objects.push(imported);
      this.setObjectSelection([imported.id], imported.id);
      this.changed();
      this.endHistoryTransaction();
      return true;
    } catch {
      this.animationMessage = this.i18n.translate('clips.importFailed');
      this.changeDetector.detectChanges();
      return false;
    }
  }

  async exportCompositionAsAnimatedClip(): Promise<boolean> {
    try {
      const content = createAnimatedClipContentFromProject(this.project);
      return await this.saveAnimatedClipContent(content, `${this.project.name}.laeclip`);
    } catch {
      this.showClipExportFailure();
      return false;
    }
  }

  toggleClipLibrary(): void {
    this.clipLibraryVisible = !this.clipLibraryVisible;
    localStorage.setItem('lae.clip-library.visible', String(this.clipLibraryVisible));
    if (this.clipLibraryVisible) void this.clipLibrary.refresh();
  }
  get librarySelectionName(): string {
    const selected = this.selectedObjectIds
      .map((id) => this.project.objects.find((object) => object.id === id))
      .filter((object): object is SceneObject => !!object);
    if (selected.length === 1) return selected[0].clipContent?.name || selected[0].name;
    return selected.length > 1 ? `${this.project.name} selection` : this.project.name;
  }
  async chooseClipLibraryFolder(): Promise<void> {
    try {
      await this.clipLibrary.chooseStorageFolder();
    } catch {
      this.animationMessage = this.i18n.translate('library.storageUnavailable');
    }
  }
  async openClipLibraryFolder(): Promise<void> {
    try {
      await this.clipLibrary.openStorageFolder();
    } catch {
      this.animationMessage = this.i18n.translate('library.storageUnavailable');
    }
  }
  setClipLibraryWidth(width: number): void {
    this.clipLibraryWidth = Math.max(220, Math.min(480, width));
    localStorage.setItem('lae.clip-library.width', String(this.clipLibraryWidth));
  }
  allowLibraryDrop(event: DragEvent): void {
    if (event.dataTransfer?.types.includes('application/x-lae-clip-library-id')) event.preventDefault();
  }

  dropLibraryClip(event: DragEvent): void {
    const id = event.dataTransfer?.getData('application/x-lae-clip-library-id');
    if (!id) return;
    event.preventDefault();
    void this.insertLibraryClip(id);
  }

  async addCompositionToClipLibrary(name?: string): Promise<void> {
    try {
      const content = createAnimatedClipContentFromProject(this.project);
      const entry = await this.clipLibrary.addClip(content, name?.trim() || content.name, null);
      await this.generateLibraryThumbnail(entry.id);
    } catch {
      this.animationMessage = this.i18n.translate('library.saveFailed');
    }
  }

  async addSelectionToClipLibrary(name?: string): Promise<void> {
    try {
      const selected = this.selectedObjectIds
        .map((id) => this.project.objects.find((object) => object.id === id))
        .filter((object): object is SceneObject => !!object);
      const content =
        selected.length === 1 && selected[0].clipContent
          ? structuredClone(selected[0].clipContent)
          : createAnimatedClipContentFromProject(
              this.project,
              selected.map((object) => object.id),
              selected.length === 1 ? selected[0].name : `${this.project.name} selection`,
            );
      const entry = await this.clipLibrary.addClip(content, name?.trim() || content.name, null);
      await this.generateLibraryThumbnail(entry.id);
    } catch {
      this.animationMessage = this.i18n.translate('library.saveFailed');
    }
  }

  async importClipToLibrary(): Promise<void> {
    const file = await this.projectFiles.openAnimatedClipFile();
    if (!file) return;
    try {
      const content = parseAnimatedClipFile(JSON.parse(file.json) as unknown).clip;
      const filenameName = file.fileName
        .replace(/^.*[\\/]/u, '')
        .replace(/\.laeclip$/iu, '')
        .trim();
      const entry = await this.clipLibrary.addClip(content, filenameName || content.name, null);
      await this.generateLibraryThumbnail(entry.id);
    } catch {
      this.animationMessage = this.i18n.translate('library.importFailed');
    }
  }

  async insertLibraryClip(id: string): Promise<void> {
    try {
      const entry = this.clipLibrary.snapshot().clips.find((item) => item.id === id);
      if (!entry) throw new Error('library.clip-missing');
      const content = { ...(await this.clipLibrary.readClip(id)), name: entry.name };
      const source = remapAnimatedClipIds(content);
      await this.renderer.prepareImages({
        version: 5,
        name: source.name,
        width: source.width,
        height: source.height,
        fps: this.project.fps,
        duration: source.duration,
        backgroundColor: null,
        objects: source.objects,
        actions: source.actions,
      });
      const stackOrder =
        this.project.objects
          .filter((object) => !object.parentId)
          .reduce((max, object) => Math.max(max, object.stackOrder ?? -1), -1) + 1;
      const clip: SceneObject = {
        id: crypto.randomUUID(),
        name: this.uniqueImportedClipName(source.name),
        kind: 'group',
        x: this.project.width / 2,
        y: this.project.height / 2,
        width: source.width,
        height: source.height,
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
        pivotX: 50,
        pivotY: 50,
        pivotLocked: true,
        opacity: 1,
        color: '#ffffff',
        text: '',
        visible: true,
        locked: false,
        zIndex: stackOrder,
        stackOrder,
        clipContent: source,
      };
      this.beginHistoryTransaction();
      this.project.objects.push(clip);
      this.setObjectSelection([clip.id], clip.id);
      this.changed();
      this.endHistoryTransaction();
    } catch {
      this.animationMessage = this.i18n.translate('clips.importFailed');
    }
  }
  async exportLibraryClip(id: string): Promise<boolean> {
    try {
      const entry = this.clipLibrary.snapshot().clips.find((item) => item.id === id);
      if (!entry) throw new Error('library.clip-missing');
      const content = { ...(await this.clipLibrary.readClip(id)), name: entry.name };
      return await this.saveAnimatedClipContent(content, `${content.name}.laeclip`);
    } catch {
      this.showClipExportFailure();
      return false;
    }
  }

  async getMcpClipLibrary(query?: string, folderId?: string | null): Promise<unknown> {
    const snapshot = await this.clipLibrary.refresh();
    const folded = query?.toLocaleLowerCase();
    return {
      ...snapshot,
      clips: snapshot.clips.filter(
        (clip) =>
          (folderId === undefined || clip.folderId === folderId) &&
          (!folded || clip.name.toLocaleLowerCase().includes(folded)),
      ),
    };
  }
  async getMcpLibraryClipProperties(id: string): Promise<unknown> {
    const snapshot = await this.clipLibrary.refresh();
    const entry = snapshot.clips.find((clip) => clip.id === id);
    if (!entry) throw new Error('library.clip-missing');
    const content = await this.clipLibrary.readClip(id);
    return {
      ...entry,
      width: content.width,
      height: content.height,
      objectCount: content.objects.length,
      animationCount: content.actions.length,
      sizeBytes: new TextEncoder().encode(serializeAnimatedClipFile(content)).byteLength,
      folderPath: this.clipLibrary.folderPath(entry.folderId),
    };
  }
  async addMcpCompositionToClipLibrary(): Promise<unknown> {
    const content = createAnimatedClipContentFromProject(this.project);
    const entry = await this.clipLibrary.addClip(content, content.name, null);
    await this.generateLibraryThumbnail(entry.id);
    return entry;
  }
  async addMcpSelectionToClipLibrary(objectIds = this.selectedObjectIds): Promise<unknown> {
    const selected = objectIds
      .map((id) => this.project.objects.find((object) => object.id === id))
      .filter((object): object is SceneObject => !!object);
    const content =
      selected.length === 1 && selected[0].clipContent
        ? structuredClone(selected[0].clipContent)
        : createAnimatedClipContentFromProject(
            this.project,
            selected.map((object) => object.id),
            selected.length === 1 ? selected[0].name : `${this.project.name} selection`,
          );
    const entry = await this.clipLibrary.addClip(content, content.name, null);
    await this.generateLibraryThumbnail(entry.id);
    return entry;
  }
  async insertMcpLibraryClip(id: string): Promise<unknown> {
    await this.insertLibraryClip(id);
    return { inserted: id };
  }
  async renameMcpLibraryClip(id: string, name: string): Promise<unknown> {
    await this.clipLibrary.renameClip(id, name);
    return { renamed: id, name };
  }
  async duplicateMcpLibraryClip(id: string): Promise<unknown> {
    const entry = await this.clipLibrary.duplicateClip(id, this.i18n.translate('library.copySuffix'));
    if (!this.clipLibrary.thumbnails()[entry.id]) await this.generateLibraryThumbnail(entry.id);
    return entry;
  }
  async moveMcpLibraryClip(id: string, folderId: string | null): Promise<unknown> {
    await this.clipLibrary.moveClip(id, folderId);
    return { moved: id, folderId };
  }
  async deleteMcpLibraryClip(id: string): Promise<unknown> {
    await this.clipLibrary.deleteClip(id);
    return { deleted: id };
  }
  async exportMcpLibraryClip(id: string): Promise<unknown> {
    return { exported: await this.exportLibraryClip(id) };
  }
  async createMcpLibraryFolder(name: string, parentId: string | null = null): Promise<unknown> {
    return this.clipLibrary.createFolder(name, parentId);
  }
  async renameMcpLibraryFolder(id: string, name: string): Promise<unknown> {
    await this.clipLibrary.renameFolder(id, name);
    return { renamed: id, name };
  }
  async moveMcpLibraryFolder(id: string, parentId: string | null): Promise<unknown> {
    await this.clipLibrary.moveFolder(id, parentId);
    return { moved: id, parentId };
  }
  async deleteMcpLibraryFolder(id: string): Promise<unknown> {
    return this.clipLibrary.deleteFolder(id);
  }

  async generateLibraryThumbnail(id: string): Promise<void> {
    this.clipLibrary.setThumbnailState(id, 'generating');
    try {
      const content = await this.clipLibrary.readClip(id);
      const thumbnail = await this.clipLibraryRenderer.renderThumbnail(id, content);
      await this.clipLibrary.writeThumbnail(id, thumbnail);
    } catch (error) {
      this.clipLibrary.setThumbnailState(id, 'error');
      throw new Error(this.i18n.translate('library.thumbnailFailed'), { cause: error });
    }
  }

  async exportSelectionAsAnimatedClip(objectIds = this.selectedObjectIds): Promise<boolean> {
    try {
      const selected = objectIds
        .map((id) => this.project.objects.find((object) => object.id === id))
        .filter((object): object is SceneObject => !!object);
      if (selected.length === 1 && selected[0].clipContent) {
        return await this.saveAnimatedClipContent(selected[0].clipContent, `${selected[0].name}.laeclip`);
      }
      const content = createAnimatedClipContentFromProject(
        this.project,
        selected.map((object) => object.id),
        selected.length === 1 ? selected[0].name : `${this.project.name} selection`,
      );
      return await this.saveAnimatedClipContent(content, `${content.name}.laeclip`);
    } catch {
      this.showClipExportFailure();
      return false;
    }
  }

  async exportAnimatedClip(clipId = this.selectedId): Promise<boolean> {
    const clip = this.project.objects.find((object) => object.id === clipId && object.clipContent);
    if (!clip?.clipContent) {
      this.showClipExportFailure();
      return false;
    }
    return this.saveAnimatedClipContent(clip.clipContent, `${clip.name}.laeclip`);
  }

  private async saveAnimatedClipContent(content: AnimatedClipContent, fileName: string): Promise<boolean> {
    try {
      const result = await this.projectFiles.saveAnimatedClipFile(
        serializeAnimatedClipFile(content),
        fileName,
      );
      if (result.status === 'saved' || result.status === 'download-requested') {
        this.animationMessage = this.i18n.translate('clips.exported');
        this.changeDetector.detectChanges();
        return true;
      }
      return false;
    } catch {
      this.animationMessage = this.i18n.translate('clips.exportFailed');
      this.changeDetector.detectChanges();
      return false;
    }
  }

  private showClipExportFailure(): void {
    this.animationMessage = this.i18n.translate('clips.exportFailed');
    this.changeDetector.detectChanges();
  }

  private uniqueImportedClipName(name: string): string {
    const existing = new Set(this.project.objects.map((object) => object.name));
    if (!existing.has(name)) return name;
    let index = 2;
    while (existing.has(`${name} ${index}`)) index += 1;
    return `${name} ${index}`;
  }

  moveMemberIntoGroup(request: { id: string; parentId: string }): void {
    const source = this.project.objects.find((object) => object.id === request.id);
    const target = this.project.objects.find((object) => object.id === request.parentId);
    if (!source || !target || target.kind !== 'group' || source.id === target.id) return;
    if (source.kind === 'group' && this.descendantIds(source.id).includes(target.id)) {
      this.animationMessage = this.i18n.translate('errors.nestedGroup');
      this.changeDetector.detectChanges();
      return;
    }
    const destinationNeutral =
      target.rotation === 0 &&
      target.scaleX === 1 &&
      target.scaleY === 1 &&
      target.opacity === 1 &&
      target.visible &&
      (target.lifetimeStart ?? 0) === 0 &&
      target.lifetimeEndLinked !== false &&
      (target.pivotX ?? 50) === 50 &&
      (target.pivotY ?? 50) === 50 &&
      !(target.pivotOffsetX || target.pivotOffsetY) &&
      !this.project.actions.some((action) => action.target === target.id);
    if (!destinationNeutral || (source.parentId ?? null) !== (target.parentId ?? null)) {
      this.animationMessage = this.i18n.translate('errors.reparentWouldChange');
      this.changeDetector.detectChanges();
      return;
    }
    const projectedParentChange = this.project.objects.map((object) =>
      object.id === source.id ? { ...object, parentId: target.id } : object,
    );
    if (
      projectedParentChange.some(
        (object) =>
          (object.pathTargetId || object.textPathTargetId) &&
          pathAssociationWouldCycle(
            projectedParentChange,
            object.id,
            object.pathTargetId ?? object.textPathTargetId!,
          ),
      )
    ) {
      this.animationMessage = this.i18n.translate('errors.pathCycle');
      this.changeDetector.detectChanges();
      return;
    }
    this.beginHistoryTransaction();
    source.parentId = target.id;
    source.x -= target.x;
    source.y -= target.y;
    for (const action of this.project.actions) {
      if (action.target !== source.id || action.kind !== 'move') continue;
      action.keyframes = action.keyframes.map((keyframe) => ({
        ...keyframe,
        value: [keyframe.value[0] - target.x, keyframe.value[1] - target.y],
      }));
    }
    this.expandedGroupIds = [...new Set([...this.expandedGroupIds, target.id])];
    this.animationMessage = null;
    this.changed();
    this.endHistoryTransaction();
  }

  removeSelectedFromGroup(): void {
    const object = this.selected;
    const group = object?.parentId
      ? this.project.objects.find((item) => item.id === object.parentId)
      : undefined;
    if (!object || group?.kind !== 'group') return;
    const groupIsNeutral =
      group.rotation === 0 &&
      group.scaleX === 1 &&
      group.scaleY === 1 &&
      group.opacity === 1 &&
      group.visible &&
      (group.lifetimeStart ?? 0) === 0 &&
      group.lifetimeEndLinked !== false &&
      (group.pivotX ?? 50) === 50 &&
      (group.pivotY ?? 50) === 50 &&
      !(group.pivotOffsetX || group.pivotOffsetY) &&
      !this.project.actions.some((action) => action.target === group.id);
    if (!groupIsNeutral) {
      this.animationMessage = this.i18n.translate('errors.removedFromGroup');
      this.changeDetector.detectChanges();
      return;
    }
    this.beginHistoryTransaction();
    object.parentId = group.parentId ?? null;
    object.x += group.x;
    object.y += group.y;
    for (const action of this.project.actions) {
      if (action.target !== object.id || action.kind !== 'move') continue;
      action.keyframes = action.keyframes.map((keyframe) => ({
        ...keyframe,
        value: [keyframe.value[0] + group.x, keyframe.value[1] + group.y],
      }));
    }
    this.editingGroupId = group.parentId ?? null;
    this.renderer.setEditingGroup(this.editingGroupId);
    this.expandedGroupIds = group.parentId
      ? [...new Set([...this.expandedGroupIds, group.parentId])]
      : this.expandedGroupIds;
    this.setObjectSelection([object.id], object.id);
    this.animationMessage = null;
    this.changed();
    this.endHistoryTransaction();
  }

  private setObjectSelection(ids: readonly string[], leadId?: string): void {
    const available = new Set(this.project.objects.map((object) => object.id));
    const unique = [...new Set(ids)].filter((id) => available.has(id));
    if (leadId && unique.includes(leadId)) {
      const index = unique.indexOf(leadId);
      unique.push(...unique.splice(index, 1));
    }
    if (
      this.keyboardNudgeCode &&
      (unique.length !== this.selectedObjectIds.length ||
        unique.some((id, index) => id !== this.selectedObjectIds[index]))
    )
      this.finishKeyboardNudge();
    this.selectedObjectIds = unique;
    this.expandSelectedAncestors(unique);
    this.groupRotationValue = 0;
    this.groupScaleValue = 100;
    if (!this.transactionSnapshot) this.historySelectionSnapshot = [...this.selectedObjectIds];
    this.setPointEditing(false);
    this.selectedGeometryPointId = null;
  }

  private expandSelectedAncestors(ids: readonly string[]): void {
    const byId = new Map(this.project.objects.map((object) => [object.id, object]));
    const expanded = new Set(this.expandedGroupIds);
    for (const id of ids) {
      const visited = new Set<string>();
      let current = byId.get(id);
      while (current?.parentId && !visited.has(current.id)) {
        visited.add(current.id);
        const parent = byId.get(current.parentId);
        if (parent?.kind !== 'group') break;
        expanded.add(parent.id);
        current = parent;
      }
    }
    this.expandedGroupIds = [...expanded];
  }
  selectAnimation(actionId: string): void {
    if (this.pivotEditing) return;
    const action = this.project.actions.find((item) => item.id === actionId);
    if (!action) return;
    const targetObject = this.project.objects.find((object) => object.id === action.target);
    if (targetObject?.parentId) {
      this.editingGroupId = targetObject.parentId;
      this.renderer.setEditingGroup(this.editingGroupId);
    }
    this.selectedId = action.target;
    if (action.kind === 'point') {
      this.shapeDrawing.deactivate();
      this.updateDrawingPreview();
      this.selectedGeometryPointId = action.pointId;
      this.setPointEditing(true);
    } else {
      this.setPointEditing(false);
      this.selectedGeometryPointId = null;
    }
    this.selectedActionId = action.id;
    this.selectedKeyframeId = null;
    this.render();
    this.changeDetector.detectChanges();
  }

  selectTimelineAnimation(objectId: string, actionId: string): void {
    if (this.pivotEditing) return;
    const action = this.project.actions.find((item) => item.id === actionId && item.target === objectId);
    if (!action) return;
    this.selectAnimation(action.id);
  }

  togglePivotEditing(): void {
    if (this.pointEditing) {
      this.setPointEditing(false);
      this.selectedGeometryPointId = null;
    }
    if (this.pivotEditing) {
      this.finishPivotEditing();
      return;
    }
    if (!this.selected) return;
    const hasTransformAnimation = this.selectedActions.some((action) =>
      ['rotate', 'scale', 'pulse'].includes(action.kind),
    );
    if (hasTransformAnimation) {
      this.pivotConfirmationOpen = true;
      this.changeDetector.detectChanges();
      return;
    }
    this.startPivotEditing();
  }

  togglePointEditing(): void {
    const object = this.selected;
    if (
      !object ||
      (object.kind !== 'line' &&
        object.kind !== 'arrow' &&
        object.kind !== 'polyline' &&
        object.kind !== 'bezier' &&
        object.kind !== 'polygon' &&
        object.kind !== 'triangle') ||
      this.pivotEditing
    )
      return;
    this.setPointEditing(!this.pointEditing);
    this.canvasRef.nativeElement.style.cursor = this.pointEditing ? 'crosshair' : '';
    if (this.pointEditing) {
      this.shapeDrawing.deactivate();
      this.updateDrawingPreview();
    }
    this.selectedGeometryPointId = this.pointEditing ? (object.geometryPoints?.[0]?.id ?? null) : null;
    this.pointContextMenu = null;
    this.pointEditMessage = '';
    this.render();
    this.changeDetector.detectChanges();
  }

  finishPointEditing(): void {
    this.setPointEditing(false);
    this.canvasRef.nativeElement.style.cursor = '';
    this.selectedGeometryPointId = null;
    this.render();
    this.changeDetector.detectChanges();
  }

  selectGeometryPoint(pointId: string): void {
    if (!this.pointEditing || !this.selected?.geometryPoints?.some((point) => point.id === pointId)) return;
    this.selectedGeometryPointId = pointId;
    const action = this.pointAnimationFor(this.selected.id, pointId, 'position');
    this.selectedActionId = action?.id ?? null;
    this.selectedKeyframeId = action ? (this.keyframeAtTime(action, this.time)?.id ?? null) : null;
    this.render();
    this.changeDetector.detectChanges();
  }

  addPointAnimation(
    request: { property: 'position' | 'incomingTangent' | 'outgoingTangent'; handleId?: string } = {
      property: 'position',
    },
  ): void {
    const object = this.evaluatedSelected;
    const point = object?.geometryPoints?.find((item) => item.id === this.selectedGeometryPointId);
    if (!object || !point || this.selected?.locked) return;
    const property = request.property;
    const tangent = property === 'position' ? undefined : point[property];
    if (property !== 'position' && (!tangent || tangent.id !== request.handleId)) return;
    if (property !== 'position' && !this.canAddTangentAnimation(object.id, point, property, tangent!.id))
      return;
    if (property === 'position' && this.pointAnimationFor(object.id, point.id, 'position')) return;
    const duration = Math.min(1, this.project.duration);
    const start = Math.max(0, Math.min(this.time, this.project.duration - duration));
    const value: [number, number] = property === 'position' ? [point.x, point.y] : [tangent!.x, tangent!.y];
    const action: PointAnimationAction = {
      id: crypto.randomUUID(),
      target: object.id,
      pointId: point.id,
      property,
      ...(tangent ? { handleId: tangent.id } : {}),
      kind: 'point',
      start,
      duration,
      locked: false,
      keyframes: createAnimationKeyframePair(start, start + duration, value, value),
    };
    if (this.reportAnimationConflict(action)) return;
    this.project.actions.push(action);
    this.selectedActionId = action.id;
    this.selectedKeyframeId = action.keyframes[0]?.id ?? null;
    this.changed();
  }

  insertGeometryPoint(): void {
    const object = this.selected;
    const segment = this.pointContextMenu?.segment;
    if (
      !object ||
      (object.kind !== 'polyline' && object.kind !== 'bezier' && object.kind !== 'polygon') ||
      !segment ||
      object.locked
    )
      return;
    const evaluated = this.evaluatedSelected;
    const start = evaluated?.geometryPoints?.find((point) => point.id === segment.startPointId);
    const end = evaluated?.geometryPoints?.find((point) => point.id === segment.endPointId);
    const insertionIndex =
      object.kind === 'polygon' &&
      object.geometryPoints?.at(-1)?.id === segment.startPointId &&
      object.geometryPoints[0]?.id === segment.endPointId
        ? (object.geometryPoints.length ?? 0)
        : (object.geometryPoints?.findIndex((point) => point.id === segment.endPointId) ?? -1);
    if (!start || !end || insertionIndex < 1) return;
    if (object.kind === 'bezier') {
      const startBase = object.geometryPoints?.find((point) => point.id === start.id);
      const endBase = object.geometryPoints?.find((point) => point.id === end.id);
      const affectedPointIds = new Set([start.id, end.id]);
      const affectedHandleIds = new Set(
        [start.outgoingTangent?.id, end.incomingTangent?.id].filter((id): id is string => !!id),
      );
      if (
        this.project.actions.some(
          (action) =>
            action.kind === 'point' &&
            action.target === object.id &&
            ((affectedPointIds.has(action.pointId) && (action.property ?? 'position') === 'position') ||
              (action.handleId !== undefined && affectedHandleIds.has(action.handleId))),
        )
      ) {
        this.pointEditMessage = this.i18n.translate('errors.insertAnimatedPoint');
        this.pointContextMenu = null;
        this.changed();
        return;
      }
      if (!startBase || !endBase) return;
      const t = Math.max(0, Math.min(1, segment.progress));
      const p0 = { x: startBase.x, y: startBase.y };
      const p1 = {
        x: startBase.x + (startBase.outgoingTangent?.x ?? 0),
        y: startBase.y + (startBase.outgoingTangent?.y ?? 0),
      };
      const p3 = { x: endBase.x, y: endBase.y };
      const p2 = {
        x: endBase.x + (endBase.incomingTangent?.x ?? 0),
        y: endBase.y + (endBase.incomingTangent?.y ?? 0),
      };
      const q0 = lerpPoint(p0, p1, t);
      const q1 = lerpPoint(p1, p2, t);
      const q2 = lerpPoint(p2, p3, t);
      const r0 = lerpPoint(q0, q1, t);
      const r1 = lerpPoint(q1, q2, t);
      const inserted = lerpPoint(r0, r1, t);
      const newPoint = {
        id: crypto.randomUUID(),
        x: inserted.x,
        y: inserted.y,
        incomingTangent: { id: crypto.randomUUID(), x: r0.x - inserted.x, y: r0.y - inserted.y },
        outgoingTangent: { id: crypto.randomUUID(), x: r1.x - inserted.x, y: r1.y - inserted.y },
        tangentMode: 'aligned' as const,
      };
      this.beginHistoryTransaction();
      startBase.outgoingTangent = {
        ...startBase.outgoingTangent!,
        x: q0.x - p0.x,
        y: q0.y - p0.y,
      };
      endBase.incomingTangent = { ...endBase.incomingTangent!, x: q2.x - p3.x, y: q2.y - p3.y };
      object.geometryPoints!.splice(insertionIndex, 0, newPoint);
      this.selectedGeometryPointId = newPoint.id;
      this.selectedActionId = null;
      this.selectedKeyframeId = null;
      this.pointContextMenu = null;
      this.pointEditMessage = '';
      this.changed();
      this.endHistoryTransaction();
      return;
    }
    const point = {
      id: crypto.randomUUID(),
      x: start.x + (end.x - start.x) * segment.progress,
      y: start.y + (end.y - start.y) * segment.progress,
    };
    this.beginHistoryTransaction();
    object.geometryPoints!.splice(insertionIndex, 0, point);
    this.selectedGeometryPointId = point.id;
    this.selectedActionId = null;
    this.selectedKeyframeId = null;
    this.pointContextMenu = null;
    this.pointEditMessage = '';
    this.changed();
    this.endHistoryTransaction();
  }

  requestRemoveGeometryPoint(pointId = this.selectedGeometryPointId): void {
    const object = this.selected;
    if (
      !object ||
      (object.kind !== 'polyline' && object.kind !== 'bezier' && object.kind !== 'polygon') ||
      !pointId ||
      object.locked
    )
      return;
    const minimumPointCount = object.kind === 'polygon' ? 3 : 2;
    if ((object.geometryPoints?.length ?? 0) <= minimumPointCount) {
      this.pointEditMessage = this.i18n.translate(
        object.kind === 'polygon' ? 'errors.minimumPolygonPoints' : 'errors.minimumCurvePoints',
        {
          shape: this.i18n.translate(
            object.kind === 'bezier' ? 'object.defaultBezier' : 'object.defaultPolyline',
          ),
        },
      );
      this.pointContextMenu = null;
      return;
    }
    const point = object.geometryPoints?.find((item) => item.id === pointId);
    const geometryIds = new Set([pointId, point?.incomingTangent?.id, point?.outgoingTangent?.id]);
    const actions = this.project.actions.filter(
      (action) =>
        action.kind === 'point' &&
        action.target === object.id &&
        (action.pointId === pointId || (action.handleId !== undefined && geometryIds.has(action.handleId))),
    );
    if (actions.some((action) => action.locked)) {
      this.pointEditMessage = this.i18n.translate('errors.lockedPoint');
      this.pointContextMenu = null;
      return;
    }
    this.pointContextMenu = null;
    if (actions.length) this.pointDeletionConfirmation = pointId;
    else this.removeGeometryPoint(pointId);
  }

  cancelPolylinePointDeletion(): void {
    this.pointDeletionConfirmation = null;
  }

  confirmPolylinePointDeletion(): void {
    const pointId = this.pointDeletionConfirmation;
    this.pointDeletionConfirmation = null;
    if (pointId) this.removeGeometryPoint(pointId);
  }

  private removeGeometryPoint(pointId: string): void {
    const object = this.selected;
    const points =
      object?.kind === 'polyline' || object?.kind === 'bezier' || object?.kind === 'polygon'
        ? object.geometryPoints
        : undefined;
    const index = points?.findIndex((point) => point.id === pointId) ?? -1;
    const minimumPointCount = object?.kind === 'polygon' ? 3 : 2;
    if (!object || !points || index < 0 || points.length <= minimumPointCount) return;
    const removedPoint = points[index]!;
    const geometryIds = new Set([
      pointId,
      removedPoint.incomingTangent?.id,
      removedPoint.outgoingTangent?.id,
    ]);
    if (
      this.project.actions.some(
        (action) =>
          action.kind === 'point' &&
          action.target === object.id &&
          (action.pointId === pointId ||
            (action.handleId !== undefined && geometryIds.has(action.handleId))) &&
          action.locked,
      )
    ) {
      this.pointEditMessage = this.i18n.translate('errors.lockedPoint');
      return;
    }
    this.beginHistoryTransaction();
    points.splice(index, 1);
    this.project.actions = this.project.actions.filter(
      (action) =>
        !(
          action.kind === 'point' &&
          action.target === object.id &&
          (action.pointId === pointId || (action.handleId !== undefined && geometryIds.has(action.handleId)))
        ),
    );
    this.selectedGeometryPointId = points[Math.min(index, points.length - 1)]?.id ?? null;
    this.selectedActionId = null;
    this.selectedKeyframeId = null;
    this.pointEditMessage = '';
    this.changed();
    this.endHistoryTransaction();
  }

  updateSelectedPoint(value: { x?: number; y?: number }): void {
    const object = this.selected;
    const point = this.evaluatedSelected?.geometryPoints?.find(
      (item) => item.id === this.selectedGeometryPointId,
    );
    if (!object || object.locked || !point) return;
    const action = this.pointAnimationFor(object.id, point.id, 'position');
    if (action?.locked) return;
    const x = value.x ?? point.x;
    const y = value.y ?? point.y;
    if (action) {
      const start = Math.min(action.start, this.time);
      const end = Math.max(action.start + action.duration, this.time);
      if (this.reportAnimationConflict({ ...action, start, duration: end - start })) return;
      const keyframe = this.writePositionKeyframe(
        action,
        this.time,
        x,
        y,
        this.selectedKeyframeId ?? undefined,
      );
      this.selectedActionId = action.id;
      this.selectedKeyframeId = keyframe.id;
    } else {
      const base = object.geometryPoints?.find((item) => item.id === point.id);
      if (base) {
        base.x = x;
        base.y = y;
      }
    }
    this.changed();
  }

  updateSelectedTangent(value: {
    handleId: string;
    property: 'incomingTangent' | 'outgoingTangent';
    x?: number;
    y?: number;
  }): void {
    const object = this.selected;
    const point = this.evaluatedSelected?.geometryPoints?.find(
      (item) => item.id === this.selectedGeometryPointId,
    );
    const tangent = point?.[value.property];
    if (!object || object.locked || !point || tangent?.id !== value.handleId) return;
    const affectedActions = this.tangentAnimationActions(object.id, point, value.property);
    if (affectedActions.some((action) => action.locked)) return;
    const action = this.tangentAnimationFor(object.id, point, value.property);
    const x = value.x ?? tangent.x;
    const y = value.y ?? tangent.y;
    if (action) {
      const start = Math.min(action.start, this.time);
      const end = Math.max(action.start + action.duration, this.time);
      if (this.reportAnimationConflict({ ...action, start, duration: end - start })) return;
      const keyframe = this.writePositionKeyframe(
        action,
        this.time,
        x,
        y,
        this.selectedKeyframeId ?? undefined,
      );
      this.selectedActionId = action.id;
      this.selectedKeyframeId = keyframe.id;
    } else {
      const base = object.geometryPoints?.find((item) => item.id === point.id);
      const baseTangent = base?.[value.property];
      if (!base || baseTangent?.id !== value.handleId) return;
      baseTangent.x = x;
      baseTangent.y = y;
      this.applyTangentLink(base, value.property);
    }
    this.changed();
  }

  requestTangentModeChange(mode: TangentMode): void {
    const point = this.selected?.geometryPoints?.find((item) => item.id === this.selectedGeometryPointId);
    if (!point || !point.incomingTangent || !point.outgoingTangent || point.tangentMode === mode) return;
    const tangentIds = new Set([point.incomingTangent.id, point.outgoingTangent.id]);
    const actions = this.project.actions.filter(
      (action) =>
        action.kind === 'point' &&
        action.target === this.selectedId &&
        action.pointId === point.id &&
        action.handleId !== undefined &&
        tangentIds.has(action.handleId),
    );
    if (actions.length) {
      this.tangentModeConfirmation = { pointId: point.id, mode };
      return;
    }
    this.applyTangentMode(point, mode);
  }

  cancelTangentModeChange(): void {
    this.tangentModeConfirmation = null;
  }

  confirmTangentModeChange(): void {
    const confirmation = this.tangentModeConfirmation;
    this.tangentModeConfirmation = null;
    const point = this.selected?.geometryPoints?.find((item) => item.id === confirmation?.pointId);
    if (point && confirmation) this.applyTangentMode(point, confirmation.mode);
  }

  private applyTangentMode(point: GeometryPoint, mode: TangentMode): void {
    if (!point.incomingTangent || !point.outgoingTangent) return;
    this.beginHistoryTransaction();
    point.tangentMode = mode;
    if (mode !== 'independent') {
      let source = point.outgoingTangent;
      let partner = point.incomingTangent;
      if (Math.hypot(source.x, source.y) <= 1e-10 && Math.hypot(partner.x, partner.y) > 1e-10) {
        [source, partner] = [partner, source];
      }
      const partnerLength = Math.hypot(partner.x, partner.y);
      const sourceLength = Math.hypot(source.x, source.y);
      if (sourceLength > 1e-10) {
        const adjustedPartnerLength = mode === 'symmetric' ? sourceLength : partnerLength;
        partner.x = (-source.x / sourceLength) * adjustedPartnerLength;
        partner.y = (-source.y / sourceLength) * adjustedPartnerLength;
      }
    }
    this.changed();
    this.endHistoryTransaction();
  }

  private applyTangentLink(point: GeometryPoint, property: 'incomingTangent' | 'outgoingTangent'): void {
    const mode = point.tangentMode ?? 'aligned';
    if (mode === 'independent') return;
    const source = point[property];
    const partner = property === 'incomingTangent' ? point.outgoingTangent : point.incomingTangent;
    if (!source || !partner) return;
    const sourceLength = Math.hypot(source.x, source.y);
    if (sourceLength <= 1e-10) {
      partner.x = 0;
      partner.y = 0;
      return;
    }
    const length = mode === 'symmetric' ? sourceLength : Math.hypot(partner.x, partner.y);
    partner.x = (-source.x / sourceLength) * length;
    partner.y = (-source.y / sourceLength) * length;
  }

  private tangentAnimationActions(
    objectId: string,
    point: GeometryPoint,
    property: 'incomingTangent' | 'outgoingTangent',
  ): PointAnimationAction[] {
    const linked = (point.tangentMode ?? 'aligned') !== 'independent';
    const ids = new Set([point.incomingTangent?.id, point.outgoingTangent?.id]);
    return this.project.actions.filter(
      (action): action is PointAnimationAction =>
        action.kind === 'point' &&
        action.target === objectId &&
        action.pointId === point.id &&
        (linked
          ? action.handleId !== undefined && ids.has(action.handleId)
          : action.property === property && action.handleId === point[property]?.id),
    );
  }

  private canAddTangentAnimation(
    objectId: string,
    point: GeometryPoint,
    property: 'incomingTangent' | 'outgoingTangent',
    handleId: string,
  ): boolean {
    const linked = (point.tangentMode ?? 'aligned') !== 'independent';
    return !this.project.actions.some(
      (action) =>
        action.kind === 'point' &&
        action.target === objectId &&
        action.pointId === point.id &&
        (linked
          ? action.property === 'incomingTangent' || action.property === 'outgoingTangent'
          : action.property === property && action.handleId === handleId),
    );
  }

  private tangentAnimationFor(
    objectId: string,
    point: GeometryPoint,
    property: 'incomingTangent' | 'outgoingTangent',
  ): PointAnimationAction | undefined {
    return (
      this.tangentAnimationActions(objectId, point, property).find(
        (action) => action.id === this.selectedActionId,
      ) ??
      this.tangentAnimationActions(objectId, point, property)
        .filter((action) => action.start <= this.time)
        .sort((first, second) => second.start - first.start)[0]
    );
  }

  private setPointEditing(editing: boolean): void {
    this.pointEditing = editing;
    this.renderer.setPointEditing(editing);
    if (this.canvasRef?.nativeElement) {
      this.canvasRef.nativeElement.style.cursor = editing || this.shapeDrawing.tool ? 'crosshair' : '';
    }
  }

  private pointAnimationFor(
    objectId: string,
    pointId: string,
    property: 'position' | 'incomingTangent' | 'outgoingTangent' = 'position',
    handleId?: string,
  ): PointAnimationAction | undefined {
    const actions = this.project.actions.filter(
      (action): action is PointAnimationAction =>
        action.kind === 'point' &&
        action.target === objectId &&
        action.pointId === pointId &&
        (action.property ?? 'position') === property &&
        action.handleId === handleId,
    );
    const selected = actions.find((action) => action.id === this.selectedActionId);
    if (selected) return selected;
    return (
      actions.filter((action) => action.start <= this.time).sort((a, b) => b.start - a.start)[0] ?? actions[0]
    );
  }

  cancelPivotConfirmation(): void {
    this.pivotConfirmationOpen = false;
    this.changeDetector.detectChanges();
  }

  confirmPivotEditing(): void {
    this.pivotConfirmationOpen = false;
    this.startPivotEditing();
  }

  private startPivotEditing(): void {
    const object = this.selected;
    if (!object) return;
    this.endHistoryTransaction();
    this.pivotEditSnapshot = this.serializeProject();
    this.pivotEditDirtyBefore = this.dirty;
    this.pivotEditWasPlaying = this.playing;
    this.pivotEditInitial = {
      x: object.pivotX ?? 50,
      y: object.pivotY ?? 50,
      offsetX: object.pivotOffsetX ?? 0,
      offsetY: object.pivotOffsetY ?? 0,
    };
    this.beginHistoryTransaction();
    this.playing = false;
    this.pivotEditing = true;
    this.renderer.setPivotEditing(true);
    this.render();
    this.changeDetector.detectChanges();
  }

  private finishPivotEditing(): void {
    const object = this.selected;
    const snapshot = this.pivotEditSnapshot;
    if (!object || !snapshot || !this.pivotEditInitial) return;
    const percent = pivotPercent(object);
    const initial = this.pivotEditInitial;
    const unchanged =
      Math.abs(percent.x - initial.x) < 1e-8 &&
      Math.abs(percent.y - initial.y) < 1e-8 &&
      Math.abs((object.pivotOffsetX ?? 0) - initial.offsetX) < 1e-8 &&
      Math.abs((object.pivotOffsetY ?? 0) - initial.offsetY) < 1e-8;
    if (unchanged) {
      this.project = JSON.parse(snapshot) as Project;
      this.transactionSnapshot = null;
      this.historySnapshot = snapshot;
      this.dirty = this.pivotEditDirtyBefore;
    } else {
      object.pivotLocked = true;
      this.endHistoryTransaction();
      this.dirty = true;
    }
    this.clearPivotEditState();
    this.render();
    this.changeDetector.detectChanges();
    this.timelinePanel?.syncProjectState(this.project, this.time);
  }

  cancelPivotEditing(): void {
    const snapshot = this.pivotEditSnapshot;
    if (!snapshot) return;
    this.project = JSON.parse(snapshot) as Project;
    this.transactionSnapshot = null;
    this.historySnapshot = snapshot;
    this.dirty = this.pivotEditDirtyBefore;
    this.playing = this.pivotEditWasPlaying;
    this.interaction = null;
    this.clearPivotEditState();
    this.render();
    this.changeDetector.detectChanges();
    this.timelinePanel?.syncProjectState(this.project, this.time);
  }

  private clearPivotEditState(): void {
    this.pivotEditing = false;
    this.pivotConfirmationOpen = false;
    this.pivotEditSnapshot = null;
    this.pivotEditInitial = undefined;
    this.renderer.setPivotEditing(false);
  }

  updatePivot(changes: { x?: number; y?: number }): void {
    if (!this.pivotEditing) return;
    const object = this.selected;
    const current = this.evaluatedSelected;
    if (!object || !current) return;
    const previous = pivotPercent(current);
    const next = {
      x: changes.x ?? previous.x,
      y: changes.y ?? previous.y,
    };
    if (!Number.isFinite(next.x) || !Number.isFinite(next.y)) return;
    if (next.x === previous.x && next.y === previous.y) return;
    const worldCompensation = pivotCompensationDelta(current, previous, next);
    const parent = object.parentId
      ? evaluateScene(this.project, this.time).find((item) => item.id === object.parentId)
      : undefined;
    const compensation = this.parentLocalVector(worldCompensation, parent);
    object.pivotX = next.x;
    object.pivotY = next.y;
    object.pivotOffsetX = (object.pivotOffsetX ?? 0) + compensation.x;
    object.pivotOffsetY = (object.pivotOffsetY ?? 0) + compensation.y;
    this.changed();
  }

  private updatePivotFromPointer(screenX: number, screenY: number, altKey = false): void {
    const current = this.evaluatedSelected;
    if (!current) return;
    const world = this.snapCompositionPoint(this.screenToComposition(screenX, screenY), altKey, [current.id]);
    const local = worldPointToLocal(current, world);
    this.updatePivot({ x: (local.x / current.width) * 100, y: (local.y / current.height) * 100 });
  }

  togglePlayback(): void {
    this.finishTextEditing(true);
    if (this.pivotEditing) return;
    this.playing = !this.playing;
    this.timelinePanel?.syncPlaybackState(this.time, this.playing, this.selectedKeyframeId);
  }

  changed() {
    this.projectRevision += 1;
    this.initializeMissingStackingValues();
    this.dirty = true;
    if (!this.transactionSnapshot) {
      const current = this.serializeProject();
      if (current !== this.historySnapshot) {
        this.undoHistory.push(this.historySnapshot);
        this.undoSelectionHistory.push([...this.historySelectionSnapshot]);
        this.redoHistory.length = 0;
        this.redoSelectionHistory.length = 0;
        this.historySnapshot = current;
        this.historySelectionSnapshot = [...this.selectedObjectIds];
      }
    }
    if (
      this.project.width !== this.fittedProjectSize.width ||
      this.project.height !== this.fittedProjectSize.height
    ) {
      this.fit();
    } else {
      this.render();
      this.changeDetector.detectChanges();
    }
    this.timelinePanel?.syncProjectState(this.project, this.time);
  }

  private initializeMissingStackingValues(): void {
    const siblingsByParent = new Map<string, SceneObject[]>();
    for (const object of this.project.objects) {
      const key = object.parentId ?? '';
      const siblings = siblingsByParent.get(key) ?? [];
      siblings.push(object);
      siblingsByParent.set(key, siblings);
    }
    for (const siblings of siblingsByParent.values()) {
      let nextZ = siblings.reduce((maximum, object) => Math.max(maximum, object.zIndex ?? -1), -1) + 1;
      let nextOrder =
        siblings.reduce((maximum, object) => Math.max(maximum, object.stackOrder ?? -1), -1) + 1;
      for (const object of siblings) {
        if (object.zIndex === undefined) object.zIndex = nextZ++;
        if (object.stackOrder === undefined) object.stackOrder = nextOrder++;
      }
    }
  }

  async openVideoExport(): Promise<void> {
    this.finishTextEditing(true);
    this.videoExportOpen = true;
    this.videoFileName = this.project.name;
    this.videoExportStatus = 'configuring';
    this.videoExportError = '';
    this.videoResult = null;
    this.videoExportDesktopMode = Boolean(window.lae);
    this.videoTools = null;
    this.videoToolsChecking = false;
    this.browserVideoFormats = [];
    if (!this.videoExportDesktopMode) {
      this.videoToolsChecking = true;
      try {
        this.videoTools = await this.videoExports.checkBrowserEncoder();
        if (this.videoTools.qtrleAvailable) this.browserVideoFormats.push('mov');
        if (this.videoTools.libx264Available) this.browserVideoFormats.push('mp4');
      } catch (error) {
        this.videoTools = {
          available: false,
          ffprobeAvailable: false,
          qtrleAvailable: false,
          libx264Available: false,
        };
        console.error('Video export service check failed.', error);
        this.videoExportError = this.i18n.translate('errors.exportServiceUnavailable');
      } finally {
        this.videoToolsChecking = false;
        this.changeDetector.detectChanges();
      }
      if (!this.browserVideoFormats.includes(this.videoFormat)) {
        this.videoFormat = this.browserVideoFormats[0] ?? 'mov';
      }
      return;
    }
    this.videoToolsChecking = true;
    try {
      this.videoTools = await window.lae!.checkFfmpeg();
    } catch (error) {
      this.videoTools = {
        available: false,
        ffprobeAvailable: false,
        qtrleAvailable: false,
        libx264Available: false,
      };
      console.error('FFmpeg verification failed.', error);
      this.videoExportError = this.i18n.translate('errors.ffmpegCheckFailed');
    } finally {
      this.videoToolsChecking = false;
      this.changeDetector.detectChanges();
    }
  }

  closeVideoExport(): void {
    if (this.videoExportStatus === 'rendering' || this.videoExportStatus === 'finalizing') return;
    this.videoExportOpen = false;
  }

  get videoEffectiveDimensions() {
    return this.videoExports.calculateDimensions(
      this.project.width,
      this.project.height,
      this.videoResolution,
    );
  }

  get videoFrameCount(): number {
    return this.videoExports.frameCount(this.project.duration, this.videoFps);
  }

  get videoCodecLabel(): string {
    if (this.videoFormat === 'mov') return 'QTRLE · ARGB';
    return 'H.264 / libx264 · YUV420P';
  }

  get canExportConfiguredVideo(): boolean {
    return Boolean(
      this.videoTools?.available &&
      (this.videoFormat === 'mov' ? this.videoTools.qtrleAvailable : this.videoTools.libx264Available),
    );
  }

  setCompositionBackground(value: string): void {
    const color = value || null;
    if (this.project.backgroundColor === color) return;
    this.project.backgroundColor = color;
    this.changed();
  }

  async exportVideo(): Promise<void> {
    this.finishTextEditing(true);
    if (this.videoExportStatus === 'rendering' || this.videoExportStatus === 'finalizing') return;
    this.videoExportError = '';
    this.videoResult = null;
    this.videoExportStatus = 'rendering';
    this.videoProgress = {
      generatedFrames: 0,
      encodedFrames: 0,
      totalFrames: this.videoFrameCount,
      elapsedSeconds: 0,
      remainingSeconds: null,
      percent: 0,
    };
    try {
      const result = await this.videoExports.export(
        this.project,
        this.renderer,
        {
          format: this.videoFormat,
          fileName: this.videoFileName,
          quality: this.videoQuality,
          resolution: this.videoResolution,
          fps: this.videoFps,
          backgroundColor: this.videoBackgroundColor,
        },
        (outputPath, _width, _height, frameCount) => {
          this.videoExportPath = outputPath;
          this.videoProgress.totalFrames = frameCount;
        },
        (progress) => {
          this.videoProgress = progress;
          if (progress.percent >= 99 && progress.generatedFrames >= progress.totalFrames) {
            this.videoExportStatus = 'finalizing';
          }
          this.changeDetector.detectChanges();
        },
      );
      if (!result) {
        this.videoExportStatus = 'configuring';
        return;
      }
      this.videoResult = result;
      this.videoProgress.percent = 100;
      this.videoExportStatus = 'complete';
    } catch (error) {
      this.videoExportStatus = 'error';
      console.error('Video export failed.', error);
      this.videoExportError = this.i18n.translate('errors.exportFailed');
    }
    this.changeDetector.detectChanges();
  }

  async cancelVideoExport(): Promise<void> {
    if (this.videoExportStatus !== 'rendering' && this.videoExportStatus !== 'finalizing') return;
    this.videoExportStatus = 'finalizing';
    await this.videoExports.cancelBrowserExport();
    try {
      await window.lae?.cancelVideoExport();
    } finally {
      this.videoExportStatus = 'error';
      this.videoExportError = this.i18n.translate('errors.exportCanceled');
      this.changeDetector.detectChanges();
    }
  }

  async openExportFolder(): Promise<void> {
    if (this.videoResult) await window.lae?.openExportFolder(this.videoResult.outputPath);
  }

  formatElapsed(seconds: number): string {
    if (!Number.isFinite(seconds)) return '—';
    const minutes = Math.floor(seconds / 60);
    return `${minutes}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
  }

  formatFileSize(bytes: number): string {
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} Ko`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} Mo`;
  }
  seek(t: number) {
    if (this.pivotEditing) return;
    this.groupRotationValue = 0;
    this.groupScaleValue = 100;
    this.time = Math.max(0, Math.min(this.project.duration, t));
    this.clearSelectedKeyframeIfTimeChanged(this.time);
    this.render();
    this.timelinePanel?.syncTimelineTime(this.time, this.selectedKeyframeId);
    this.changeDetector.detectChanges();
  }
  changeProjectDuration(duration: number): void {
    if (!Number.isFinite(duration) || duration <= 0 || duration === this.project.duration) return;
    this.project.duration = duration;
    if (this.time > duration) {
      this.time = duration;
      this.clearSelectedKeyframeIfTimeChanged(this.time);
    }
    this.changed();
  }
  changeSelectedLifetimeStart(value: number): void {
    const object = this.selected;
    if (!object || !Number.isFinite(value)) return;
    const frame = Math.min(1 / this.project.fps, this.project.duration);
    const end =
      object.lifetimeEndLinked === false
        ? (object.lifetimeEnd ?? this.project.duration)
        : this.project.duration;
    const start = Math.max(
      0,
      Math.min(this.project.duration, end - frame, Math.round(value * this.project.fps) / this.project.fps),
    );
    this.changeObjectLifetime(object.id, start, end, object.lifetimeEndLinked !== false);
  }
  changeSelectedLifetimeEnd(value: number): void {
    const object = this.selected;
    if (!object || !Number.isFinite(value)) return;
    const frame = Math.min(1 / this.project.fps, this.project.duration);
    const start = object.lifetimeStart ?? 0;
    const end = Math.max(
      start + frame,
      Math.min(this.project.duration, Math.round(value * this.project.fps) / this.project.fps),
    );
    this.changeObjectLifetime(object.id, start, end, false);
  }
  setSelectedLifetimeEndLinked(linked: boolean): void {
    const object = this.selected;
    if (!object || object.lifetimeEndLinked === linked) return;
    object.lifetimeEndLinked = linked;
    if (linked) delete object.lifetimeEnd;
    else if (object.lifetimeEnd === undefined) object.lifetimeEnd = this.project.duration;
    this.changed();
  }
  changeObjectLifetime(
    objectId: string,
    requestedStart: number,
    requestedEnd: number,
    linked: boolean,
  ): void {
    const object = this.project.objects.find((item) => item.id === objectId);
    if (!object || !Number.isFinite(requestedStart) || !Number.isFinite(requestedEnd)) return;
    const frame = Math.min(1 / this.project.fps, this.project.duration);
    const start = Math.max(0, Math.min(this.project.duration - frame, requestedEnd - frame, requestedStart));
    const end = linked ? this.project.duration : Math.max(start + frame, requestedEnd);
    object.lifetimeStart = start;
    object.lifetimeEndLinked = linked;
    if (linked) delete object.lifetimeEnd;
    else object.lifetimeEnd = end;
    this.changed();
  }
  beginObjectLifetimeShift(objectId: string): void {
    this.lifetimeShiftObjectId = objectId;
  }
  blockObjectLifetimeShift(objectId: string): void {
    const object = this.project.objects.find((item) => item.id === objectId);
    this.animationMessage = object
      ? this.i18n.translate('errors.lockedLifetime', { name: object.name })
      : this.i18n.translate('errors.moveLifetime');
    this.changeDetector.detectChanges();
  }
  shiftObjectLifetime(objectId: string, delta: number): void {
    if (this.lifetimeShiftObjectId !== objectId || !Number.isFinite(delta)) return;
    const object = this.project.objects.find((item) => item.id === objectId);
    if (!object) return;
    const hierarchy = this.hierarchyClosure([object]);
    const hierarchyIds = new Set(hierarchy.map((item) => item.id));
    const actions = this.project.actions.filter((action) => hierarchyIds.has(action.target));
    if (
      actions.some(
        (action) =>
          action.locked &&
          (object.kind === 'group' || hierarchy.length > 1 || this.actionHasKeyframes(action)),
      )
    ) {
      this.blockObjectLifetimeShift(objectId);
      return;
    }
    const objectEnds = new Map(
      hierarchy.map((item) => [
        item.id,
        item.lifetimeEndLinked === false
          ? (item.lifetimeEnd ?? this.project.duration)
          : this.project.duration,
      ]),
    );
    const times = hierarchy.flatMap((item) => [item.lifetimeStart ?? 0, objectEnds.get(item.id)!]);
    for (const action of actions) {
      times.push(action.start, action.start + action.duration);
      times.push(...this.animationKeyframes(action).map((keyframe) => keyframe.time));
    }
    const minimum = Math.min(...times);
    const maximum = Math.max(...times);
    const minDelta = minimum < 0 ? 0 : -minimum;
    const maxDelta = maximum > this.project.duration ? 0 : this.project.duration - maximum;
    const appliedDelta =
      Math.round(Math.max(minDelta, Math.min(maxDelta, delta)) * this.project.fps) / this.project.fps;
    if (Math.abs(appliedDelta) < 1e-8) return;
    for (const member of hierarchy) {
      member.lifetimeStart = (member.lifetimeStart ?? 0) + appliedDelta;
      member.lifetimeEnd = objectEnds.get(member.id)! + appliedDelta;
      member.lifetimeEndLinked = false;
    }
    for (const action of actions) {
      action.start += appliedDelta;
      if (action.kind === 'move' || action.kind === 'point')
        action.keyframes = action.keyframes.map((keyframe) => ({
          ...keyframe,
          time: keyframe.time + appliedDelta,
        }));
      else if (action.keyframes?.length)
        action.keyframes = action.keyframes.map((keyframe) => ({
          ...keyframe,
          time: keyframe.time + appliedDelta,
        }));
    }
    this.animationMessage = null;
    this.changed();
  }
  endObjectLifetimeShift(): void {
    this.lifetimeShiftObjectId = null;
  }
  private actionHasKeyframes(action: AnimationAction): boolean {
    return action.kind === 'move' || action.kind === 'point' || Boolean(action.keyframes?.length);
  }
  private animationKeyframes(action: AnimationAction): AnimationKeyframe<readonly number[]>[] {
    return action.kind === 'move' || action.kind === 'point' ? action.keyframes : (action.keyframes ?? []);
  }
  addShape() {
    this.shapeMenuOpen = !this.shapeMenuOpen;
    if (this.shapeMenuOpen) {
      this.changeDetector.detectChanges();
      this.updateShapeMenuPosition();
    }
  }
  private updateShapeMenuPosition(): void {
    const menu = this.host.nativeElement.querySelector('.shape-tool-menu') as HTMLElement | null;
    if (!menu) return;
    const button = this.shapeMenuButtonRef.nativeElement.getBoundingClientRect();
    const menuBounds = menu.getBoundingClientRect();
    this.shapeMenuLeft = Math.max(8, Math.min(button.left, window.innerWidth - menuBounds.width - 8));
    this.shapeMenuTop = Math.max(8, Math.min(button.bottom + 6, window.innerHeight - menuBounds.height - 8));
    this.changeDetector.detectChanges();
  }
  activateDrawingTool(tool: DrawingTool): void {
    this.finishKeyboardNudge();
    if (this.pivotEditing) return;
    this.setPointEditing(false);
    this.selectedGeometryPointId = null;
    this.shapeDrawing.activate(tool);
    this.shapeMenuOpen = false;
    this.canvasRef.nativeElement.style.cursor = 'crosshair';
    this.updateDrawingPreview();
    this.changeDetector.detectChanges();
  }
  selectMode(): void {
    this.finishKeyboardNudge();
    this.setPointEditing(false);
    this.selectedGeometryPointId = null;
    this.shapeDrawing.deactivate();
    this.shapeMenuOpen = false;
    this.canvasRef.nativeElement.style.cursor = '';
    this.updateDrawingPreview();
    this.changeDetector.detectChanges();
  }
  private updateDrawingPreview(): void {
    this.renderer.setDrawingPreview(this.shapeDrawing.preview);
    this.canvasRef.nativeElement.style.cursor =
      this.shapeDrawing.tool || this.pointEditing ? 'crosshair' : '';
    this.render();
  }
  private createDrawnShape(geometry: DrawnShapeGeometry): void {
    const closed =
      geometry.kind === 'rect' ||
      geometry.kind === 'circle' ||
      geometry.kind === 'triangle' ||
      geometry.kind === 'polygon';
    const id = crypto.randomUUID();
    const parent = this.editingGroupId
      ? evaluateScene(this.project, this.time).find((item) => item.id === this.editingGroupId)
      : undefined;
    const localPosition = this.parentLocalPoint({ x: geometry.x, y: geometry.y }, parent);
    const inheritedScale = parent?.scaleX ?? 1;
    const labelKey = {
      rect: 'object.defaultRectangle',
      circle: 'object.defaultEllipse',
      triangle: 'object.defaultTriangle',
      polygon: 'object.defaultPolygon',
      polyline: 'object.defaultPolyline',
      bezier: 'object.defaultBezier',
      arrow: 'object.defaultArrow',
      line: 'object.defaultLine',
    }[geometry.kind];
    const label = this.i18n.translate(labelKey);
    const object: SceneObject = {
      id,
      name: label,
      kind: geometry.kind,
      ...(this.editingGroupId ? { parentId: this.editingGroupId } : {}),
      x: localPosition.x,
      y: localPosition.y,
      width: geometry.width / inheritedScale,
      height: geometry.height / inheritedScale,
      scaleX: 1,
      scaleY: 1,
      rotation: -(parent?.rotation ?? 0),
      pivotX: 50,
      pivotY: 50,
      pivotLocked: true,
      lifetimeStart: 0,
      lifetimeEndLinked: true,
      ...(geometry.geometryPoints
        ? {
            geometryPoints: geometry.geometryPoints.map((point) => ({
              ...point,
              x: point.x / inheritedScale,
              y: point.y / inheritedScale,
            })),
          }
        : {}),
      fillEnabled: closed,
      fillColor: '#8b75ff',
      strokeEnabled: !closed,
      strokeColor: '#8b75ff',
      strokeWidth: 3,
      strokeStyle: 'solid',
      opacity: 1,
      color: '#8b75ff',
      text: '',
      visible: true,
      locked: false,
    };
    this.beginHistoryTransaction();
    this.project.objects.push(object);
    this.selectedId = id;
    this.selectedActionId = null;
    this.selectedKeyframeId = null;
    this.changed();
    this.endHistoryTransaction();
  }
  addObject(kind: SceneObjectKind) {
    const toolByKind: Partial<Record<SceneObjectKind, DrawingTool>> = {
      rect: 'rectangle',
      circle: 'ellipse',
      triangle: 'triangle',
      line: 'free-line',
      polyline: 'polyline',
      polygon: 'polygon',
      bezier: 'bezier',
      arrow: 'arrow',
    };
    const drawingTool = toolByKind[kind];
    if (drawingTool) {
      this.activateDrawingTool(drawingTool);
      return;
    }
    if (kind === 'image') {
      this.openImagePicker();
      return;
    }
    const id = crypto.randomUUID();
    const isEmpty = kind === 'empty';
    const isText = kind === 'text';
    const isLine = kind === 'line';
    const parent = this.editingGroupId
      ? evaluateScene(this.project, this.time).find((object) => object.id === this.editingGroupId)
      : undefined;
    const position = this.parentLocalPoint({ x: this.project.width / 2, y: this.project.height / 2 }, parent);
    const inheritedScale = parent?.scaleX ?? 1;
    this.project.objects.push({
      id,
      name: this.i18n.translate(
        isEmpty
          ? 'object.defaultEmptyLayer'
          : isText
            ? 'object.defaultText'
            : kind === 'rect'
              ? 'object.defaultRectangle'
              : kind === 'circle'
                ? 'object.defaultCircle'
                : kind === 'line'
                  ? 'object.defaultLine'
                  : 'project.newObject',
      ),
      kind,
      ...(this.editingGroupId ? { parentId: this.editingGroupId } : {}),
      x: position.x,
      y: position.y,
      width: (isText ? 650 : isLine ? 320 : isEmpty ? 200 : kind === 'circle' ? 180 : 260) / inheritedScale,
      height: (isText ? 120 : isLine ? 8 : isEmpty ? 140 : kind === 'circle' ? 180 : 160) / inheritedScale,
      scaleX: 1,
      scaleY: 1,
      rotation: -(parent?.rotation ?? 0),
      lifetimeStart: 0,
      lifetimeEndLinked: true,
      opacity: 1,
      color: isText ? '#ffffff' : kind === 'circle' ? '#53dbb1' : '#8b75ff',
      text: isText ? this.i18n.translate('object.defaultTextContent') : '',
      visible: true,
      locked: false,
    });
    this.select(id);
    this.changed();
  }

  createMcpAnimatedClip(groupId: string): Record<string, unknown> {
    const group = this.project.objects.find((object) => object.id === groupId && object.kind === 'group');
    if (!group) throw new Error('Animated clip creation requires an existing group.');
    this.beginHistoryTransaction();
    try {
      this.project = createAnimatedClipFromGroup(this.project, groupId).project;
      const clip = this.project.objects.find((object) => object.id === groupId)!;
      this.changed();
      this.endHistoryTransaction();
      return {
        clipId: clip.id,
        name: clip.name,
        duration: clip.clipContent?.duration,
        objectCount: clip.clipContent?.objects.length ?? 0,
        animationCount: clip.clipContent?.actions.length ?? 0,
        revision: this.projectRevision,
      };
    } catch (error) {
      this.cancelHistoryTransaction();
      throw error;
    }
  }

  getMcpAnimatedClip(clipId: string): Record<string, unknown> {
    const clip = this.project.objects.find((object) => object.id === clipId && object.clipContent);
    if (!clip?.clipContent) throw new Error(`Object ${clipId} is not an animated clip.`);
    return { clipId, ...structuredClone(clip.clipContent) };
  }

  updateMcpAnimatedClipDuration(clipId: string, duration: number): Record<string, unknown> {
    const clip = this.project.objects.find((object) => object.id === clipId && object.clipContent);
    if (!clip?.clipContent) throw new Error(`Object ${clipId} is not an animated clip.`);
    this.beginHistoryTransaction();
    try {
      clip.clipContent = updateAnimatedClipDuration(clip.clipContent, duration);
      this.changed();
      this.endHistoryTransaction();
      return { clipId, duration, revision: this.projectRevision };
    } catch (error) {
      this.cancelHistoryTransaction();
      throw error;
    }
  }

  enterMcpAnimatedClip(clipId: string): Record<string, unknown> {
    const clip = this.project.objects.find((object) => object.id === clipId && object.clipContent);
    if (!clip) throw new Error(`Object ${clipId} is not an animated clip.`);
    this.enterAnimatedClip(clip);
    return { clipId, duration: this.project.duration, objectCount: this.project.objects.length };
  }

  exitMcpAnimatedClip(): Record<string, unknown> {
    const clipId = this.editingClipId;
    if (!clipId) throw new Error('No animated clip is currently being edited.');
    this.exitAnimatedClip();
    return { clipId, revision: this.projectRevision };
  }

  async importMcpAnimatedClip(): Promise<Record<string, unknown>> {
    const imported = await this.importAnimatedClip();
    if (!imported) {
      if (this.animationMessage) throw new Error(this.animationMessage);
      return { status: 'cancelled' };
    }
    if (!this.selected?.clipContent) throw new Error('Imported animated clip is missing from the project.');
    return this.getMcpAnimatedClip(this.selected.id);
  }

  async exportMcpAnimatedClip(clipId: string): Promise<Record<string, unknown>> {
    const exported = await this.exportAnimatedClip(clipId);
    return { status: exported ? 'exported' : 'cancelled', clipId };
  }

  async exportMcpCompositionAsClip(): Promise<Record<string, unknown>> {
    const exported = await this.exportCompositionAsAnimatedClip();
    return { status: exported ? 'exported' : 'cancelled', name: this.project.name };
  }

  async exportMcpSelectionAsClip(objectIds?: string[]): Promise<Record<string, unknown>> {
    const ids = objectIds ?? this.selectedObjectIds;
    const exported = await this.exportSelectionAsAnimatedClip(ids);
    return { status: exported ? 'exported' : 'cancelled', objectIds: ids };
  }

  createMcpObject(request: McpCreateObjectRequest): SceneObject {
    if (request.kind === 'image') throw new Error('Image objects require image data; use lae_import_image.');
    if (
      request.kind === 'polygon' ||
      request.kind === 'polyline' ||
      request.kind === 'bezier' ||
      request.kind === 'line' ||
      request.kind === 'arrow'
    ) {
      if (!request.properties || !Array.isArray(request.properties['geometryPoints'])) {
        throw new Error(`${request.kind} objects require geometryPoints.`);
      }
    }
    const id = crypto.randomUUID();
    const object: SceneObject = {
      id,
      name: request.name?.trim() || this.defaultMcpObjectName(request.kind),
      kind: request.kind,
      x: this.project.width / 2,
      y: this.project.height / 2,
      width: request.kind === 'circle' ? 180 : 260,
      height: request.kind === 'circle' ? 180 : 160,
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      pivotX: 50,
      pivotY: 50,
      pivotLocked: true,
      lifetimeStart: 0,
      lifetimeEndLinked: true,
      fillEnabled: ['rect', 'circle', 'triangle', 'polygon'].includes(request.kind),
      fillColor: '#8b75ff',
      strokeEnabled: ['line', 'polyline', 'bezier', 'arrow'].includes(request.kind),
      strokeColor: '#8b75ff',
      strokeWidth: 3,
      strokeStyle: 'solid',
      opacity: 1,
      color: '#ffffff',
      text: request.kind === 'text' ? 'Text' : '',
      visible: true,
      locked: false,
    };
    if (request.properties) this.applyMcpObjectChanges(object, request.properties);
    const ownsTransaction = !this.historyIsBusy;
    if (ownsTransaction) this.beginHistoryTransaction();
    this.project.objects.push(object);
    this.setObjectSelection([id], id);
    this.selectedActionId = null;
    this.selectedKeyframeId = null;
    this.changed();
    if (ownsTransaction) this.endHistoryTransaction();
    return object;
  }

  async importMcpImage(name: string, data: string): Promise<SceneObject> {
    if (!name.trim() || name.length > 200) throw new Error('Image name must contain 1 to 200 characters.');
    if (data.length > 20_000_000) throw new Error('Image data exceeds the 20 MB MCP import limit.');
    const match = /^data:(image\/(?:png|jpeg|svg\+xml));base64,([A-Za-z0-9+/=]+)$/.exec(data);
    if (!match) throw new Error('Image data must be a base64 PNG, JPEG, or SVG data URL.');
    if (match[1] === 'image/svg+xml') {
      const svg = atob(match[2]!);
      if (
        /<script\b|<foreignObject\b|\bon[a-z]+\s*=|(?:href|src)\s*=\s*["']\s*(?:https?:|\/\/|file:)/i.test(
          svg,
        )
      ) {
        throw new Error('SVG images with scripts, event handlers, or external references are not accepted.');
      }
    }
    const image = new Image();
    image.src = data;
    await image.decode();
    if (image.width < 1 || image.height < 1 || image.width > 8192 || image.height > 8192)
      throw new Error('Image dimensions must be between 1 and 8192 pixels.');
    await this.renderer.loadImage(data);
    const scale = Math.min(1, 600 / image.width, 600 / image.height);
    const object: SceneObject = {
      id: crypto.randomUUID(),
      name: name.trim(),
      kind: 'image',
      x: this.project.width / 2,
      y: this.project.height / 2,
      width: image.width,
      height: image.height,
      scaleX: scale,
      scaleY: scale,
      rotation: 0,
      lifetimeStart: 0,
      lifetimeEndLinked: true,
      opacity: 1,
      color: '#ffffff',
      text: '',
      visible: true,
      locked: false,
      src: data,
    };
    this.beginHistoryTransaction();
    try {
      this.project.objects.push(object);
      this.setObjectSelection([object.id], object.id);
      this.changed();
      this.endHistoryTransaction();
      return object;
    } catch (error) {
      this.cancelHistoryTransaction();
      throw error;
    }
  }

  updateMcpObject(objectId: string, changes: Record<string, unknown>): SceneObject {
    const object = this.project.objects.find((item) => item.id === objectId);
    if (!object) throw new Error(`Object ${objectId} does not exist.`);
    if (Object.keys(changes).length === 0) throw new Error('At least one object property is required.');
    if (object.locked && !(Object.keys(changes).length === 1 && changes['locked'] === false)) {
      throw new Error(`Object ${objectId} is locked.`);
    }
    const ownsTransaction = !this.historyIsBusy;
    if (ownsTransaction) this.beginHistoryTransaction();
    try {
      this.setObjectSelection([objectId], objectId);
      const animated = new Map<string, number>();
      for (const [key, value] of Object.entries(changes)) {
        if (['x', 'y'].includes(key) && typeof value === 'number' && Number.isFinite(value)) {
          animated.set(key, value);
          continue;
        }
        if (['rotation', 'scaleX', 'scaleY', 'opacity', 'zIndex'].includes(key)) {
          if (typeof value !== 'number' || !Number.isFinite(value))
            throw new Error(`${key} must be a finite number.`);
          animated.set(key, value);
          continue;
        }
        this.applyMcpObjectChanges(object, { [key]: value });
      }
      if (animated.has('x') || animated.has('y'))
        this.updatePosition({ x: animated.get('x'), y: animated.get('y') });
      for (const key of ['rotation', 'scaleX', 'scaleY', 'opacity', 'zIndex'] as const) {
        const value = animated.get(key);
        if (value !== undefined) this.updateAnimatedProperty(key, value);
      }
      if (Object.keys(changes).some((key) => !animated.has(key))) this.changed();
      if (ownsTransaction) this.endHistoryTransaction();
      return object;
    } catch (error) {
      if (ownsTransaction) this.cancelHistoryTransaction();
      throw error;
    }
  }

  deleteMcpObject(objectId: string): void {
    const object = this.project.objects.find((item) => item.id === objectId);
    if (!object) throw new Error(`Object ${objectId} does not exist.`);
    const ownsTransaction = !this.historyIsBusy;
    if (ownsTransaction) this.beginHistoryTransaction();
    const previousSelection = [...this.selectedObjectIds];
    const removed = new Set([objectId, ...this.descendantIds(objectId)]);
    for (const candidate of this.project.objects) {
      if (removed.has(candidate.id)) continue;
      if (candidate.pathTargetId && removed.has(candidate.pathTargetId)) delete candidate.pathTargetId;
      if (candidate.textPathTargetId && removed.has(candidate.textPathTargetId))
        delete candidate.textPathTargetId;
    }
    this.project.objects = this.project.objects.filter((item) => !removed.has(item.id));
    this.project.actions = this.project.actions.filter((action) => !removed.has(action.target));
    this.setObjectSelection(this.selectedObjectIds.filter((id) => !removed.has(id)));
    if (previousSelection.some((id) => removed.has(id))) {
      this.selectedActionId = null;
      this.selectedKeyframeId = null;
    }
    this.changed();
    if (ownsTransaction) this.endHistoryTransaction();
  }

  createMcpAnimation(request: McpCreateAnimationRequest): {
    id: string;
    kind: Exclude<AnimationKind, 'point'>;
    target: string;
  } {
    const object = this.project.objects.find((item) => item.id === request.objectId);
    if (!object) throw new Error(`Object ${request.objectId} does not exist.`);
    if (object.locked) throw new Error(`Object ${request.objectId} is locked.`);
    if (request.kind === 'move' && (object.pathTargetId || object.textPathTargetId)) {
      throw new Error(
        'Move animations cannot be created while Follow Path or Text on Path is attached. Existing move actions are preserved and inactive until detached.',
      );
    }
    if (request.kind === 'pathProgress' && !object.pathTargetId) {
      throw new Error('pathProgress animations require a Follow Path association.');
    }
    if (
      ['textPathOffset', 'textPathDistance', 'textPathSpacing'].includes(request.kind) &&
      (object.kind !== 'text' || !object.textPathTargetId)
    ) {
      throw new Error(`${request.kind} animations require a text object with a Text on Path association.`);
    }
    if ((request.kind === 'textProgress' || request.kind === 'typewriter') && object.kind !== 'text') {
      throw new Error(`${request.kind} animations require a text object.`);
    }
    if (
      object.kind === 'group' &&
      !['move', 'rotate', 'scale', 'fade', 'zIndex', 'pathProgress'].includes(request.kind)
    ) {
      throw new Error('Groups support move, rotate, scale, fade, zIndex, and pathProgress animations.');
    }
    if (request.kind === 'stroke' && !isStrokeProgressObject(object)) {
      throw new Error('Stroke animations require a supported stroked shape.');
    }
    if (request.kind === 'zIndex' && request.ease !== undefined) {
      throw new Error('Z-index keyframes use exact step interpolation; easing is not applicable.');
    }
    const start = request.start ?? this.time;
    const duration = request.duration ?? Math.min(1, this.project.duration - start);
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(duration) ||
      start < 0 ||
      duration <= 0 ||
      start + duration > this.project.duration
    ) {
      throw new Error('Animation start and duration must fit within the composition.');
    }
    const ownsTransaction = !this.historyIsBusy;
    if (ownsTransaction) this.beginHistoryTransaction();
    this.setObjectSelection([object.id], object.id);
    try {
      const action = this.createAnimation(object.id, request.kind, start, duration);
      if (action.kind === 'point')
        throw new Error('Point animation creation requires the point editing workflow.');
      if (action.kind !== 'move') {
        if (request.from) action.from = [...request.from];
        if (request.to) action.to = [...request.to];
        if (request.ease) action.ease = request.ease;
        if (!request.keyframes && action.keyframes) {
          if (request.from && action.keyframes[0]) action.keyframes[0].value = [...request.from];
          if (request.to && action.keyframes.at(-1)) action.keyframes.at(-1)!.value = [...request.to];
        }
        if (action.kind === 'zIndex') {
          action.ease = 'linear';
          for (const [label, values] of [
            ['from', request.from],
            ['to', request.to],
          ] as const) {
            if (values?.length && (values.length !== 1 || !Number.isInteger(values[0]))) {
              throw new Error(`Z-index ${label} value must contain one integer.`);
            }
          }
        }
      } else if (request.from || request.to || request.ease) {
        throw new Error(
          'Move animations use position keyframes and do not accept from, to, or easing values.',
        );
      }
      if (request.keyframes) {
        if (!('keyframes' in action))
          throw new Error(`Animation ${request.kind} does not support keyframes.`);
        if (request.keyframes.some((frame) => frame.time < start || frame.time > start + duration)) {
          throw new Error('Animation keyframe time must fall within the animation range.');
        }
        const frames = request.keyframes.map((frame) => ({
          id: crypto.randomUUID(),
          time: frame.time,
          value: [...frame.value],
        }));
        frames.sort((first, second) => first.time - second.time);
        if (new Set(frames.map((frame) => frame.time)).size !== frames.length)
          throw new Error('Animation keyframe times must be unique.');
        if (action.kind === 'move') {
          if (frames.some((frame) => frame.value.length !== 2))
            throw new Error('Move keyframes require [x, y] values.');
          action.keyframes = frames.map((frame) => ({
            ...frame,
            value: [frame.value[0]!, frame.value[1]!] as [number, number],
          }));
        } else {
          if (
            action.kind === 'zIndex' &&
            frames.some((frame) => frame.value.length !== 1 || !Number.isInteger(frame.value[0]))
          ) {
            throw new Error('Z-index keyframes require one integer value.');
          }
          if (
            ['pathProgress', 'textPathOffset', 'textPathDistance', 'textPathSpacing'].includes(action.kind) &&
            frames.some((frame) => frame.value.length !== 1)
          ) {
            throw new Error(`${action.kind} keyframes require one numeric value.`);
          }
          if (action.kind === 'textPathSpacing' && frames.some((frame) => frame.value[0]! < 0)) {
            throw new Error('textPathSpacing keyframes cannot be negative.');
          }
          action.keyframes = frames;
        }
        action.start = frames[0]!.time;
        action.duration = frames.at(-1)!.time - frames[0]!.time;
        if (action.duration <= 0) throw new Error('Keyframes must span a positive duration.');
      }
      if (this.reportAnimationConflict(action))
        throw new Error(this.animationMessage ?? 'The animation conflicts with another animation.');
      this.project.actions.push(action);
      this.selectedActionId = action.id;
      this.selectedKeyframeId = this.isKeyframedAction(action) ? (action.keyframes[0]?.id ?? null) : null;
      this.time = action.start;
      this.changed();
      if (ownsTransaction) this.endHistoryTransaction();
      return { id: action.id, kind: action.kind, target: action.target };
    } catch (error) {
      if (ownsTransaction) this.cancelHistoryTransaction();
      throw error;
    }
  }

  updateMcpAnimation(actionId: string, changes: Record<string, unknown>): Record<string, unknown> {
    const action = this.project.actions.find((item) => item.id === actionId);
    if (!action) throw new Error(`Animation ${actionId} does not exist.`);
    const keys = Object.keys(changes);
    if (!keys.length) throw new Error('At least one animation property is required.');
    if (action.locked && !(keys.length === 1 && changes['locked'] === false))
      throw new Error(`Animation ${actionId} is locked.`);
    const allowed = new Set(['start', 'duration', 'locked', 'ease', 'from', 'to']);
    if (keys.some((key) => !allowed.has(key)))
      throw new Error('Animation updates only accept start, duration, locked, ease, from, and to.');
    const ownsTransaction = !this.historyIsBusy;
    if (ownsTransaction) this.beginHistoryTransaction();
    try {
      const start = changes['start'] === undefined ? action.start : changes['start'];
      const duration = changes['duration'] === undefined ? action.duration : changes['duration'];
      if (
        typeof start !== 'number' ||
        typeof duration !== 'number' ||
        !Number.isFinite(start) ||
        !Number.isFinite(duration)
      ) {
        throw new Error('Animation start and duration must be finite numbers.');
      }
      if (start !== action.start || duration !== action.duration) {
        if (action.kind === 'move' || action.kind === 'point')
          throw new Error('Move and point animation timing must be edited through their keyframes.');
        this.changeActionTiming(actionId, start, duration);
        if (this.animationMessage) throw new Error(this.animationMessage);
      }
      if (Object.hasOwn(changes, 'locked')) {
        if (typeof changes['locked'] !== 'boolean') throw new Error('locked must be a boolean.');
        if (changes['locked'] !== Boolean(action.locked)) this.togglePositionLock(actionId);
      }
      if (action.kind !== 'move' && action.kind !== 'point') {
        if (changes['ease'] !== undefined) {
          if (action.kind === 'zIndex')
            throw new Error('Z-index keyframes use exact step interpolation; easing is not applicable.');
          if (!['linear', 'easeIn', 'easeOut', 'easeInOut'].includes(String(changes['ease'])))
            throw new Error('ease is not supported.');
          action.ease = changes['ease'] as EasingKind;
        }
        for (const endpoint of ['from', 'to'] as const) {
          const value = changes[endpoint];
          if (value === undefined) continue;
          if (
            !Array.isArray(value) ||
            value.length === 0 ||
            value.some((item) => typeof item !== 'number' || !Number.isFinite(item))
          ) {
            throw new Error(`${endpoint} must be a non-empty array of finite numbers.`);
          }
          if (action.kind === 'zIndex' && (value.length !== 1 || !Number.isInteger(value[0]))) {
            throw new Error(`Z-index ${endpoint} value must contain one integer.`);
          }
          if (action.kind === 'textPathSpacing' && value.some((item) => item < 0)) {
            throw new Error('textPathSpacing values cannot be negative.');
          }
          if (endpoint === 'from') action.from = [...value] as number[];
          else action.to = [...value] as number[];
          if (action.keyframes?.length) {
            const frame = endpoint === 'from' ? action.keyframes[0] : action.keyframes.at(-1);
            if (frame) frame.value = [...value] as number[];
          }
        }
      } else if (
        changes['ease'] !== undefined ||
        changes['from'] !== undefined ||
        changes['to'] !== undefined
      ) {
        throw new Error('Move and point animations do not accept easing or from/to values.');
      }
      if (keys.some((key) => key !== 'start' && key !== 'duration')) this.changed();
      if (ownsTransaction) this.endHistoryTransaction();
      return structuredClone(action) as unknown as Record<string, unknown>;
    } catch (error) {
      if (ownsTransaction) this.cancelHistoryTransaction();
      throw error;
    }
  }

  deleteMcpAnimation(actionId: string): void {
    const action = this.project.actions.find((item) => item.id === actionId);
    if (!action) throw new Error(`Animation ${actionId} does not exist.`);
    if (action.locked) throw new Error(`Animation ${actionId} is locked.`);
    this.removeAction(actionId);
  }

  updateMcpKeyframe(
    actionId: string,
    keyframeId: string,
    changes: { time?: number; value?: number[] },
  ): Record<string, unknown> {
    const action = this.project.actions.find((item) => item.id === actionId);
    if (!action || !('keyframes' in action) || !action.keyframes)
      throw new Error(`Animation ${actionId} does not have keyframes.`);
    const keyframe = action.keyframes.find((item) => item.id === keyframeId);
    if (!keyframe) throw new Error(`Keyframe ${keyframeId} does not exist in animation ${actionId}.`);
    if (action.locked) throw new Error(`Animation ${actionId} is locked.`);
    if (
      changes.value &&
      (changes.value.length !== keyframe.value.length ||
        changes.value.some((value) => !Number.isFinite(value)))
    ) {
      throw new Error(`Keyframe value must contain ${keyframe.value.length} finite number(s).`);
    }
    if (
      action.kind === 'zIndex' &&
      changes.value &&
      (changes.value.length !== 1 || !Number.isInteger(changes.value[0]))
    ) {
      throw new Error('Z-index keyframes require one integer value.');
    }
    if (action.kind === 'textPathSpacing' && changes.value?.some((value) => value < 0)) {
      throw new Error('textPathSpacing keyframes cannot be negative.');
    }
    const ownsTransaction = !this.historyIsBusy;
    if (ownsTransaction) this.beginHistoryTransaction();
    try {
      this.selectedId = action.target;
      this.selectedActionId = action.id;
      this.selectedKeyframeId = keyframe.id;
      if (changes.time !== undefined && changes.time !== keyframe.time) {
        this.moveAnimationKeyframe(action.id, keyframe.id, changes.time);
        if (keyframe.time !== Math.round(changes.time * this.project.fps) / this.project.fps) {
          throw new Error('Keyframe time conflicts with the animation range or another keyframe.');
        }
      }
      if (changes.value) keyframe.value = [...changes.value] as typeof keyframe.value;
      if (changes.value) this.changed();
      if (ownsTransaction) this.endHistoryTransaction();
      return structuredClone(keyframe) as unknown as Record<string, unknown>;
    } catch (error) {
      if (ownsTransaction) this.cancelHistoryTransaction();
      throw error;
    }
  }

  deleteMcpKeyframe(actionId: string, keyframeId: string): void {
    const action = this.project.actions.find((item) => item.id === actionId);
    if (
      !action ||
      !('keyframes' in action) ||
      !action.keyframes ||
      !action.keyframes.some((frame) => frame.id === keyframeId)
    ) {
      throw new Error(`Keyframe ${keyframeId} does not exist in animation ${actionId}.`);
    }
    if (action.locked) throw new Error(`Animation ${actionId} is locked.`);
    this.selectedId = action.target;
    this.selectedActionId = action.id;
    this.selectedKeyframeId = keyframeId;
    this.removeSelectedKeyframe();
  }

  runMcpBatch(commands: unknown[]): unknown {
    if (commands.length > 50) throw new Error('A batch may contain at most 50 commands.');
    if (this.historyIsBusy) throw new Error('Another history transaction is already active.');
    const initialRevision = this.projectRevision;
    this.beginHistoryTransaction();
    const objectAliases = new Map<string, string>();
    const animationAliases = new Map<string, string>();
    const created: Array<{ alias: string; id: string }> = [];
    try {
      const results: unknown[] = [];
      for (let index = 0; index < commands.length; index += 1) {
        const command = commands[index];
        if (!command || typeof command !== 'object' || Array.isArray(command))
          throw new Error(`Command ${index} must be an object.`);
        const record = command as Record<string, unknown>;
        if (record['type'] === 'create_object') {
          if (typeof record['alias'] !== 'string' || objectAliases.has(record['alias']))
            throw new Error(`Command ${index} has an invalid or duplicate alias.`);
          const properties =
            record['properties'] &&
            typeof record['properties'] === 'object' &&
            !Array.isArray(record['properties'])
              ? { ...(record['properties'] as Record<string, unknown>) }
              : undefined;
          if (properties) {
            for (const key of ['pathTargetId', 'textPathTargetId'] as const) {
              if (typeof properties[key] === 'string') {
                properties[key] = objectAliases.get(properties[key] as string) ?? properties[key];
              }
            }
          }
          const object = this.createMcpObject({
            kind: record['kind'] as SceneObjectKind,
            ...(typeof record['name'] === 'string' ? { name: record['name'] } : {}),
            ...(properties ? { properties } : {}),
          });
          objectAliases.set(record['alias'], object.id);
          created.push({ alias: record['alias'], id: object.id });
          results.push({ alias: record['alias'], id: object.id });
        } else if (record['type'] === 'update_object') {
          if (
            typeof record['object'] !== 'string' ||
            !record['changes'] ||
            typeof record['changes'] !== 'object' ||
            Array.isArray(record['changes'])
          )
            throw new Error(`Command ${index} has invalid update fields.`);
          const objectId = objectAliases.get(record['object']) ?? record['object'];
          const changes = { ...(record['changes'] as Record<string, unknown>) };
          for (const key of ['pathTargetId', 'textPathTargetId'] as const) {
            if (typeof changes[key] === 'string') {
              changes[key] = objectAliases.get(changes[key] as string) ?? changes[key];
            }
          }
          const object = this.updateMcpObject(objectId, changes);
          results.push({ id: object.id, updated: Object.keys(changes) });
        } else if (record['type'] === 'create_animation') {
          const alias = record['alias'];
          const objectRef = record['object'];
          const kind = record['kind'];
          if (typeof alias !== 'string' || objectAliases.has(alias) || animationAliases.has(alias))
            throw new Error(`Command ${index} has an invalid or duplicate alias.`);
          if (typeof objectRef !== 'string' || typeof kind !== 'string')
            throw new Error(`Command ${index} has invalid animation fields.`);
          const objectId = objectAliases.get(objectRef) ?? objectRef;
          const numericArray = (value: unknown, key: string): number[] | undefined => {
            if (value === undefined) return undefined;
            if (
              !Array.isArray(value) ||
              value.some((entry) => typeof entry !== 'number' || !Number.isFinite(entry))
            )
              throw new Error(`Command ${index} ${key} must be a finite numeric array.`);
            return value as number[];
          };
          const request: McpCreateAnimationRequest = {
            objectId,
            kind: kind as AnimationKind,
            ...(typeof record['start'] === 'number' ? { start: record['start'] } : {}),
            ...(typeof record['duration'] === 'number' ? { duration: record['duration'] } : {}),
            ...(numericArray(record['from'], 'from') ? { from: numericArray(record['from'], 'from') } : {}),
            ...(numericArray(record['to'], 'to') ? { to: numericArray(record['to'], 'to') } : {}),
            ...(record['ease'] === 'linear' ||
            record['ease'] === 'easeIn' ||
            record['ease'] === 'easeOut' ||
            record['ease'] === 'easeInOut'
              ? { ease: record['ease'] }
              : {}),
            ...(Array.isArray(record['keyframes'])
              ? { keyframes: record['keyframes'] as McpCreateAnimationRequest['keyframes'] }
              : {}),
          };
          const animation = this.createMcpAnimation(request);
          animationAliases.set(alias, animation.id);
          created.push({ alias, id: animation.id });
          results.push({ alias, id: animation.id, kind: animation.kind, target: animation.target });
        } else if (record['type'] === 'update_animation') {
          if (
            typeof record['animation'] !== 'string' ||
            !record['changes'] ||
            typeof record['changes'] !== 'object' ||
            Array.isArray(record['changes'])
          )
            throw new Error(`Command ${index} has invalid animation update fields.`);
          const actionId = animationAliases.get(record['animation']) ?? record['animation'];
          results.push(this.updateMcpAnimation(actionId, record['changes'] as Record<string, unknown>));
        } else if (record['type'] === 'delete_animation') {
          if (typeof record['animation'] !== 'string')
            throw new Error(`Command ${index} has invalid animation reference.`);
          const actionId = animationAliases.get(record['animation']) ?? record['animation'];
          this.deleteMcpAnimation(actionId);
          results.push({ deleted: actionId });
        } else if (record['type'] === 'delete_object') {
          if (typeof record['object'] !== 'string')
            throw new Error(`Command ${index} has an invalid object reference.`);
          const objectId = objectAliases.get(record['object']) ?? record['object'];
          this.deleteMcpObject(objectId);
          results.push({ deleted: objectId });
        } else throw new Error(`Command ${index} uses an unsupported command type.`);
      }
      this.endHistoryTransaction();
      return { created, results, revision: this.projectRevision };
    } catch (error) {
      this.cancelHistoryTransaction();
      this.projectRevision = initialRevision;
      throw error;
    }
  }

  async renderMcpFrame(
    time: number,
    maxWidth: number,
    maxHeight: number,
    preserveTransparency: boolean,
  ): Promise<{ data: string; width: number; height: number }> {
    validateMcpPreviewSize(maxWidth, maxHeight);
    const frame = await this.renderMcpPixels(time);
    const image = canvasFromPixels(frame.pixels, frame.width, frame.height);
    const scale = Math.min(1, maxWidth / frame.width, maxHeight / frame.height);
    const width = Math.max(1, Math.round(frame.width * scale));
    const height = Math.max(1, Math.round(frame.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Unable to allocate the preview image canvas.');
    if (!preserveTransparency) {
      context.fillStyle = '#000000';
      context.fillRect(0, 0, width, height);
    }
    context.drawImage(image, 0, 0, width, height);
    return { data: canvas.toDataURL('image/png'), width, height };
  }

  async renderMcpContactSheet(
    times: number[],
    maxWidth: number,
    maxHeight: number,
  ): Promise<{ data: string; width: number; height: number; times: number[] }> {
    validateMcpPreviewSize(maxWidth, maxHeight);
    const frames = [] as Array<{ time: number; canvas: HTMLCanvasElement }>;
    for (const time of times) {
      const frame = await this.renderMcpPixels(time);
      frames.push({ time, canvas: canvasFromPixels(frame.pixels, frame.width, frame.height) });
    }
    const columns = Math.min(4, frames.length);
    const rows = Math.ceil(frames.length / columns);
    const cellWidth = Math.floor(maxWidth / columns);
    const cellHeight = Math.floor(maxHeight / rows);
    const labelHeight = Math.min(24, Math.max(18, Math.floor(cellHeight * 0.12)));
    const canvas = document.createElement('canvas');
    canvas.width = cellWidth * columns;
    canvas.height = cellHeight * rows;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Unable to allocate the contact sheet canvas.');
    context.fillStyle = '#17171d';
    context.fillRect(0, 0, canvas.width, canvas.height);
    for (let index = 0; index < frames.length; index += 1) {
      const frame = frames[index];
      if (!frame) continue;
      const imageWidth = Math.max(1, Math.floor(cellWidth - 8));
      const imageHeight = Math.max(1, Math.floor(cellHeight - labelHeight - 8));
      const scale = Math.min(imageWidth / frame.canvas.width, imageHeight / frame.canvas.height);
      const drawWidth = frame.canvas.width * scale;
      const drawHeight = frame.canvas.height * scale;
      const x = (index % columns) * cellWidth + (cellWidth - drawWidth) / 2;
      const y = Math.floor(index / columns) * cellHeight + labelHeight + (imageHeight - drawHeight) / 2 + 4;
      context.drawImage(frame.canvas, x, y, drawWidth, drawHeight);
      context.fillStyle = '#eeeeef';
      context.font = '12px sans-serif';
      context.fillText(
        `${frame.time.toFixed(3)} s`,
        (index % columns) * cellWidth + 6,
        Math.floor(index / columns) * cellHeight + 16,
      );
    }
    return {
      data: canvas.toDataURL('image/png'),
      width: canvas.width,
      height: canvas.height,
      times: [...times],
    };
  }

  private getMcpPreviewSession(): Promise<VideoFrameSession> {
    const current = this.mcpPreviewSession;
    if (
      current &&
      current.project === this.project &&
      current.width === this.project.width &&
      current.height === this.project.height
    ) {
      return current.promise;
    }
    this.releaseMcpPreviewSession();
    const project = this.project;
    const session = {
      project,
      width: project.width,
      height: project.height,
      promise: this.renderer.createVideoFrameSession(project, project.width, project.height, null),
    };
    this.mcpPreviewSession = session;
    void session.promise.catch(() => {
      if (this.mcpPreviewSession === session) this.mcpPreviewSession = undefined;
    });
    return session.promise;
  }

  private releaseMcpPreviewSession(): void {
    const current = this.mcpPreviewSession;
    if (!current) return;
    this.mcpPreviewSession = undefined;
    void current.promise.then((session) => session.destroy()).catch(() => undefined);
  }

  private async renderMcpPixels(
    time: number,
  ): Promise<{ pixels: Uint8Array; width: number; height: number }> {
    const width = this.project.width;
    const height = this.project.height;
    try {
      const session = await this.withMcpPreviewTimeout(this.getMcpPreviewSession(), 'setup');
      const pixels = await this.withMcpPreviewTimeout(session.render(time), 'render');
      return { pixels, width, height };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown preview failure.';
      console.warn(`[LAE MCP preview] Frame at ${time}s failed: ${message}`);
      this.releaseMcpPreviewSession();
      throw new Error(`MCP preview frame at ${time}s failed: ${message}`, { cause: error });
    }
  }

  private async withMcpPreviewTimeout<T>(operation: Promise<T>, phase: 'setup' | 'render'): Promise<T> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        operation,
        new Promise<never>((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error(`Preview ${phase} exceeded the 30-second MCP frame limit.`)),
            30_000,
          );
        }),
      ]);
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  createMcpProject(settings: McpProjectSettings): Record<string, unknown> {
    validateMcpProjectSettings(settings);
    if (this.historyIsBusy) throw new Error('Another history transaction is already active.');
    this.beginHistoryTransaction();
    try {
      if (!this.newProject())
        throw new Error('Project creation was cancelled because the current project has unsaved changes.');
      if (settings.name) this.project.name = settings.name.trim();
      if (settings.width !== undefined) this.project.width = settings.width;
      if (settings.height !== undefined) this.project.height = settings.height;
      if (settings.fps !== undefined) this.project.fps = settings.fps;
      if (settings.duration !== undefined) this.changeProjectDuration(settings.duration);
      if (settings.backgroundColor !== undefined) this.project.backgroundColor = settings.backgroundColor;
      this.changed();
      this.endHistoryTransaction();
      return this.mcpProjectSummary();
    } catch (error) {
      this.cancelHistoryTransaction();
      throw error;
    }
  }

  updateMcpProject(changes: Record<string, unknown>): Record<string, unknown> {
    const settings = parseMcpProjectChanges(changes);
    validateMcpProjectSettings(settings);
    if (this.historyIsBusy) throw new Error('Finish the current editor gesture before updating the project.');
    this.beginHistoryTransaction();
    try {
      if (settings.name !== undefined) this.project.name = settings.name.trim();
      if (settings.width !== undefined) this.project.width = settings.width;
      if (settings.height !== undefined) this.project.height = settings.height;
      if (settings.fps !== undefined) this.project.fps = settings.fps;
      if (settings.duration !== undefined) this.changeProjectDuration(settings.duration);
      if (settings.backgroundColor !== undefined) this.project.backgroundColor = settings.backgroundColor;
      this.changed();
      this.endHistoryTransaction();
      return this.mcpProjectSummary();
    } catch (error) {
      this.cancelHistoryTransaction();
      throw error;
    }
  }

  async saveMcpProject(): Promise<Record<string, unknown>> {
    if (!this.projectFileDestination) {
      this.setProjectFileFeedback('project.destinationRequired');
      return { status: 'destination-required', ...this.mcpProjectSummary() };
    }
    const projectId = this.projectSessionId;
    const projectSnapshot = this.serializeProject();
    const project = JSON.parse(projectSnapshot) as Project;
    const destination = this.projectFileDestination;
    let result: ProjectFileSaveResult;
    try {
      result = await this.projectFiles.saveProject(project, destination);
    } catch {
      result = { status: 'error', reason: 'write-failed' };
    }
    if (this.projectSessionId !== projectId)
      return {
        status: 'project-changed',
        projectId,
        currentProjectId: this.projectSessionId,
        dirty: this.dirty,
      };
    this.applyProjectSaveResult(result, projectSnapshot);
    return {
      status: result.status,
      ...(result.status === 'error' ? { reason: result.reason } : {}),
      ...(result.status === 'download-requested' ? { fileName: result.fileName } : {}),
      projectId,
      ...(result.status === 'saved' ? { savedRevision: this.projectRevision } : {}),
      revision: this.projectRevision,
      dirty: this.dirty,
    };
  }

  saveMcpProjectAs(): Record<string, unknown> {
    this.setProjectFileFeedback('project.mcpSaveAsNeedsUser');
    return { status: 'new-destination-required', ...this.mcpProjectSummary() };
  }

  async openMcpProject(): Promise<Record<string, unknown>> {
    if (!(await this.open()))
      throw new Error('Project opening was cancelled or failed; the current project remains active.');
    return this.mcpProjectSummary();
  }

  async loadMcpExample(): Promise<Record<string, unknown>> {
    if (!(await this.openShowcase()))
      throw new Error('The example project was not loaded; the current project remains active.');
    return this.mcpProjectSummary();
  }

  startMcpVideoExport(options: McpVideoExportRequest): { taskId: string; state: McpExportState } {
    if (
      [...this.mcpExportTasks.values()].some((task) =>
        ['starting', 'rendering', 'finalizing'].includes(task.state),
      )
    ) {
      throw new Error('A video export is already running.');
    }
    if (options.fileName.length > 200 || /[\\/\0]/.test(options.fileName)) {
      throw new Error('The export name must not contain path separators and must be at most 200 characters.');
    }
    const fps = options.fps ?? this.project.fps;
    if (!Number.isInteger(fps) || fps < 1 || fps > 240)
      throw new Error('Export FPS must be an integer between 1 and 240.');
    const settings: VideoExportSettings = {
      format: options.format,
      fileName: options.fileName,
      quality: options.quality,
      resolution: options.resolution,
      fps,
      backgroundColor: options.backgroundColor ?? this.project.backgroundColor ?? '#000000',
    };
    const task: McpExportTask = {
      id: crypto.randomUUID(),
      state: 'starting',
      progress: 0,
      generatedFrames: 0,
      totalFrames: this.videoExports.frameCount(this.project.duration, fps),
      cancelRequested: false,
    };
    this.mcpExportTasks.set(task.id, task);
    const exportProject = structuredClone(this.project);
    void this.videoExports
      .export(
        exportProject,
        this.renderer,
        settings,
        (outputPath, width, height, frameCount) => {
          task.state = 'rendering';
          task.outputPath = outputPath;
          task.totalFrames = frameCount;
          task.width = width;
          task.height = height;
        },
        (progress) => {
          task.state = progress.percent >= 99 ? 'finalizing' : 'rendering';
          task.progress = progress.percent;
          task.generatedFrames = progress.generatedFrames;
          task.totalFrames = progress.totalFrames;
        },
      )
      .then((result) => {
        if (!result) task.state = 'cancelled';
        else {
          task.state = 'succeeded';
          task.progress = 100;
          task.generatedFrames = result.frameCount;
          task.totalFrames = result.frameCount;
          task.result = result;
        }
      })
      .catch((error: unknown) => {
        task.state =
          task.cancelRequested || (error instanceof DOMException && error.name === 'AbortError')
            ? 'cancelled'
            : 'failed';
        task.error =
          task.state === 'cancelled'
            ? undefined
            : error instanceof Error
              ? error.message
              : 'Video export failed.';
      });
    return { taskId: task.id, state: task.state };
  }

  createMcpPointAnimation(request: McpPointAnimationRequest): Record<string, unknown> {
    const object = this.project.objects.find((item) => item.id === request.objectId);
    const point = object?.geometryPoints?.find((item) => item.id === request.pointId);
    if (!object || !point) throw new Error('The requested geometry point does not exist.');
    if (object.locked) throw new Error(`Object ${object.id} is locked.`);
    if (request.property !== 'position') {
      const handle = point[request.property];
      if (!handle || handle.id !== request.handleId)
        throw new Error('The requested tangent handle does not exist on the geometry point.');
    }
    const start = request.start ?? this.time;
    const duration = request.duration ?? Math.min(1, this.project.duration - start);
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(duration) ||
      start < 0 ||
      duration <= 0 ||
      start + duration > this.project.duration
    ) {
      throw new Error('Point animation start and duration must fit within the composition.');
    }
    if (request.keyframes?.some((frame) => frame.time < start || frame.time > start + duration)) {
      throw new Error('Point keyframe times must fall within the animation range.');
    }
    const ownsTransaction = !this.historyIsBusy;
    if (ownsTransaction) this.beginHistoryTransaction();
    try {
      this.setObjectSelection([object.id], object.id);
      this.selectedGeometryPointId = point.id;
      const previousActionIds = new Set(this.project.actions.map((action) => action.id));
      this.addPointAnimation({
        property: request.property,
        ...(request.handleId ? { handleId: request.handleId } : {}),
      });
      const action = this.project.actions.find(
        (item) =>
          item.kind === 'point' &&
          item.target === object.id &&
          item.pointId === point.id &&
          !previousActionIds.has(item.id),
      );
      if (!action || action.kind !== 'point')
        throw new Error('LAE did not create the requested point animation.');
      const firstValue = action.keyframes[0]?.value ?? [point.x, point.y];
      action.start = start;
      action.duration = duration;
      action.keyframes = request.keyframes
        ? request.keyframes
            .map((frame) => ({
              id: crypto.randomUUID(),
              time: frame.time,
              value: [...frame.value] as [number, number],
            }))
            .sort((a, b) => a.time - b.time)
        : createAnimationKeyframePair(start, start + duration, firstValue, firstValue);
      if (new Set(action.keyframes.map((frame) => frame.time)).size !== action.keyframes.length)
        throw new Error('Point animation keyframe times must be unique.');
      if (this.reportAnimationConflict(action))
        throw new Error(this.animationMessage ?? 'The point animation conflicts with another animation.');
      this.selectedActionId = action.id;
      this.selectedKeyframeId = action.keyframes[0]?.id ?? null;
      this.time = start;
      this.changed();
      if (ownsTransaction) this.endHistoryTransaction();
      return structuredClone(action) as unknown as Record<string, unknown>;
    } catch (error) {
      if (ownsTransaction) this.cancelHistoryTransaction();
      throw error;
    }
  }

  getMcpVideoExport(taskId: string): Record<string, unknown> {
    const task = this.mcpExportTasks.get(taskId);
    if (!task) throw new Error(`Video export task ${taskId} does not exist.`);
    return structuredClone(task) as unknown as Record<string, unknown>;
  }

  async cancelMcpVideoExport(taskId: string): Promise<Record<string, unknown>> {
    const task = this.mcpExportTasks.get(taskId);
    if (!task) throw new Error(`Video export task ${taskId} does not exist.`);
    if (!['starting', 'rendering', 'finalizing'].includes(task.state)) return this.getMcpVideoExport(taskId);
    task.cancelRequested = true;
    if (window.lae) await window.lae.cancelVideoExport();
    else await this.videoExports.cancelBrowserExport();
    task.state = 'cancelled';
    return this.getMcpVideoExport(taskId);
  }

  private mcpProjectSummary(): Record<string, unknown> {
    return {
      projectId: this.projectSessionId,
      revision: this.projectRevision,
      name: this.project.name,
      width: this.project.width,
      height: this.project.height,
      fps: this.project.fps,
      duration: this.project.duration,
      backgroundColor: this.project.backgroundColor ?? null,
      dirty: this.dirty,
    };
  }

  seekMcpTime(time: number): void {
    this.playing = false;
    this.seek(time);
  }

  performMcpSceneOperation(request: McpSceneOperationRequest): Record<string, unknown> {
    const ids = request.objectIds ?? this.selectedObjectIds;
    for (const id of ids) {
      if (!this.project.objects.some((object) => object.id === id))
        throw new Error(`Object ${id} does not exist.`);
    }
    if (request.operation !== 'paste') this.setObjectSelection(ids, ids.at(-1));
    const revision = this.projectRevision;
    if (request.operation === 'select') return { selectedObjectIds: [...this.selectedObjectIds] };
    if (request.operation === 'duplicate') {
      this.duplicateSelected();
      return { selectedObjectIds: [...this.selectedObjectIds], revision: this.projectRevision };
    }
    if (request.operation === 'copy') {
      this.copySelectedObjects();
      return { copied: ids.length };
    }
    if (request.operation === 'paste') {
      this.pasteObjects();
      return { selectedObjectIds: [...this.selectedObjectIds], revision: this.projectRevision };
    }
    if (request.operation === 'delete') {
      this.removeSelectedObjects();
      return { selectedObjectIds: [...this.selectedObjectIds], revision: this.projectRevision };
    }
    if (request.operation === 'align') {
      if (request.reference) this.setAlignmentReference(request.reference);
      this.alignSelectedObjects(request.alignment);
    } else if (request.operation === 'distribute') {
      this.distributeSelectedObjects(request.axis);
    } else if (request.operation === 'stack') {
      this.changeStacking(request.direction);
    } else if (request.operation === 'group') {
      if (request.groupOperation === 'create') this.groupSelectedObjects();
      else if (request.groupOperation === 'dissolve') this.dissolveSelectedGroup();
      else if (request.groupOperation === 'remove-from-group') this.removeSelectedFromGroup();
      else {
        if (ids.length !== 1 || !request.parentId)
          throw new Error('Reparent requires exactly one objectId and a parentId.');
        this.moveMemberIntoGroup({ id: ids[0]!, parentId: request.parentId });
        if (this.animationMessage) throw new Error(this.animationMessage);
      }
    }
    if (
      this.projectRevision === revision &&
      request.operation !== 'align' &&
      request.operation !== 'distribute' &&
      request.operation !== 'stack'
    ) {
      throw new Error(
        `LAE could not perform the requested ${request.operation} operation in the current selection.`,
      );
    }
    return { selectedObjectIds: [...this.selectedObjectIds], revision: this.projectRevision };
  }

  describeMcpGeometry(objectId: string, requestedTime?: number): Record<string, unknown> {
    const object = this.project.objects.find((item) => item.id === objectId);
    if (!object) throw new Error(`Object ${objectId} does not exist.`);
    const time = requestedTime ?? this.time;
    if (!Number.isFinite(time) || time < 0 || time > this.project.duration)
      throw new Error('Geometry time is outside the composition.');
    const evaluated = evaluateScene(this.project, time).find((item) => item.id === objectId);
    if (!evaluated) throw new Error(`Object ${objectId} is not present at this time.`);
    const bounds = this.compositionBounds(evaluated);
    return {
      objectId,
      time,
      closed: isClosedPathSupport(evaluated),
      length: isPathSupport(evaluated) ? pathLengthForObject(evaluated) : null,
      bounds,
      points: structuredClone(evaluated.geometryPoints ?? []),
    };
  }

  performMcpGeometryOperation(request: McpGeometryOperationRequest): Record<string, unknown> {
    const object = this.project.objects.find((item) => item.id === request.objectId);
    if (!object) throw new Error(`Object ${request.objectId} does not exist.`);
    if (!object.geometryPoints)
      throw new Error(`Object ${object.id} does not have editable geometry points.`);
    if (object.locked) throw new Error(`Object ${object.id} is locked.`);
    this.setObjectSelection([object.id], object.id);
    const revision = this.projectRevision;
    if (request.operation === 'set-point') {
      if (!object.geometryPoints.some((point) => point.id === request.pointId))
        throw new Error(`Geometry point ${request.pointId} does not exist.`);
      this.selectedGeometryPointId = request.pointId;
      const action = this.pointAnimationFor(object.id, request.pointId, 'position');
      this.selectedActionId = action?.id ?? null;
      this.selectedKeyframeId = action ? (this.keyframeAtTime(action, this.time)?.id ?? null) : null;
      this.updateSelectedPoint({
        ...(request.x === undefined ? {} : { x: request.x }),
        ...(request.y === undefined ? {} : { y: request.y }),
      });
      if (this.projectRevision === revision)
        throw new Error('The point was not changed; check its animation lock and the requested value.');
    } else if (request.operation === 'set-tangent') {
      const point = object.geometryPoints.find((item) => item.id === request.pointId);
      if (point?.[request.property]?.id !== request.handleId)
        throw new Error(`Tangent handle ${request.handleId} does not belong to point ${request.pointId}.`);
      this.selectedGeometryPointId = request.pointId;
      const action = this.tangentAnimationFor(object.id, point, request.property);
      this.selectedActionId = action?.id ?? null;
      this.selectedKeyframeId = action ? (this.keyframeAtTime(action, this.time)?.id ?? null) : null;
      this.updateSelectedTangent({
        handleId: request.handleId,
        property: request.property,
        ...(request.x === undefined ? {} : { x: request.x }),
        ...(request.y === undefined ? {} : { y: request.y }),
      });
      if (this.projectRevision === revision)
        throw new Error('The tangent was not changed; check its animation lock and the requested value.');
    } else if (request.operation === 'insert-point') {
      if (!['line', 'arrow', 'polyline', 'bezier', 'polygon'].includes(object.kind))
        throw new Error(`Point insertion is not supported for ${object.kind}.`);
      this.pointContextMenu = {
        left: 0,
        top: 0,
        kind: 'segment',
        segment: {
          startPointId: request.startPointId,
          endPointId: request.endPointId,
          progress: request.progress,
        },
      };
      this.insertGeometryPoint();
      if (this.projectRevision === revision)
        throw new Error(this.pointEditMessage || 'The point could not be inserted in the current geometry.');
    } else if (request.operation === 'delete-point') {
      if (!['polyline', 'bezier', 'polygon'].includes(object.kind))
        throw new Error(`Point deletion is not supported for ${object.kind}.`);
      if (!object.geometryPoints.some((point) => point.id === request.pointId))
        throw new Error(`Geometry point ${request.pointId} does not exist.`);
      const point = object.geometryPoints.find((item) => item.id === request.pointId)!;
      const pointAndHandleIds = new Set([point.id, point.incomingTangent?.id, point.outgoingTangent?.id]);
      const pointActions = this.project.actions.filter(
        (action) =>
          action.kind === 'point' &&
          action.target === object.id &&
          (action.pointId === point.id ||
            (action.handleId !== undefined && pointAndHandleIds.has(action.handleId))),
      );
      if (pointActions.some((action) => action.locked))
        throw new Error('The geometry point has a locked animation.');
      if (pointActions.length && !request.removePointAnimations)
        throw new Error('The point has animations; set removePointAnimations to true to delete them too.');
      this.removeGeometryPoint(request.pointId);
      if (this.projectRevision === revision)
        throw new Error(this.pointEditMessage || 'The point could not be deleted.');
    } else {
      const point = object.geometryPoints.find((item) => item.id === request.pointId);
      if (!point) throw new Error(`Geometry point ${request.pointId} does not exist.`);
      if (!point.incomingTangent || !point.outgoingTangent)
        throw new Error('Tangent mode requires a point with both tangent handles.');
      this.selectedGeometryPointId = request.pointId;
      this.requestTangentModeChange(request.mode);
      if (this.tangentModeConfirmation) {
        if (!request.confirmAnimatedChange) {
          this.cancelTangentModeChange();
          throw new Error(
            'Changing this tangent mode affects animated tangents; set confirmAnimatedChange to true.',
          );
        }
        this.confirmTangentModeChange();
      }
      if (this.projectRevision === revision) throw new Error('Tangent mode was not changed.');
    }
    this.render();
    this.changeDetector.detectChanges();
    return {
      objectId: object.id,
      revision: this.projectRevision,
      geometry: this.describeMcpGeometry(object.id),
    };
  }

  private defaultMcpObjectName(kind: SceneObjectKind): string {
    const names: Record<SceneObjectKind, string> = {
      empty: 'Empty layer',
      rect: 'Rectangle',
      circle: 'Ellipse',
      triangle: 'Triangle',
      polygon: 'Polygon',
      line: 'Line',
      polyline: 'Polyline',
      bezier: 'Bezier curve',
      arrow: 'Arrow',
      text: 'Text',
      image: 'Image',
      group: 'Group',
    };
    return names[kind];
  }

  private applyMcpObjectChanges(object: SceneObject, changes: Record<string, unknown>): void {
    const allowed = new Set([
      'name',
      'x',
      'y',
      'width',
      'height',
      'rotation',
      'scaleX',
      'scaleY',
      'opacity',
      'zIndex',
      'pivotX',
      'pivotY',
      'pivotLocked',
      'fillEnabled',
      'fillColor',
      'strokeEnabled',
      'strokeColor',
      'strokeWidth',
      'strokeStyle',
      'strokeProgress',
      'strokeDirection',
      'text',
      'color',
      'fontFamily',
      'visible',
      'locked',
      'lifetimeStart',
      'lifetimeEnd',
      'lifetimeEndLinked',
      'geometryPoints',
      'textAnimation',
      'pathTargetId',
      'pathProgress',
      'pathDirection',
      'pathOrientation',
      'textPathTargetId',
      'textPathAlignment',
      'textPathOffset',
      'textPathDistance',
      'textPathSpacing',
      'textPathReverse',
    ]);
    for (const [key, value] of Object.entries(changes)) {
      if (!allowed.has(key))
        throw new Error(
          `Property ${key} is not available for MCP updates; use the explicit transform operations for animated properties.`,
        );
      if (
        [
          'name',
          'fillColor',
          'strokeColor',
          'strokeStyle',
          'strokeDirection',
          'text',
          'color',
          'fontFamily',
          'pathDirection',
          'pathOrientation',
          'textPathAlignment',
        ].includes(key)
      ) {
        if (typeof value !== 'string') throw new Error(`${key} must be a string.`);
        if (key === 'name') object.name = value;
        else if (key === 'fillColor') object.fillColor = value;
        else if (key === 'strokeColor') object.strokeColor = value;
        else if (key === 'strokeStyle') {
          if (!['solid', 'dashed', 'dotted'].includes(value)) throw new Error('strokeStyle is invalid.');
          object.strokeStyle = value as SceneObject['strokeStyle'];
        } else if (key === 'strokeDirection') {
          if (!['normal', 'reverse'].includes(value)) throw new Error('strokeDirection is invalid.');
          object.strokeDirection = value as SceneObject['strokeDirection'];
        } else if (key === 'text') object.text = value;
        else if (key === 'color') object.color = value;
        else if (key === 'fontFamily') object.fontFamily = value;
        else if (key === 'pathDirection') {
          if (!['normal', 'reverse'].includes(value)) throw new Error('pathDirection is invalid.');
          object.pathDirection = value as SceneObject['pathDirection'];
        } else if (key === 'pathOrientation') {
          if (!['fixed', 'tangent'].includes(value)) throw new Error('pathOrientation is invalid.');
          object.pathOrientation = value as SceneObject['pathOrientation'];
        } else {
          if (!['start', 'center', 'end'].includes(value)) throw new Error('textPathAlignment is invalid.');
          object.textPathAlignment = value as SceneObject['textPathAlignment'];
        }
        continue;
      }
      if (
        [
          'pivotLocked',
          'fillEnabled',
          'strokeEnabled',
          'visible',
          'locked',
          'lifetimeEndLinked',
          'textPathReverse',
        ].includes(key)
      ) {
        if (typeof value !== 'boolean') throw new Error(`${key} must be a boolean.`);
        if (key === 'pivotLocked') object.pivotLocked = value;
        else if (key === 'fillEnabled') object.fillEnabled = value;
        else if (key === 'strokeEnabled') object.strokeEnabled = value;
        else if (key === 'visible') object.visible = value;
        else if (key === 'locked') object.locked = value;
        else if (key === 'lifetimeEndLinked') object.lifetimeEndLinked = value;
        else object.textPathReverse = value;
        continue;
      }
      if (typeof value === 'number') {
        if (!Number.isFinite(value)) throw new Error(`${key} must be finite.`);
        if (
          ['width', 'height', 'strokeWidth', 'strokeProgress', 'textPathSpacing'].includes(key) &&
          value < 0
        )
          throw new Error(`${key} cannot be negative.`);
        if (['scaleX', 'scaleY'].includes(key) && value <= 0)
          throw new Error(`${key} must be greater than zero.`);
        if (key === 'opacity' && (value < 0 || value > 1))
          throw new Error('opacity must be between zero and one.');
        if (key === 'zIndex' && !Number.isInteger(value)) throw new Error('zIndex must be an integer.');
        if (key === 'x') object.x = value;
        else if (key === 'y') object.y = value;
        else if (key === 'width') object.width = value;
        else if (key === 'height') object.height = value;
        else if (key === 'rotation') object.rotation = value;
        else if (key === 'scaleX') object.scaleX = value;
        else if (key === 'scaleY') object.scaleY = value;
        else if (key === 'opacity') object.opacity = value;
        else if (key === 'zIndex') object.zIndex = value;
        else if (key === 'pivotX') object.pivotX = value;
        else if (key === 'pivotY') object.pivotY = value;
        else if (key === 'strokeWidth') object.strokeWidth = value;
        else if (key === 'strokeProgress') object.strokeProgress = value;
        else if (key === 'lifetimeStart') object.lifetimeStart = value;
        else if (key === 'lifetimeEnd') object.lifetimeEnd = value;
        else if (key === 'textPathOffset') object.textPathOffset = value;
        else if (key === 'textPathDistance') object.textPathDistance = value;
        else if (key === 'textPathSpacing') object.textPathSpacing = value;
        else if (key === 'pathProgress') object.pathProgress = value;
        else throw new Error(`Property ${key} requires a different value type.`);
        continue;
      }
      if (key === 'geometryPoints' && Array.isArray(value)) {
        const ids = new Set<string>();
        for (const point of value) {
          if (!point || typeof point !== 'object' || Array.isArray(point))
            throw new Error('geometryPoints must contain point objects.');
          const candidate = point as Record<string, unknown>;
          if (
            typeof candidate['id'] !== 'string' ||
            ids.has(candidate['id']) ||
            typeof candidate['x'] !== 'number' ||
            !Number.isFinite(candidate['x']) ||
            typeof candidate['y'] !== 'number' ||
            !Number.isFinite(candidate['y'])
          )
            throw new Error('Each geometry point needs a unique stable id and finite x/y coordinates.');
          ids.add(candidate['id']);
        }
        object.geometryPoints = structuredClone(value) as SceneObject['geometryPoints'];
        continue;
      }
      if (key === 'textAnimation' && value && typeof value === 'object' && !Array.isArray(value)) {
        object.textAnimation = structuredClone(value) as SceneObject['textAnimation'];
        continue;
      }
      if (key === 'pathTargetId' || key === 'textPathTargetId') {
        if (value !== null && typeof value !== 'string')
          throw new Error(`${key} must be an object ID or null.`);
        const target =
          typeof value === 'string' ? this.project.objects.find((item) => item.id === value) : undefined;
        if (typeof value === 'string' && !target) throw new Error(`Path target ${value} does not exist.`);
        if (target && !isPathSupport(target))
          throw new Error(`Object ${value as string} is not a path support.`);
        if (key === 'pathTargetId') {
          if (typeof value === 'string' && pathAssociationWouldCycle(this.project.objects, object.id, value))
            throw new Error('The path association would create a dependency cycle.');
          if (value === null) delete object.pathTargetId;
          else object.pathTargetId = value as string;
        } else {
          if (object.kind !== 'text') throw new Error('Text on Path associations require a text object.');
          if (typeof value === 'string' && pathAssociationWouldCycle(this.project.objects, object.id, value))
            throw new Error('The Text on Path association would create a dependency cycle.');
          if (value === null) delete object.textPathTargetId;
          else object.textPathTargetId = value as string;
        }
        continue;
      }
      throw new Error(`Property ${key} has an invalid value.`);
    }
  }
  addText() {
    this.addObject('text');
  }
  assignContent(kind: SceneObjectKind): void {
    const object = this.selected;
    if (!object || object.kind !== 'empty' || kind === 'empty') return;
    if (kind === 'image') {
      this.openImagePicker(object.id);
      return;
    }
    object.kind = kind;
    object.text = kind === 'text' ? this.i18n.translate('object.defaultTextContent') : '';
    object.color = kind === 'text' ? '#ffffff' : kind === 'circle' ? '#53dbb1' : '#8b75ff';
    delete object.src;
    this.changed();
  }

  private openImagePicker(targetId: string | null = null): void {
    this.imageAssignmentTarget = targetId;
    this.imageInputRef.nativeElement.click();
  }
  openImagePickerFromToolbar(): void {
    this.openImagePicker();
  }
  cancelImageImport(): void {
    this.imageAssignmentTarget = null;
  }
  remove(id: string) {
    if (
      this.textEditSession &&
      (id === this.textEditSession.objectId || this.descendantIds(id).includes(this.textEditSession.objectId))
    ) {
      this.finishTextEditing(true);
    }
    const removedIds = new Set([id, ...this.descendantIds(id)]);
    if (!this.confirmGroupRemoval(removedIds)) return;
    this.beginHistoryTransaction();
    this.project.objects = this.project.objects.filter((object) => !removedIds.has(object.id));
    this.project.actions = this.project.actions.filter((action) => !removedIds.has(action.target));
    if (this.selectedObjectIds.some((selectedId) => removedIds.has(selectedId))) {
      this.setObjectSelection(this.selectedObjectIds.filter((selectedId) => !removedIds.has(selectedId)));
      this.selectedActionId = null;
      this.selectedKeyframeId = null;
    }
    this.changed();
    this.endHistoryTransaction();
  }
  toggleVisible(o: SceneObject) {
    o.visible = !o.visible;
    this.changed();
  }
  toggleLock(object: SceneObject) {
    object.locked = !object.locked;
    this.changed();
  }
  duplicateObject(id: string) {
    this.duplicateObjects([id]);
  }
  duplicateSelected(): void {
    this.duplicateObjects(this.selectedObjectIds);
  }

  private descendantIds(parentId: string): string[] {
    const result = new Set<string>();
    const pending = [parentId];
    while (pending.length > 0) {
      const current = pending.pop()!;
      for (const child of this.project.objects) {
        if (child.parentId !== current || result.has(child.id)) continue;
        result.add(child.id);
        if (child.kind === 'group') pending.push(child.id);
      }
    }
    return [...result];
  }

  private selectedHierarchyRoots(ids: readonly string[]): SceneObject[] {
    const selected = new Set(ids);
    const byId = new Map(this.project.objects.map((object) => [object.id, object]));
    return this.project.objects.filter((object) => {
      if (!selected.has(object.id)) return false;
      let parentId = object.parentId;
      const visited = new Set<string>();
      while (parentId && !visited.has(parentId)) {
        if (selected.has(parentId)) return false;
        visited.add(parentId);
        parentId = byId.get(parentId)?.parentId ?? undefined;
      }
      return true;
    });
  }

  private hierarchyClosure(roots: readonly SceneObject[]): SceneObject[] {
    const included = new Set(roots.map((object) => object.id));
    let changed = true;
    while (changed) {
      changed = false;
      for (const object of this.project.objects) {
        if (object.parentId && included.has(object.parentId) && !included.has(object.id)) {
          included.add(object.id);
          changed = true;
        }
      }
    }
    return this.project.objects.filter((object) => included.has(object.id));
  }

  private parentLocalPoint(point: { x: number; y: number }, parent?: SceneObject): { x: number; y: number } {
    if (!parent || parent.kind !== 'group') return point;
    const state = evaluateScene(this.project, this.time).find((object) => object.id === parent.id) ?? parent;
    const pivotLocalX = (state.width * (state.pivotX ?? 50)) / 100 - state.width / 2;
    const pivotLocalY = (state.height * (state.pivotY ?? 50)) / 100 - state.height / 2;
    const dx = point.x - state.x - (state.pivotOffsetX ?? 0);
    const dy = point.y - state.y - (state.pivotOffsetY ?? 0);
    const radians = (state.rotation * Math.PI) / 180;
    return {
      x: pivotLocalX + (dx * Math.cos(radians) + dy * Math.sin(radians)) / state.scaleX,
      y: pivotLocalY + (-dx * Math.sin(radians) + dy * Math.cos(radians)) / state.scaleY,
    };
  }

  private parentLocalVector(
    vector: { x: number; y: number },
    parent?: SceneObject,
  ): { x: number; y: number } {
    if (!parent || parent.kind !== 'group') return vector;
    const radians = (parent.rotation * Math.PI) / 180;
    const unrotatedX = vector.x * Math.cos(radians) + vector.y * Math.sin(radians);
    const unrotatedY = -vector.x * Math.sin(radians) + vector.y * Math.cos(radians);
    return {
      x: Math.abs(parent.scaleX) > 1e-8 ? unrotatedX / parent.scaleX : 0,
      y: Math.abs(parent.scaleY) > 1e-8 ? unrotatedY / parent.scaleY : 0,
    };
  }

  private parentWorldVector(
    vector: { x: number; y: number },
    parent?: SceneObject,
  ): { x: number; y: number } {
    if (!parent || parent.kind !== 'group') return vector;
    const state = evaluateScene(this.project, this.time).find((object) => object.id === parent.id) ?? parent;
    const radians = (state.rotation * Math.PI) / 180;
    const scaledX = vector.x * state.scaleX;
    const scaledY = vector.y * state.scaleY;
    return {
      x: scaledX * Math.cos(radians) - scaledY * Math.sin(radians),
      y: scaledX * Math.sin(radians) + scaledY * Math.cos(radians),
    };
  }

  groupSelectedObjects(): void {
    const roots = this.selectedHierarchyRoots(this.selectedObjectIds);
    if (roots.length < 2) return;
    const parentId = roots[0]?.parentId ?? null;
    if (roots.some((object) => (object.parentId ?? null) !== parentId)) {
      this.animationMessage = this.i18n.translate('errors.unsupportedHierarchy');
      this.changeDetector.detectChanges();
      return;
    }
    const siblings = this.project.objects.filter((object) => (object.parentId ?? null) === parentId);
    const indices = roots.map((object) => siblings.indexOf(object)).sort((first, second) => first - second);
    if (indices.some((index, offset) => offset > 0 && index !== indices[offset - 1]! + 1)) {
      this.animationMessage = this.i18n.translate('errors.contiguousGrouping');
      this.changeDetector.detectChanges();
      return;
    }

    const evaluated = evaluateScene(this.project, this.time);
    const parent = parentId ? this.project.objects.find((object) => object.id === parentId) : undefined;
    const points = roots.flatMap((object) => {
      const bounds = this.renderer.getObjectScreenBounds(
        evaluated.find((item) => item.id === object.id) ?? object,
      );
      return [
        { x: bounds.left, y: bounds.top },
        { x: bounds.right, y: bounds.top },
        { x: bounds.right, y: bounds.bottom },
        { x: bounds.left, y: bounds.bottom },
      ].map((screen) => this.parentLocalPoint(this.screenToComposition(screen.x, screen.y), parent));
    });
    const left = Math.min(...points.map((point) => point.x));
    const top = Math.min(...points.map((point) => point.y));
    const right = Math.max(...points.map((point) => point.x));
    const bottom = Math.max(...points.map((point) => point.y));
    const centerX = (left + right) / 2;
    const centerY = (top + bottom) / 2;
    const group: SceneObject = {
      id: crypto.randomUUID(),
      name: this.uniqueGroupName(),
      kind: 'group',
      ...(parentId ? { parentId } : {}),
      x: centerX,
      y: centerY,
      width: Math.max(1, right - left),
      height: Math.max(1, bottom - top),
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      pivotX: 50,
      pivotY: 50,
      pivotLocked: true,
      lifetimeStart: 0,
      lifetimeEndLinked: true,
      opacity: 1,
      color: '#ffffff',
      text: '',
      visible: true,
      locked: false,
    };

    this.beginHistoryTransaction();
    const rootIds = new Set(roots.map((object) => object.id));
    const insertionIndex = Math.min(...roots.map((object) => this.project.objects.indexOf(object)));
    for (const object of roots) {
      object.parentId = group.id;
      object.x -= centerX;
      object.y -= centerY;
    }
    for (const action of this.project.actions) {
      if (action.kind !== 'move' || !rootIds.has(action.target)) continue;
      action.keyframes = action.keyframes.map((keyframe) => ({
        ...keyframe,
        value: [keyframe.value[0] - centerX, keyframe.value[1] - centerY],
      }));
    }
    this.project.objects.splice(insertionIndex, 0, group);
    this.setObjectSelection([group.id], group.id);
    this.selectedActionId = null;
    this.selectedKeyframeId = null;
    this.animationMessage = null;
    this.changed();
    this.endHistoryTransaction();
  }

  private uniqueGroupName(): string {
    const names = new Set(this.project.objects.map((object) => object.name));
    let index = 1;
    const prefix = this.i18n.translate('object.groupPrefix');
    while (names.has(`${prefix} ${index}`)) index += 1;
    return `${prefix} ${index}`;
  }

  dissolveSelectedGroup(): void {
    const group = this.selected;
    if (!group || group.kind !== 'group') return;
    if (group.clipContent) {
      this.animationMessage = this.i18n.translate('clips.cannotUngroup');
      this.changeDetector.detectChanges();
      return;
    }
    const children = this.project.objects.filter((object) => object.parentId === group.id);
    if (this.project.actions.some((action) => action.target === group.id)) {
      this.animationMessage = this.i18n.translate('errors.animatedGroup');
      this.changeDetector.detectChanges();
      return;
    }
    if (
      !group.visible ||
      (group.lifetimeStart ?? 0) !== 0 ||
      group.lifetimeEndLinked === false ||
      Math.abs(group.scaleX - group.scaleY) > 1e-8
    ) {
      this.animationMessage = this.i18n.translate('errors.dissolveInherited');
      this.changeDetector.detectChanges();
      return;
    }
    if (
      Math.abs(group.rotation) > 1e-8 &&
      this.project.actions.some(
        (action) =>
          children.some((child) => child.id === action.target) &&
          (action.kind === 'bounce' || action.kind === 'shake'),
      )
    ) {
      this.animationMessage = this.i18n.translate('errors.dissolveDirectional');
      this.changeDetector.detectChanges();
      return;
    }

    const angle = (group.rotation * Math.PI) / 180;
    const pivotX = (group.width * (group.pivotX ?? 50)) / 100 - group.width / 2;
    const pivotY = (group.height * (group.pivotY ?? 50)) / 100 - group.height / 2;
    const translationX = group.x + (group.pivotOffsetX ?? 0);
    const translationY = group.y + (group.pivotOffsetY ?? 0);
    const transformPoint = (x: number, y: number) => {
      const dx = (x - pivotX) * group.scaleX;
      const dy = (y - pivotY) * group.scaleY;
      return {
        x: translationX + dx * Math.cos(angle) - dy * Math.sin(angle),
        y: translationY + dx * Math.sin(angle) + dy * Math.cos(angle),
      };
    };
    const transformVector = (x: number, y: number) => ({
      x: group.scaleX * x * Math.cos(angle) - group.scaleY * y * Math.sin(angle),
      y: group.scaleX * x * Math.sin(angle) + group.scaleY * y * Math.cos(angle),
    });

    this.beginHistoryTransaction();
    for (const child of children) {
      const position = transformPoint(child.x, child.y);
      const pivotOffset = transformVector(child.pivotOffsetX ?? 0, child.pivotOffsetY ?? 0);
      child.x = position.x;
      child.y = position.y;
      child.pivotOffsetX = pivotOffset.x;
      child.pivotOffsetY = pivotOffset.y;
      child.rotation += group.rotation;
      child.scaleX *= group.scaleX;
      child.scaleY *= group.scaleY;
      child.opacity *= group.opacity;
      child.parentId = group.parentId ?? null;
      for (const action of this.project.actions.filter((item) => item.target === child.id)) {
        if (action.kind === 'move') {
          action.keyframes = action.keyframes.map((keyframe) => {
            const point = transformPoint(keyframe.value[0], keyframe.value[1]);
            return { ...keyframe, value: [point.x, point.y] };
          });
        } else if (action.kind === 'rotate') {
          action.from = action.from.map((value) => value + group.rotation);
          action.to = action.to.map((value) => value + group.rotation);
          if (action.keyframes)
            action.keyframes = action.keyframes.map((keyframe) => ({
              ...keyframe,
              value: keyframe.value.map((value) => value + group.rotation),
            }));
        } else if (action.kind === 'scale') {
          action.from = action.from.map((value) => value * group.scaleX);
          action.to = action.to.map((value) => value * group.scaleX);
          if (action.keyframes)
            action.keyframes = action.keyframes.map((keyframe) => ({
              ...keyframe,
              value: keyframe.value.map((value) => value * group.scaleX),
            }));
        } else if (action.kind === 'fade') {
          action.from = action.from.map((value) => value * group.opacity);
          action.to = action.to.map((value) => value * group.opacity);
          if (action.keyframes)
            action.keyframes = action.keyframes.map((keyframe) => ({
              ...keyframe,
              value: keyframe.value.map((value) => value * group.opacity),
            }));
        } else if (action.kind === 'pulse') {
          action.from = action.from.map((value) => value * group.scaleX);
          action.to = action.to.map((value) => value * group.scaleX);
        }
      }
    }
    this.project.objects = this.project.objects.filter((object) => object.id !== group.id);
    this.project.actions = this.project.actions.filter((action) => action.target !== group.id);
    this.setObjectSelection(
      children.map((child) => child.id),
      children.at(-1)?.id,
    );
    this.selectedActionId = null;
    this.selectedKeyframeId = null;
    this.animationMessage = null;
    this.changed();
    this.endHistoryTransaction();
  }

  private duplicateObjects(sourceIds: readonly string[]): void {
    const roots = this.selectedHierarchyRoots(sourceIds);
    if (roots.length === 0) return;
    const sources = this.hierarchyClosure(roots);
    const sourceIdsSet = new Set(sources.map((object) => object.id));
    this.beginHistoryTransaction();
    const copies = this.cloneObjects(
      sources,
      this.project.actions.filter((action) => sourceIdsSet.has(action.target)),
    );
    const lastSourceIndex = Math.max(...sources.map((object) => this.project.objects.indexOf(object)));
    this.project.objects.splice(lastSourceIndex + 1, 0, ...copies.objects);
    this.project.actions.push(...copies.actions);
    this.setObjectSelection(copies.rootIds, copies.rootIds.at(-1));
    this.selectedActionId = null;
    this.selectedKeyframeId = null;
    this.animationMessage = null;
    this.changed();
    this.endHistoryTransaction();
  }

  private cloneObjects(
    sourceObjects: readonly SceneObject[],
    sourceActions: readonly AnimationAction[],
    offset = 20,
  ): { objects: SceneObject[]; actions: AnimationAction[]; rootIds: string[] } {
    const idMap = new Map(sourceObjects.map((object) => [object.id, crypto.randomUUID()]));
    const includedIds = new Set(idMap.keys());
    const roots = sourceObjects.filter((object) => !object.parentId || !includedIds.has(object.parentId));
    const rootIds = roots.map((object) => idMap.get(object.id)!);
    const rootSourceIds = new Set(roots.map((object) => object.id));
    const internalIds = new Map<string, string>();
    const reservedNames = new Set(this.project.objects.map((object) => object.name));
    const objects = sourceObjects.map((source) => {
      const copy = structuredClone(source);
      copy.id = idMap.get(source.id)!;
      if (source.clipContent) copy.clipContent = remapAnimatedClipIds(source.clipContent);
      if (source.parentId && idMap.has(source.parentId)) copy.parentId = idMap.get(source.parentId)!;
      else if (source.parentId && !this.project.objects.some((object) => object.id === source.parentId))
        delete copy.parentId;
      copy.name = this.uniqueCopyName(source.name, reservedNames);
      reservedNames.add(copy.name);
      if (rootSourceIds.has(source.id)) {
        copy.x += offset;
        copy.y += offset;
      }
      for (const point of copy.geometryPoints ?? []) {
        internalIds.set(point.id, crypto.randomUUID());
        if (point.incomingTangent) internalIds.set(point.incomingTangent.id, crypto.randomUUID());
        if (point.outgoingTangent) internalIds.set(point.outgoingTangent.id, crypto.randomUUID());
      }
      for (const point of copy.geometryPoints ?? []) {
        point.id = internalIds.get(point.id)!;
        if (point.incomingTangent) point.incomingTangent.id = internalIds.get(point.incomingTangent.id)!;
        if (point.outgoingTangent) point.outgoingTangent.id = internalIds.get(point.outgoingTangent.id)!;
      }
      return copy;
    });
    for (const copy of objects) {
      if (copy.pathTargetId && idMap.has(copy.pathTargetId)) {
        copy.pathTargetId = idMap.get(copy.pathTargetId)!;
      }
      if (copy.textPathTargetId && idMap.has(copy.textPathTargetId)) {
        copy.textPathTargetId = idMap.get(copy.textPathTargetId)!;
      }
    }
    const actions = sourceActions.flatMap((source): AnimationAction[] => {
      const target = idMap.get(source.target);
      if (!target) return [];
      const copy = structuredClone(source);
      copy.id = crypto.randomUUID();
      copy.target = target;
      if (copy.kind === 'point') {
        copy.pointId = internalIds.get(copy.pointId) ?? copy.pointId;
        if (copy.handleId) copy.handleId = internalIds.get(copy.handleId) ?? copy.handleId;
      }
      if (copy.kind === 'move' && rootSourceIds.has(source.target)) {
        copy.keyframes = copy.keyframes.map((keyframe) => ({
          id: crypto.randomUUID(),
          time: keyframe.time,
          value: [keyframe.value[0] + offset, keyframe.value[1] + offset],
        }));
      } else if (copy.keyframes) {
        copy.keyframes = copy.keyframes.map((keyframe) => ({ ...keyframe, id: crypto.randomUUID() }));
      }
      return [copy];
    });
    return { objects, actions, rootIds };
  }

  private uniqueCopyName(
    name: string,
    used: ReadonlySet<string> = new Set(this.project.objects.map((object) => object.name)),
  ): string {
    const base = `${name} ${this.i18n.translate('object.copySuffix')}`;
    if (!used.has(base)) return base;
    let suffix = 2;
    while (used.has(`${base} ${suffix}`)) suffix += 1;
    return `${base} ${suffix}`;
  }

  copySelectedObjects(): void {
    const objects = this.hierarchyClosure(this.selectedHierarchyRoots(this.selectedObjectIds));
    const ids = new Set(objects.map((object) => object.id));
    if (objects.length === 0) return;
    this.objectClipboard = {
      objects: structuredClone(objects),
      actions: structuredClone(this.project.actions.filter((action) => ids.has(action.target))),
    };
  }

  cutSelectedObjects(): void {
    this.copySelectedObjects();
    this.removeSelectedObjects();
  }

  pasteObjects(): void {
    if (!this.objectClipboard || this.objectClipboard.objects.length === 0) return;
    this.beginHistoryTransaction();
    const copies = this.cloneObjects(this.objectClipboard.objects, this.objectClipboard.actions);
    this.project.objects.push(...copies.objects);
    this.project.actions.push(...copies.actions);
    this.setObjectSelection(copies.rootIds, copies.rootIds.at(-1));
    this.selectedActionId = null;
    this.selectedKeyframeId = null;
    this.changed();
    this.endHistoryTransaction();
  }

  removeSelectedObjects(): void {
    const roots = this.selectedHierarchyRoots(this.selectedObjectIds);
    const ids = new Set(this.hierarchyClosure(roots).map((object) => object.id));
    if (ids.size === 0) return;
    if (this.textEditSession && ids.has(this.textEditSession.objectId)) this.finishTextEditing(true);
    if (!this.confirmGroupRemoval(ids)) return;
    this.beginHistoryTransaction();
    const evaluated = new Map(evaluateScene(this.project, this.time).map((object) => [object.id, object]));
    for (const object of this.project.objects) {
      if (!ids.has(object.id) && object.textPathTargetId && ids.has(object.textPathTargetId)) {
        delete object.textPathTargetId;
      }
      if (ids.has(object.id) || !object.pathTargetId || !ids.has(object.pathTargetId)) continue;
      const current = evaluated.get(object.id);
      const parent = object.parentId ? evaluated.get(object.parentId) : undefined;
      const hasPositionAnimation = this.project.actions.some(
        (action) => action.target === object.id && action.kind === 'move',
      );
      if (!hasPositionAnimation && current) {
        const position = this.parentLocalPoint(
          { x: current.x + (current.pivotOffsetX ?? 0), y: current.y + (current.pivotOffsetY ?? 0) },
          parent,
        );
        object.x = position.x;
        object.y = position.y;
      }
      delete object.pathTargetId;
    }
    this.project.objects = this.project.objects.filter((object) => !ids.has(object.id));
    this.project.actions = this.project.actions.filter((action) => !ids.has(action.target));
    this.setObjectSelection([]);
    this.selectedActionId = null;
    this.selectedKeyframeId = null;
    this.changed();
    this.endHistoryTransaction();
  }

  private confirmGroupRemoval(removedIds: ReadonlySet<string>): boolean {
    const groups = this.project.objects.filter(
      (object) => object.kind === 'group' && removedIds.has(object.id),
    );
    const removedDescendantIds = new Set<string>();
    for (const group of groups) {
      for (const id of this.descendantIds(group.id)) {
        if (removedIds.has(id)) removedDescendantIds.add(id);
      }
    }
    if (removedDescendantIds.size === 0) return true;
    const groupNames = groups.map((group) => `« ${group.name} »`).join(', ');
    return window.confirm(
      this.i18n.translate('groups.deleteConfirm', { groups: groupNames, count: removedDescendantIds.size }),
    );
  }
  moveObject(id: string, direction: number) {
    if (!Number.isFinite(direction) || direction === 0) return;
    const object = this.project.objects.find((item) => item.id === id);
    if (!object) return;
    const siblings = this.project.objects.filter(
      (item) => (item.parentId ?? null) === (object.parentId ?? null),
    );
    const siblingIndex = siblings.indexOf(object);
    const neighbor = siblings[siblingIndex + Math.sign(direction)];
    if (!neighbor) return;
    const index = this.project.objects.indexOf(object);
    const target = this.project.objects.indexOf(neighbor);
    [this.project.objects[index], this.project.objects[target]] = [
      this.project.objects[target]!,
      this.project.objects[index]!,
    ];
    this.changed();
  }
  addAction(kind: AnimationKind): void {
    const object = this.selected;
    if (!object) return;
    if (kind === 'move' && (object.pathTargetId || object.textPathTargetId)) {
      this.animationMessage = this.i18n.translate('errors.positionAnimationOnPath');
      this.changeDetector.detectChanges();
      return;
    }
    if (
      object.kind === 'group' &&
      !['move', 'rotate', 'scale', 'fade', 'zIndex', 'pathProgress'].includes(kind)
    ) {
      this.animationMessage = this.i18n.translate('errors.groupAnimationKinds');
      this.changeDetector.detectChanges();
      return;
    }
    if (kind === 'stroke' && !isStrokeProgressObject(object)) return;
    if (kind === 'typewriter' && object.kind !== 'text') {
      this.animationMessage = this.i18n.translate('errors.typewriterText');
      return;
    }
    if (kind === 'textProgress' && object.kind !== 'text') return;
    if (kind === 'pathProgress' && !object.pathTargetId) return;
    if (
      ['textPathOffset', 'textPathDistance', 'textPathSpacing'].includes(kind) &&
      (object.kind !== 'text' || !object.textPathTargetId)
    )
      return;
    const duration = Math.min(1, this.project.duration);
    const start = Math.max(0, Math.min(this.time, this.project.duration - duration));
    const action = this.createAnimation(object.id, kind, start, duration);
    if (this.reportAnimationConflict(action)) return;
    this.project.actions.push(action);
    this.selectedActionId = action.id;
    this.selectedKeyframeId = this.isKeyframedAction(action) ? (action.keyframes[0]?.id ?? null) : null;
    if (action.kind === 'move') this.time = action.start;
    this.animationMessage = null;
    this.changed();
  }
  removeAction(id: string) {
    const action = this.project.actions.find((item) => item.id === id);
    if (action?.locked) return;
    this.project.actions = this.project.actions.filter((action) => action.id !== id);
    if (this.selectedActionId === id) {
      this.selectedActionId = null;
      this.selectedKeyframeId = null;
    }
    this.animationMessage = null;
    this.changed();
  }
  duplicateAction(id: string): void {
    const action = this.project.actions.find((item) => item.id === id);
    if (!action) return;
    const start = this.findAvailableAnimationStart(action, action.start + action.duration);
    if (start === undefined) {
      this.animationMessage = this.i18n.translate('errors.noDuplicateSpace');
      return;
    }
    const duplicate: AnimationAction = structuredClone(action);
    duplicate.id = crypto.randomUUID();
    const offset = start - action.start;
    duplicate.start = start;
    if (duplicate.kind === 'move') {
      duplicate.keyframes = duplicate.keyframes.map((keyframe) => ({
        id: crypto.randomUUID(),
        time: keyframe.time + offset,
        value: [...keyframe.value],
      }));
    } else if (duplicate.keyframes) {
      duplicate.keyframes = duplicate.keyframes.map((keyframe) => ({
        id: crypto.randomUUID(),
        time: keyframe.time + offset,
        value: [...keyframe.value],
      }));
    }
    if (this.reportAnimationConflict(duplicate)) return;
    this.project.actions.push(duplicate);
    this.selectedActionId = duplicate.id;
    this.selectedKeyframeId = this.isKeyframedAction(duplicate) ? (duplicate.keyframes[0]?.id ?? null) : null;
    this.animationMessage = null;
    this.changed();
  }

  selectKeyframe(actionId: string, keyframeId: string): void {
    if (this.pivotEditing) return;
    const action = this.project.actions.find((item) => item.id === actionId);
    if (!action || !this.isKeyframedAction(action)) return;
    const keyframe = action.keyframes.find((item) => item.id === keyframeId);
    if (!keyframe) return;
    this.selectedId = action.target;
    if (action.kind === 'point') {
      this.shapeDrawing.deactivate();
      this.updateDrawingPreview();
      this.selectedGeometryPointId = action.pointId;
      if (!this.pointEditing) this.setPointEditing(true);
    } else {
      this.setPointEditing(false);
      this.selectedGeometryPointId = null;
    }
    this.selectedActionId = action.id;
    this.selectedKeyframeId = keyframe.id;
    this.time = keyframe.time;
    this.render();
    this.timelinePanel?.syncTimelineTime(this.time, this.selectedKeyframeId);
    this.changeDetector.detectChanges();
  }

  updatePosition(value: { x?: number; y?: number }): void {
    const object = this.selected;
    if (!object || object.pathTargetId || object.textPathTargetId) return;
    const current = this.evaluatedSelected ?? object;
    const worldPoint = { x: value.x ?? current.x, y: value.y ?? current.y };
    const parent = object.parentId
      ? this.project.objects.find((item) => item.id === object.parentId)
      : undefined;
    const localPoint = this.parentLocalPoint(worldPoint, parent);
    const x = localPoint.x;
    const y = localPoint.y;
    const action = this.positionAction(object.id);
    if (action?.locked) return;
    if (action) {
      const start = Math.min(action.start, this.time);
      const end = Math.max(action.start + action.duration, this.time);
      if (this.reportAnimationConflict({ ...action, start, duration: end - start })) return;
      const keyframe = this.writePositionKeyframe(action, this.time, x, y);
      this.selectedKeyframeId = keyframe.id;
      this.selectedActionId = action.id;
    } else {
      object.x = x;
      object.y = y;
    }
    this.changed();
  }

  beginPathSelection(): void {
    if (!this.selected || this.selected.locked) return;
    this.pathSelectionTargetId = this.selected.id;
    this.pathHoverTargetId = null;
    this.animationMessage = null;
    this.renderer.setPathSelectionHoverId(null);
    this.changeDetector.detectChanges();
  }

  cancelPathSelection(): void {
    this.pathSelectionTargetId = null;
    this.pathHoverTargetId = null;
    this.renderer.setPathSelectionHoverId(null);
    this.changeDetector.detectChanges();
  }

  associateSelectedObjectToPath(targetId: string): boolean {
    const followerId = this.pathSelectionTargetId;
    const follower = followerId ? this.project.objects.find((object) => object.id === followerId) : undefined;
    const target = this.project.objects.find((object) => object.id === targetId);
    if (!follower || follower.locked || !target || !isPathSupport(target)) return false;
    if (pathAssociationWouldCycle(this.project.objects, follower.id, target.id)) {
      this.animationMessage = this.i18n.translate('errors.pathCycle');
      this.changeDetector.detectChanges();
      return false;
    }
    this.beginHistoryTransaction();
    follower.pathTargetId = target.id;
    follower.pathProgress ??= 0;
    follower.pathDirection ??= 'normal';
    follower.pathOrientation ??= 'fixed';
    this.selectedId = follower.id;
    this.selectedObjectIds = [follower.id];
    this.layerSelectionAnchorId = follower.id;
    this.pathSelectionTargetId = null;
    this.pathHoverTargetId = null;
    this.renderer.setPathSelectionHoverId(null);
    this.changed();
    this.endHistoryTransaction();
    return true;
  }

  clearPathAssociation(): void {
    const object = this.selected;
    if (!object?.pathTargetId || object.locked) return;
    const current = evaluateScene(this.project, this.time).find((item) => item.id === object.id);
    const hasPositionAnimation = this.project.actions.some(
      (action) => action.target === object.id && action.kind === 'move',
    );
    const parent = object.parentId
      ? evaluateScene(this.project, this.time).find((item) => item.id === object.parentId)
      : undefined;
    this.beginHistoryTransaction();
    if (!hasPositionAnimation && current) {
      const position = this.parentLocalPoint(
        { x: current.x + (current.pivotOffsetX ?? 0), y: current.y + (current.pivotOffsetY ?? 0) },
        parent,
      );
      object.x = position.x;
      object.y = position.y;
    }
    delete object.pathTargetId;
    this.changed();
    this.endHistoryTransaction();
  }

  changePathDirection(direction: 'normal' | 'reverse'): void {
    if (!this.selected?.pathTargetId || this.selected.locked || this.selected.pathDirection === direction)
      return;
    this.selected.pathDirection = direction;
    this.changed();
  }

  changePathOrientation(orientation: 'fixed' | 'tangent'): void {
    if (!this.selected?.pathTargetId || this.selected.locked || this.selected.pathOrientation === orientation)
      return;
    this.selected.pathOrientation = orientation;
    this.changed();
  }

  beginTextPathSelection(): void {
    if (this.selected?.kind !== 'text' || this.selected.locked) return;
    this.textPathSelectionTargetId = this.selected.id;
    this.pathHoverTargetId = null;
    this.animationMessage = null;
    this.renderer.setPathSelectionHoverId(null);
    this.changeDetector.detectChanges();
  }

  cancelTextPathSelection(): void {
    this.textPathSelectionTargetId = null;
    this.pathHoverTargetId = null;
    this.renderer.setPathSelectionHoverId(null);
    this.changeDetector.detectChanges();
  }

  associateSelectedTextToPath(targetId: string): boolean {
    const textId = this.textPathSelectionTargetId;
    const text = textId ? this.project.objects.find((object) => object.id === textId) : undefined;
    const support = this.project.objects.find((object) => object.id === targetId);
    if (!text || text.kind !== 'text' || text.locked || !support || !isPathSupport(support)) return false;
    if (pathAssociationWouldCycle(this.project.objects, text.id, support.id)) {
      this.animationMessage = this.i18n.translate('errors.pathCycle');
      this.changeDetector.detectChanges();
      return false;
    }
    this.beginHistoryTransaction();
    text.textPathTargetId = support.id;
    text.textPathAlignment ??= 'center';
    text.textPathOffset ??= 0;
    text.textPathDistance ??= 0;
    text.textPathSpacing ??= 0;
    text.textPathReverse ??= false;
    this.selectedId = text.id;
    this.selectedObjectIds = [text.id];
    this.layerSelectionAnchorId = text.id;
    this.textPathSelectionTargetId = null;
    this.pathHoverTargetId = null;
    this.renderer.setPathSelectionHoverId(null);
    this.animationMessage = null;
    this.changed();
    this.endHistoryTransaction();
    return true;
  }

  clearTextPathAssociation(): void {
    const object = this.selected;
    if (object?.kind !== 'text' || !object.textPathTargetId || object.locked) return;
    this.beginHistoryTransaction();
    delete object.textPathTargetId;
    this.changed();
    this.endHistoryTransaction();
  }

  changeTextPathAlignment(alignment: 'start' | 'center' | 'end'): void {
    const object = this.selected;
    if (object?.kind !== 'text' || !object.textPathTargetId || object.locked) return;
    if (object.textPathAlignment === alignment) return;
    object.textPathAlignment = alignment;
    this.changed();
  }

  changeTextPathDirection(reverse: boolean): void {
    const object = this.selected;
    if (object?.kind !== 'text' || !object.textPathTargetId || object.locked) return;
    if ((object.textPathReverse ?? false) === reverse) return;
    object.textPathReverse = reverse;
    this.changed();
  }

  updateTextPathProperty(property: 'offset' | 'distance' | 'spacing', value: number): void {
    const object = this.selected;
    if (object?.kind !== 'text' || !object.textPathTargetId || object.locked || !Number.isFinite(value))
      return;
    const kind = {
      offset: 'textPathOffset',
      distance: 'textPathDistance',
      spacing: 'textPathSpacing',
    }[property] as 'textPathOffset' | 'textPathDistance' | 'textPathSpacing';
    const action = this.textPathActionFor(object.id, kind);
    if (action?.locked) return;
    const field = {
      offset: 'textPathOffset',
      distance: 'textPathDistance',
      spacing: 'textPathSpacing',
    }[property] as 'textPathOffset' | 'textPathDistance' | 'textPathSpacing';
    this.beginHistoryTransaction();
    if (action) {
      const start = Math.min(action.start, this.time);
      const end = Math.max(action.start + action.duration, this.time);
      if (!this.reportAnimationConflict({ ...action, start, duration: end - start })) {
        const keyframe = this.writeTweenKeyframe(action, this.time, [value]);
        this.selectedActionId = action.id;
        this.selectedKeyframeId = keyframe.id;
        this.changed();
      }
    } else {
      object[field] = value;
      this.changed();
    }
    this.endHistoryTransaction();
  }

  createTextPathScrollAnimation(settings: {
    startOffset: number;
    endOffset: number;
    start: number;
    duration: number;
    ease: EasingKind;
  }): void {
    const object = this.selected;
    const support = object?.textPathTargetId
      ? this.project.objects.find((item) => item.id === object.textPathTargetId)
      : undefined;
    if (object?.kind !== 'text' || object.locked || !support || !isPathSupport(support)) {
      this.animationMessage = this.i18n.translate('textPath.errorIncompatible');
      return;
    }
    if (
      this.project.actions.some((action) => action.target === object.id && action.kind === 'textPathOffset')
    )
      return;
    const lifetimeStart = object.lifetimeStart ?? 0;
    const lifetimeEnd =
      object.lifetimeEndLinked === false
        ? Math.min(this.project.duration, object.lifetimeEnd ?? this.project.duration)
        : this.project.duration;
    if (
      ![settings.startOffset, settings.endOffset, settings.start, settings.duration].every(Number.isFinite) ||
      settings.duration <= 0 ||
      settings.start < lifetimeStart ||
      settings.start >= lifetimeEnd ||
      settings.start + settings.duration > lifetimeEnd ||
      settings.start + settings.duration > this.project.duration
    ) {
      this.animationMessage = this.i18n.translate('textPath.errorTiming');
      return;
    }
    if (!['linear', 'easeIn', 'easeOut', 'easeInOut'].includes(settings.ease)) {
      this.animationMessage = this.i18n.translate('textPath.errorInterpolation');
      return;
    }
    const action: TweenAnimationAction = {
      id: crypto.randomUUID(),
      target: object.id,
      kind: 'textPathOffset',
      start: settings.start,
      duration: settings.duration,
      from: [settings.startOffset],
      to: [settings.endOffset],
      ease: settings.ease,
      locked: false,
      keyframes: createAnimationKeyframePair(
        settings.start,
        settings.start + settings.duration,
        [settings.startOffset],
        [settings.endOffset],
      ),
    };
    if (this.reportAnimationConflict(action)) return;
    this.beginHistoryTransaction();
    this.project.actions.push(action);
    this.selectedActionId = action.id;
    this.selectedKeyframeId = action.keyframes?.[0]?.id ?? null;
    this.time = settings.start;
    this.animationMessage = null;
    this.changed();
    this.endHistoryTransaction();
  }

  updatePathProgress(requestedProgress: number): void {
    const object = this.selected;
    if (!object?.pathTargetId || object.locked || !Number.isFinite(requestedProgress)) return;
    const support = this.project.objects.find((item) => item.id === object.pathTargetId);
    if (!support) return;
    const progress = isClosedPathSupport(support)
      ? requestedProgress
      : Math.max(0, Math.min(100, requestedProgress));
    const action = this.pathProgressActionFor(object.id);
    if (action?.locked) return;
    const current = evaluateScene(this.project, this.time).find((item) => item.id === object.id);
    if (!action && current?.pathProgress === progress) return;
    this.beginHistoryTransaction();
    if (action) {
      const start = Math.min(action.start, this.time);
      const end = Math.max(action.start + action.duration, this.time);
      if (!this.reportAnimationConflict({ ...action, start, duration: end - start })) {
        const keyframe = this.writeTweenKeyframe(action, this.time, [progress]);
        this.selectedActionId = action.id;
        this.selectedKeyframeId = keyframe.id;
        this.changed();
      }
    } else {
      object.pathProgress = progress;
      this.changed();
    }
    this.endHistoryTransaction();
  }

  createPathProgressAnimation(settings: {
    turns: number;
    duration: number;
    start: number;
    arrival: number;
    ease: EasingKind;
  }): void {
    const object = this.selected;
    const support = object?.pathTargetId
      ? this.project.objects.find((item) => item.id === object.pathTargetId)
      : undefined;
    if (!object || object.locked || !support || !isPathSupport(support)) {
      this.animationMessage = this.i18n.translate('followPath.errorIncompatible');
      return;
    }
    if (this.pathAnimationExists) return;
    const closed = isClosedPathSupport(support);
    const lifetimeStart = object.lifetimeStart ?? 0;
    const lifetimeEnd =
      object.lifetimeEndLinked === false
        ? Math.min(this.project.duration, object.lifetimeEnd ?? this.project.duration)
        : this.project.duration;
    if (
      !Number.isFinite(settings.start) ||
      !Number.isFinite(settings.duration) ||
      settings.duration <= 0 ||
      settings.start < lifetimeStart ||
      settings.start >= lifetimeEnd ||
      settings.start + settings.duration > lifetimeEnd ||
      settings.start + settings.duration > this.project.duration
    ) {
      this.animationMessage = this.i18n.translate('followPath.errorTiming');
      return;
    }
    if (
      (closed && (!Number.isFinite(settings.turns) || settings.turns <= 0)) ||
      (!closed && (!Number.isFinite(settings.arrival) || settings.arrival < 0 || settings.arrival > 100))
    ) {
      this.animationMessage = this.i18n.translate(
        closed ? 'followPath.errorTurns' : 'followPath.errorArrival',
      );
      return;
    }
    if (!['linear', 'easeIn', 'easeOut', 'easeInOut'].includes(settings.ease)) {
      this.animationMessage = this.i18n.translate('followPath.errorInterpolation');
      return;
    }

    const initialProgress =
      evaluateScene(this.project, settings.start).find((item) => item.id === object.id)?.pathProgress ??
      object.pathProgress ??
      0;
    const finalProgress = closed ? initialProgress + settings.turns * 100 : settings.arrival;
    const action: TweenAnimationAction = {
      id: crypto.randomUUID(),
      target: object.id,
      kind: 'pathProgress',
      start: settings.start,
      duration: settings.duration,
      from: [initialProgress],
      to: [finalProgress],
      ease: settings.ease,
      locked: false,
      keyframes: createAnimationKeyframePair(
        settings.start,
        settings.start + settings.duration,
        [initialProgress],
        [finalProgress],
      ),
    };
    if (this.reportAnimationConflict(action)) return;
    this.beginHistoryTransaction();
    this.project.actions.push(action);
    this.selectedActionId = action.id;
    this.selectedKeyframeId = action.keyframes?.[0]?.id ?? null;
    this.time = settings.start;
    this.animationMessage = null;
    this.changed();
    this.endHistoryTransaction();
  }

  private pathProgressActionFor(
    targetId: string,
  ): (TweenAnimationAction & { kind: 'pathProgress'; keyframes: AnimationKeyframe<number[]>[] }) | undefined {
    const selectedAction = this.project.actions.find((action) => action.id === this.selectedActionId);
    if (selectedAction?.target === targetId && selectedAction.kind === 'pathProgress') {
      return selectedAction.keyframes
        ? (selectedAction as TweenAnimationAction & {
            kind: 'pathProgress';
            keyframes: AnimationKeyframe<number[]>[];
          })
        : undefined;
    }
    const candidates = this.project.actions.filter(
      (action) => action.target === targetId && action.kind === 'pathProgress' && action.keyframes,
    );
    const active = candidates.filter(
      (action) => this.time >= action.start && this.time <= action.start + action.duration,
    );
    const action =
      active.sort((first, second) => second.start - first.start)[0] ??
      candidates
        .filter((item) => item.start <= this.time)
        .sort((first, second) => second.start - first.start)[0] ??
      (candidates.length === 1 ? candidates[0] : undefined);
    return action?.kind === 'pathProgress' && action.keyframes
      ? (action as TweenAnimationAction & {
          kind: 'pathProgress';
          keyframes: AnimationKeyframe<number[]>[];
        })
      : undefined;
  }

  private textPathActionFor(
    targetId: string,
    kind: 'textPathOffset' | 'textPathDistance' | 'textPathSpacing',
  ): (TweenAnimationAction & { kind: typeof kind; keyframes: AnimationKeyframe<number[]>[] }) | undefined {
    const selected = this.project.actions.find((action) => action.id === this.selectedActionId);
    if (selected?.target === targetId && selected.kind === kind) {
      return selected.kind === kind && selected.keyframes
        ? (selected as TweenAnimationAction & { kind: typeof kind; keyframes: AnimationKeyframe<number[]>[] })
        : undefined;
    }
    const keyframe = this.findSelectedKeyframe();
    if (keyframe?.action.target === targetId && keyframe.action.kind === kind && keyframe.action.keyframes) {
      return keyframe.action as TweenAnimationAction & {
        kind: typeof kind;
        keyframes: AnimationKeyframe<number[]>[];
      };
    }
    const candidates = this.project.actions.filter(
      (action) => action.target === targetId && action.kind === kind && action.keyframes,
    );
    const active = candidates.filter(
      (action) => this.time >= action.start && this.time <= action.start + action.duration,
    );
    const action =
      active.sort((first, second) => second.start - first.start)[0] ??
      candidates
        .filter((item) => item.start <= this.time)
        .sort((first, second) => second.start - first.start)[0] ??
      (candidates.length === 1 ? candidates[0] : undefined);
    return action?.kind === kind
      ? (action as TweenAnimationAction & { kind: typeof kind; keyframes: AnimationKeyframe<number[]>[] })
      : undefined;
  }

  updateAnimatedProperty(
    property: 'rotation' | 'scaleX' | 'scaleY' | 'opacity' | 'zIndex',
    value: number,
  ): void {
    if (property === 'zIndex') {
      this.setSelectedZIndex(value);
      return;
    }
    const object = this.selected;
    if (!object || !Number.isFinite(value)) return;
    const state = this.evaluatedSelected ?? object;
    const parent = object.parentId
      ? evaluateScene(this.project, this.time).find((item) => item.id === object.parentId)
      : undefined;
    const parentScaleX = parent?.scaleX ?? 1;
    const parentScaleY = parent?.scaleY ?? 1;
    const parentOpacity = parent?.opacity ?? 1;
    const localValue =
      property === 'rotation'
        ? value - (parent?.rotation ?? 0)
        : property === 'scaleX'
          ? value / parentScaleX
          : property === 'scaleY'
            ? value / parentScaleY
            : parentOpacity === 0
              ? object.opacity
              : value / parentOpacity;
    const kind = property === 'rotation' ? 'rotate' : property === 'opacity' ? 'fade' : 'scale';
    const action = this.keyframedActionForProperty(object.id, kind);
    if (action?.kind === 'zIndex') return;
    if (action?.locked) return;
    const hasAction = this.project.actions.some((item) => item.target === object.id && item.kind === kind);
    const selectedAction = this.project.actions.find((item) => item.id === this.selectedActionId);
    const selectedDifferentProperty = selectedAction?.target === object.id && selectedAction.kind !== kind;
    if (!action && hasAction && !selectedDifferentProperty) {
      this.animationMessage = this.i18n.translate('errors.selectAnimation');
      return;
    }
    if (!action) {
      if (object.kind === 'group' && (property === 'scaleX' || property === 'scaleY')) {
        object.scaleX = localValue;
        object.scaleY = localValue;
      } else object[property] = localValue;
      this.animationMessage = null;
      this.changed();
      return;
    }
    const values = this.tweenValuesAtState(action.kind, state);
    if (parent) {
      if (action.kind === 'rotate') values[0] = state.rotation - parent.rotation;
      else if (action.kind === 'scale') {
        values[0] = state.scaleX / parentScaleX;
        values[1] = state.scaleY / parentScaleY;
      } else if (action.kind === 'fade' && parentOpacity !== 0) values[0] = state.opacity / parentOpacity;
    }
    const index = property === 'scaleY' ? 1 : 0;
    values[index] = localValue;
    if (object.kind === 'group' && action.kind === 'scale') values[1] = values[0]!;
    const start = Math.min(action.start, this.time);
    const end = Math.max(action.start + action.duration, this.time);
    if (this.reportAnimationConflict({ ...action, start, duration: end - start })) return;
    const keyframe = this.writeTweenKeyframe(action, this.time, values, this.selectedKeyframeId ?? undefined);
    this.selectedActionId = action.id;
    this.selectedKeyframeId = keyframe.id;
    this.animationMessage = null;
    this.changed();
  }

  private setSelectedZIndex(requestedValue: number): void {
    if (!Number.isFinite(requestedValue)) return;
    const value = Math.round(requestedValue);
    if (!Number.isSafeInteger(value)) return;
    const targets = this.selectedObjects.filter((object) => !object.locked);
    if (!targets.length) return;
    let updated = false;
    this.beginHistoryTransaction();
    for (const object of targets) updated = this.writeZIndexAtTime(object, value) || updated;
    if (updated) this.changed();
    this.endHistoryTransaction();
  }

  private writeZIndexAtTime(object: SceneObject, value: number): boolean {
    const state = evaluateScene(this.project, this.time).find((item) => item.id === object.id);
    if (!state || state.zIndex === value) return false;
    const action = this.zIndexActionForProperty(object.id);
    if (action?.locked) return false;
    if (!action) {
      object.zIndex = value;
      return true;
    }
    const start = Math.min(action.start, this.time);
    const end = Math.max(action.start + action.duration, this.time);
    if (this.reportAnimationConflict({ ...action, start, duration: end - start })) return false;
    const keyframe = this.writeTweenKeyframe(action, this.time, [value]);
    if (this.selectedObjects.length === 1 && this.selectedId === object.id) {
      this.selectedActionId = action.id;
      this.selectedKeyframeId = keyframe.id;
    }
    return true;
  }

  private zIndexActionForProperty(
    targetId: string,
  ): (TweenAnimationAction & { kind: 'zIndex'; keyframes: AnimationKeyframe<number[]>[] }) | undefined {
    const selectedAction = this.project.actions.find((action) => action.id === this.selectedActionId);
    if (selectedAction?.target === targetId) {
      return selectedAction.kind === 'zIndex' && selectedAction.keyframes
        ? (selectedAction as TweenAnimationAction & {
            kind: 'zIndex';
            keyframes: AnimationKeyframe<number[]>[];
          })
        : undefined;
    }
    const selectedKeyframe = this.findSelectedKeyframe();
    if (selectedKeyframe?.action.target === targetId && selectedKeyframe.action.kind === 'zIndex') {
      return selectedKeyframe.action as TweenAnimationAction & {
        kind: 'zIndex';
        keyframes: AnimationKeyframe<number[]>[];
      };
    }
    const candidates = this.project.actions.filter(
      (action) => action.target === targetId && action.kind === 'zIndex' && action.keyframes,
    );
    const active = candidates.filter(
      (action) => this.time >= action.start && this.time <= action.start + action.duration,
    );
    const found =
      active.sort((first, second) => second.start - first.start)[0] ??
      candidates
        .filter((action) => action.start <= this.time)
        .sort((first, second) => second.start - first.start)[0] ??
      (candidates.length === 1 ? candidates[0] : undefined);
    return found?.kind === 'zIndex' && found.keyframes
      ? (found as TweenAnimationAction & { kind: 'zIndex'; keyframes: AnimationKeyframe<number[]>[] })
      : undefined;
  }

  changeStacking(direction: 'front' | 'up' | 'down' | 'back'): void {
    const selectedIds = new Set(this.selectedObjectIds);
    if (!selectedIds.size) return;
    const evaluated = new Map(evaluateScene(this.project, this.time).map((object) => [object.id, object]));
    const siblingsByParent = new Map<string, SceneObject[]>();
    for (const object of this.project.objects) {
      const key = object.parentId ?? '';
      const siblings = siblingsByParent.get(key) ?? [];
      siblings.push(object);
      siblingsByParent.set(key, siblings);
    }

    const assignments = new Map<string, number>();
    const stackOrderUpdates = new Map<string, number>();
    let changedOrder = false;
    for (const siblings of siblingsByParent.values()) {
      const order = [...siblings].sort((first, second) => {
        const firstState = evaluated.get(first.id);
        const secondState = evaluated.get(second.id);
        return (
          (firstState?.zIndex ?? first.zIndex ?? 0) - (secondState?.zIndex ?? second.zIndex ?? 0) ||
          (first.stackOrder ?? siblings.indexOf(first)) - (second.stackOrder ?? siblings.indexOf(second)) ||
          siblings.indexOf(first) - siblings.indexOf(second)
        );
      });
      const movable = new Set(
        order
          .filter(
            (object) =>
              selectedIds.has(object.id) &&
              !object.locked &&
              !this.zIndexActionForProperty(object.id)?.locked,
          )
          .map((object) => object.id),
      );
      if (!movable.size) continue;
      const next = [...order];
      if (direction === 'front') {
        const moved = next.filter((object) => movable.has(object.id));
        next.splice(0, next.length, ...next.filter((object) => !movable.has(object.id)), ...moved);
      } else if (direction === 'back') {
        const moved = next.filter((object) => movable.has(object.id));
        next.splice(0, next.length, ...moved, ...next.filter((object) => !movable.has(object.id)));
      } else if (direction === 'up') {
        for (let index = next.length - 2; index >= 0; index--) {
          if (movable.has(next[index]!.id) && !movable.has(next[index + 1]!.id)) {
            [next[index], next[index + 1]] = [next[index + 1]!, next[index]!];
          }
        }
      } else {
        for (let index = 1; index < next.length; index++) {
          if (movable.has(next[index]!.id) && !movable.has(next[index - 1]!.id)) {
            [next[index - 1], next[index]] = [next[index]!, next[index - 1]!];
          }
        }
      }
      if (next.every((object, index) => object.id === order[index]?.id)) continue;
      changedOrder = true;
      next.forEach((object, index) => stackOrderUpdates.set(object.id, index));
      const selectedInOrder = next.filter((object) => movable.has(object.id));
      if (direction === 'front') {
        const highest = Math.max(
          ...order.map((object) => evaluated.get(object.id)?.zIndex ?? object.zIndex ?? 0),
        );
        selectedInOrder.forEach((object, index) => assignments.set(object.id, highest + index + 1));
      } else if (direction === 'back') {
        const lowest = Math.min(
          ...order.map((object) => evaluated.get(object.id)?.zIndex ?? object.zIndex ?? 0),
        );
        selectedInOrder.forEach((object, index) =>
          assignments.set(object.id, lowest - selectedInOrder.length + index),
        );
      } else {
        for (const object of selectedInOrder) {
          const index = next.findIndex((item) => item.id === object.id);
          const step = direction === 'up' ? -1 : 1;
          let neighborIndex = index + step;
          while (neighborIndex >= 0 && neighborIndex < next.length && movable.has(next[neighborIndex]!.id)) {
            neighborIndex += step;
          }
          const neighbor = next[neighborIndex];
          if (neighbor)
            assignments.set(object.id, evaluated.get(neighbor.id)?.zIndex ?? neighbor.zIndex ?? 0);
        }
      }
    }
    if (!changedOrder) return;

    this.beginHistoryTransaction();
    for (const [id, value] of assignments) {
      const object = this.project.objects.find((item) => item.id === id);
      if (object) this.writeZIndexAtTime(object, value);
    }
    for (const [id, value] of stackOrderUpdates) {
      const object = this.project.objects.find((item) => item.id === id);
      if (object) object.stackOrder = value;
    }
    this.changed();
    this.endHistoryTransaction();
  }

  updateStrokeProgress(value: number): void {
    const object = this.selected;
    if (!object || !isStrokeProgressObject(object) || !Number.isFinite(value)) return;
    const progress = Math.max(0, Math.min(100, value));
    const action = this.strokeProgressAction(object.id);
    if (action?.locked) return;
    const hasAction = this.project.actions.some(
      (item) => item.target === object.id && item.kind === 'stroke',
    );
    const selectedAction = this.project.actions.find((item) => item.id === this.selectedActionId);
    const selectedDifferentProperty =
      selectedAction?.target === object.id && selectedAction.kind !== 'stroke';
    if (!action && hasAction && !selectedDifferentProperty) {
      this.animationMessage = this.i18n.translate('errors.selectStrokeAnimation');
      return;
    }
    if (!action) {
      object.strokeProgress = progress;
      this.animationMessage = null;
      this.changed();
      return;
    }
    const start = Math.min(action.start, this.time);
    const end = Math.max(action.start + action.duration, this.time);
    if (this.reportAnimationConflict({ ...action, start, duration: end - start })) return;
    const keyframe = this.writeTweenKeyframe(
      action,
      this.time,
      [progress],
      this.selectedKeyframeId ?? undefined,
    );
    this.selectedActionId = action.id;
    this.selectedKeyframeId = keyframe.id;
    this.animationMessage = null;
    this.changed();
  }

  updateTextProgress(value: number): void {
    const object = this.selected;
    if (!object || object.kind !== 'text' || !Number.isFinite(value)) return;
    const progress = Math.max(0, Math.min(100, value));
    const action = this.textProgressAction(object.id);
    if (action?.locked || object.locked) return;
    const hasAction = this.project.actions.some(
      (item) => item.target === object.id && item.kind === 'textProgress',
    );
    const selectedAction = this.project.actions.find((item) => item.id === this.selectedActionId);
    const selectedDifferentProperty =
      selectedAction?.target === object.id && selectedAction.kind !== 'textProgress';
    if (!action && hasAction && !selectedDifferentProperty) {
      this.animationMessage = this.i18n.translate('errors.selectTextProgressAnimation');
      return;
    }
    if (!action) {
      object.textProgress = progress;
      this.animationMessage = null;
      this.changed();
      return;
    }
    const start = Math.min(action.start, this.time);
    const end = Math.max(action.start + action.duration, this.time);
    if (this.reportAnimationConflict({ ...action, start, duration: end - start })) return;
    const keyframe = this.writeTweenKeyframe(
      action,
      this.time,
      [progress],
      this.selectedKeyframeId ?? undefined,
    );
    this.selectedActionId = action.id;
    this.selectedKeyframeId = keyframe.id;
    this.animationMessage = null;
    this.changed();
  }

  updateTextAnimationSettings(settings: Partial<TextAnimationSettings>): void {
    const object = this.selected;
    if (!object || object.kind !== 'text' || object.locked || this.textAnimationSettingsLocked(object.id))
      return;
    object.textAnimation = { ...DEFAULT_TEXT_ANIMATION_SETTINGS, ...object.textAnimation, ...settings };
    this.changed();
  }

  regenerateTextAnimationOrder(): void {
    const object = this.selected;
    if (!object || object.kind !== 'text' || object.locked || this.textAnimationSettingsLocked(object.id))
      return;
    const randomValue = new Uint32Array(1);
    crypto.getRandomValues(randomValue);
    const settings = { ...DEFAULT_TEXT_ANIMATION_SETTINGS, ...object.textAnimation };
    const nextSeed = randomValue[0] ?? 1;
    settings.randomSeed = nextSeed === settings.randomSeed ? (nextSeed + 1) >>> 0 : nextSeed;
    object.textAnimation = settings;
    this.changed();
  }

  private textAnimationSettingsLocked(targetId: string): boolean {
    return this.project.actions.some(
      (action) => action.target === targetId && action.kind === 'textProgress' && action.locked,
    );
  }

  private textProgressAction(
    targetId: string,
  ): (TweenAnimationAction & { kind: 'textProgress'; keyframes: AnimationKeyframe<number[]>[] }) | undefined {
    const explicitlySelected = this.project.actions.find((action) => action.id === this.selectedActionId);
    if (explicitlySelected?.target === targetId) {
      return explicitlySelected.kind === 'textProgress' && explicitlySelected.keyframes
        ? (explicitlySelected as TweenAnimationAction & {
            kind: 'textProgress';
            keyframes: AnimationKeyframe<number[]>[];
          })
        : undefined;
    }
    const selectedKeyframe = this.findSelectedKeyframe();
    if (selectedKeyframe?.action.target === targetId && selectedKeyframe.action.kind === 'textProgress') {
      return selectedKeyframe.action as TweenAnimationAction & {
        kind: 'textProgress';
        keyframes: AnimationKeyframe<number[]>[];
      };
    }
    const candidates = this.project.actions.filter(
      (
        action,
      ): action is TweenAnimationAction & {
        kind: 'textProgress';
        keyframes: AnimationKeyframe<number[]>[];
      } => action.target === targetId && action.kind === 'textProgress' && !!action.keyframes,
    );
    const active = candidates.filter(
      (action) => this.time >= action.start && this.time <= action.start + action.duration,
    );
    return (
      active.sort((first, second) => second.start - first.start)[0] ??
      candidates
        .filter((action) => action.start <= this.time)
        .sort((first, second) => second.start - first.start)[0] ??
      (candidates.length === 1 ? candidates[0] : undefined)
    );
  }

  private strokeProgressAction(
    targetId: string,
  ): (TweenAnimationAction & { kind: 'stroke'; keyframes: AnimationKeyframe<number[]>[] }) | undefined {
    const explicitlySelected = this.project.actions.find((action) => action.id === this.selectedActionId);
    if (explicitlySelected?.target === targetId) {
      return explicitlySelected.kind === 'stroke' && explicitlySelected.keyframes
        ? (explicitlySelected as TweenAnimationAction & {
            kind: 'stroke';
            keyframes: AnimationKeyframe<number[]>[];
          })
        : undefined;
    }
    const selectedKeyframe = this.findSelectedKeyframe();
    if (selectedKeyframe?.action.target === targetId && selectedKeyframe.action.kind === 'stroke') {
      return selectedKeyframe.action as TweenAnimationAction & {
        kind: 'stroke';
        keyframes: AnimationKeyframe<number[]>[];
      };
    }
    const candidates = this.project.actions.filter(
      (
        action,
      ): action is TweenAnimationAction & { kind: 'stroke'; keyframes: AnimationKeyframe<number[]>[] } =>
        action.target === targetId && action.kind === 'stroke' && !!action.keyframes,
    );
    const active = candidates.filter(
      (action) => this.time >= action.start && this.time <= action.start + action.duration,
    );
    if (active.length) return active.sort((first, second) => second.start - first.start)[0];
    return (
      candidates
        .filter((action) => action.start <= this.time)
        .sort((first, second) => second.start - first.start)[0] ??
      (candidates.length === 1 ? candidates[0] : undefined)
    );
  }

  changeActionTiming(actionId: string, start: number, duration: number): void {
    const action = this.project.actions.find((item) => item.id === actionId);
    if (!action || action.kind === 'move' || action.locked) return;
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(duration) ||
      start < 0 ||
      duration <= 0 ||
      start + duration > this.project.duration
    ) {
      this.animationMessage = this.i18n.translate('errors.timelineRange');
      return;
    }
    if (this.reportAnimationConflict({ ...action, start, duration })) return;
    if (action.keyframes?.length) {
      const previousStart = action.start;
      const previousDuration = action.duration;
      action.keyframes = action.keyframes.map((keyframe) => ({
        ...keyframe,
        time:
          previousDuration > 0
            ? start + ((keyframe.time - previousStart) / previousDuration) * duration
            : start,
      }));
      action.keyframes.sort((first, second) => first.time - second.time);
      if (action.kind === 'point') this.updatePositionActionRange(action);
      else this.updateTweenActionRange(action);
    } else {
      action.start = start;
      action.duration = duration;
    }
    this.selectedActionId = action.id;
    this.animationMessage = null;
    this.changed();
  }

  addAnimationKeyframe(actionId: string): void {
    const action = this.project.actions.find((item) => item.id === actionId);
    if (!action || !this.isKeyframedAction(action) || action.locked) return;
    const state = evaluateScene(this.project, this.time).find((object) => object.id === action.target);
    if (!state) return;
    const existing = action.keyframes.find((keyframe) => Math.abs(keyframe.time - this.time) < 1e-8);
    if (action.kind === 'move') {
      const start = Math.min(action.start, this.time);
      const end = Math.max(action.start + action.duration, this.time);
      const candidate = { ...action, start, duration: end - start };
      if (this.reportAnimationConflict(candidate)) return;
      const keyframe = this.writePositionKeyframe(action, this.time, state.x, state.y);
      this.selectedId = action.target;
      this.selectedActionId = action.id;
      this.selectedKeyframeId = keyframe.id;
    } else if (action.kind === 'point') {
      const point = state.geometryPoints?.find((item) => item.id === action.pointId);
      if (!point) return;
      const start = Math.min(action.start, this.time);
      const end = Math.max(action.start + action.duration, this.time);
      if (this.reportAnimationConflict({ ...action, start, duration: end - start })) return;
      const keyframe = this.writePositionKeyframe(action, this.time, point.x, point.y);
      this.selectedId = action.target;
      this.selectedActionId = action.id;
      this.selectedKeyframeId = keyframe.id;
    } else {
      const values =
        action.kind === 'zIndex'
          ? [state.zIndex ?? 0]
          : action.kind === 'pathProgress'
            ? [state.pathProgress ?? 0]
            : this.tweenValuesAtState(action.kind, state);
      const start = Math.min(action.start, this.time);
      const end = Math.max(action.start + action.duration, this.time);
      const candidate = { ...action, start, duration: end - start };
      if (this.reportAnimationConflict(candidate)) return;
      const keyframe = this.writeTweenKeyframe(action, this.time, values);
      this.selectedId = action.target;
      this.selectedActionId = action.id;
      this.selectedKeyframeId = keyframe.id;
    }
    this.animationMessage = null;
    if (!existing) this.changed();
    else {
      this.render();
      this.changeDetector.detectChanges();
    }
  }

  moveAnimationKeyframe(actionId: string, keyframeId: string, requestedTime: number): void {
    const action = this.project.actions.find((item) => item.id === actionId);
    if (!action || !this.isKeyframedAction(action) || action.locked) return;
    const keyframe = action.keyframes.find((item) => item.id === keyframeId);
    if (!keyframe) return;
    const time = Math.max(
      0,
      Math.min(this.project.duration, Math.round(requestedTime * this.project.fps) / this.project.fps),
    );
    if (action.keyframes.some((item) => item.id !== keyframeId && Math.abs(item.time - time) < 1e-8)) return;
    if (Math.abs(keyframe.time - time) < 1e-8) return;
    const nextTimes = action.keyframes.map((item) => (item.id === keyframeId ? time : item.time));
    const start = Math.min(...nextTimes);
    const end = Math.max(...nextTimes);
    const candidate: AnimationInterval = { ...action, start, duration: end - start };
    if (this.reportAnimationConflict(candidate)) return;
    keyframe.time = time;
    action.keyframes.sort((first, second) => first.time - second.time);
    if (action.kind === 'move' || action.kind === 'point')
      this.updatePositionActionRange(action as PositionAnimationAction);
    else this.updateTweenActionRange(action);
    this.selectedId = action.target;
    this.selectedActionId = action.id;
    this.selectedKeyframeId = keyframeId;
    this.time = time;
    this.animationMessage = null;
    this.changed();
  }

  togglePositionLock(actionId: string): void {
    const action = this.project.actions.find((item) => item.id === actionId);
    if (!action) return;
    action.locked = !action.locked;
    this.changed();
  }

  changeActionKind(actionId: string, kind: AnimationKind): void {
    const index = this.project.actions.findIndex((item) => item.id === actionId);
    const existing = this.project.actions[index];
    if (!existing || existing.kind === kind || (existing.kind === 'move' && existing.locked)) return;
    const actionTarget = this.project.objects.find((object) => object.id === existing.target);
    if (kind === 'move' && (actionTarget?.pathTargetId || actionTarget?.textPathTargetId)) {
      this.animationMessage = this.i18n.translate('errors.positionAnimationOnPath');
      this.changeDetector.detectChanges();
      return;
    }
    if (kind === 'pathProgress' && !actionTarget?.pathTargetId) return;
    if (
      ['textPathOffset', 'textPathDistance', 'textPathSpacing'].includes(kind) &&
      (actionTarget?.kind !== 'text' || !actionTarget.textPathTargetId)
    )
      return;
    if (
      kind === 'typewriter' &&
      this.project.objects.find((object) => object.id === existing.target)?.kind !== 'text'
    ) {
      this.animationMessage = this.i18n.translate('errors.typewriterText');
      return;
    }
    if (
      kind === 'textProgress' &&
      this.project.objects.find((object) => object.id === existing.target)?.kind !== 'text'
    )
      return;
    if (
      kind === 'stroke' &&
      !isStrokeProgressObject(this.project.objects.find((object) => object.id === existing.target))
    )
      return;
    const candidate =
      kind === 'move'
        ? this.createAnimation(
            existing.target,
            kind,
            existing.start,
            Math.max(existing.duration, 1 / this.project.fps),
            existing.id,
          )
        : this.createTweenAction(existing, kind);
    if (this.reportAnimationConflict(candidate)) return;
    this.project.actions[index] = candidate;
    this.selectedId = candidate.target;
    this.selectedActionId = candidate.id;
    this.selectedKeyframeId = this.isKeyframedAction(candidate) ? (candidate.keyframes[0]?.id ?? null) : null;
    if (this.selectedKeyframeId) this.time = candidate.start;
    this.animationMessage = null;
    this.changed();
  }

  removeSelectedKeyframe(): void {
    const found = this.findSelectedKeyframe();
    if (!found || found.action.locked) return;
    const { action, keyframe } = found;
    const object = this.project.objects.find((item) => item.id === action.target);
    if (!object) return;
    if (action.keyframes.length === 1) {
      const current = evaluateScene(this.project, this.time).find((item) => item.id === object.id);
      if (current) {
        if (action.kind === 'move') {
          object.x = current.x;
          object.y = current.y;
        } else if (action.kind === 'point') {
          const currentPoint = current.geometryPoints?.find((point) => point.id === action.pointId);
          const basePoint = object.geometryPoints?.find((point) => point.id === action.pointId);
          if (currentPoint && basePoint) {
            basePoint.x = currentPoint.x;
            basePoint.y = currentPoint.y;
          }
        } else if (action.kind === 'rotate') object.rotation = current.rotation;
        else if (action.kind === 'scale') {
          object.scaleX = current.scaleX;
          object.scaleY = current.scaleY;
        } else if (action.kind === 'fade') object.opacity = current.opacity;
        else if (action.kind === 'stroke') object.strokeProgress = current.strokeProgress ?? 100;
        else if (action.kind === 'pathProgress') object.pathProgress = current.pathProgress ?? 0;
        else if (action.kind === 'textPathOffset') object.textPathOffset = current.textPathOffset ?? 0;
        else if (action.kind === 'textPathDistance') object.textPathDistance = current.textPathDistance ?? 0;
        else if (action.kind === 'textPathSpacing') object.textPathSpacing = current.textPathSpacing ?? 0;
      }
      this.project.actions = this.project.actions.filter((item) => item.id !== action.id);
    } else {
      action.keyframes = action.keyframes.filter((item) => item.id !== keyframe.id);
      if (action.kind === 'move' || action.kind === 'point') this.updatePositionActionRange(action);
      else this.updateTweenActionRange(action);
    }
    this.selectedKeyframeId = null;
    this.animationMessage = null;
    this.changed();
  }

  private positionAction(targetId: string): PositionAnimationAction | undefined {
    const explicitlySelected = this.project.actions.find(
      (action): action is PositionAnimationAction =>
        action.id === this.selectedActionId && action.target === targetId && action.kind === 'move',
    );
    if (explicitlySelected) return explicitlySelected;
    const selected = this.findSelectedKeyframe();
    if (selected?.action.target === targetId && selected.action.kind === 'move') return selected.action;
    const actions = this.project.actions.filter(
      (action): action is PositionAnimationAction => action.target === targetId && action.kind === 'move',
    );
    const active = actions.filter(
      (action) => this.time >= action.start && this.time <= action.start + action.duration,
    );
    if (active.length === 1) return active[0];
    return (
      [...actions]
        .filter((action) => action.start <= this.time)
        .sort((first, second) => second.start - first.start)[0] ?? actions[0]
    );
  }

  private keyframeAtTime(
    action: PositionAnimationAction | PointAnimationAction,
    time: number,
  ): PositionAnimationAction['keyframes'][number] | PointAnimationAction['keyframes'][number] | undefined {
    return action.keyframes.find((keyframe) => Math.abs(keyframe.time - time) < 1e-8);
  }

  private keyframeAtActionTime(
    action: KeyframedAnimationAction,
    time: number,
  ): KeyframedAnimationAction['keyframes'][number] | undefined {
    return action.keyframes.find((keyframe) => Math.abs(keyframe.time - time) < 1e-8);
  }

  private writePositionKeyframe(
    action: PositionAnimationAction | PointAnimationAction,
    time: number,
    x: number,
    y: number,
    preferredId?: string,
  ): PositionAnimationAction['keyframes'][number] | PointAnimationAction['keyframes'][number] {
    const keyframe =
      action.keyframes.find((item) => item.id === preferredId) ?? this.keyframeAtTime(action, time);
    if (keyframe) {
      keyframe.value = [x, y];
      return keyframe;
    }
    const created = createAnimationKeyframe(time, [x, y] as [number, number]);
    action.keyframes.push(created);
    action.keyframes.sort((first, second) => first.time - second.time);
    this.updatePositionActionRange(action);
    return created;
  }

  private updatePositionActionRange(action: PositionAnimationAction | PointAnimationAction): void {
    const first = action.keyframes[0];
    const last = action.keyframes.at(-1);
    if (!first || !last) return;
    action.start = first.time;
    action.duration = last.time - first.time;
  }

  private updateTweenActionRange(action: TweenAnimationAction): void {
    const first = action.keyframes?.[0];
    const last = action.keyframes?.at(-1);
    if (!first || !last) return;
    action.start = first.time;
    action.duration = last.time - first.time;
    action.from = [...first.value];
    action.to = [...last.value];
  }

  private writeTweenKeyframe(
    action: TweenAnimationAction & {
      kind:
        | 'rotate'
        | 'zIndex'
        | 'scale'
        | 'fade'
        | 'stroke'
        | 'textProgress'
        | 'pathProgress'
        | 'textPathOffset'
        | 'textPathDistance'
        | 'textPathSpacing';
      keyframes: AnimationKeyframe<number[]>[];
    },
    time: number,
    value: number[],
    preferredId?: string,
  ): AnimationKeyframe<number[]> {
    const keyframe =
      action.keyframes.find((item) => item.id === preferredId) ??
      action.keyframes.find((item) => Math.abs(item.time - time) < 1e-8);
    if (keyframe) {
      keyframe.value = [...value];
      this.updateTweenActionRange(action);
      return keyframe;
    }
    const created = createAnimationKeyframe(time, value);
    action.keyframes.push(created);
    action.keyframes.sort((first, second) => first.time - second.time);
    this.updateTweenActionRange(action);
    return created;
  }

  private findSelectedKeyframe():
    { action: KeyframedAnimationAction; keyframe: AnimationKeyframe<readonly number[]> } | undefined {
    if (!this.selectedKeyframeId) return undefined;
    for (const action of this.project.actions) {
      if (!this.isKeyframedAction(action)) continue;
      const keyframe = action.keyframes.find((item) => item.id === this.selectedKeyframeId);
      if (keyframe) return { action, keyframe };
    }
    return undefined;
  }

  private clearSelectedKeyframeIfTimeChanged(time: number): void {
    const selected = this.findSelectedKeyframe();
    if (selected && Math.abs(selected.keyframe.time - time) >= 1e-8) this.selectedKeyframeId = null;
  }

  private isKeyframedAction(action: AnimationAction): action is KeyframedAnimationAction {
    return (
      action.kind === 'move' ||
      action.kind === 'point' ||
      ((action.kind === 'rotate' ||
        action.kind === 'zIndex' ||
        action.kind === 'scale' ||
        action.kind === 'fade' ||
        action.kind === 'stroke' ||
        action.kind === 'textProgress' ||
        action.kind === 'pathProgress' ||
        action.kind === 'textPathOffset' ||
        action.kind === 'textPathDistance' ||
        action.kind === 'textPathSpacing') &&
        Array.isArray(action.keyframes))
    );
  }

  private keyframedActionForProperty(
    targetId: string,
    kind: 'rotate' | 'zIndex' | 'scale' | 'fade',
    ignoreSelectedAction = false,
  ):
    | (TweenAnimationAction & {
        kind: 'rotate' | 'zIndex' | 'scale' | 'fade';
        keyframes: AnimationKeyframe<number[]>[];
      })
    | undefined {
    const explicitlySelected = ignoreSelectedAction
      ? undefined
      : this.project.actions.find((action) => action.id === this.selectedActionId);
    if (explicitlySelected?.target === targetId) {
      if (explicitlySelected.kind === kind && explicitlySelected.keyframes) {
        return explicitlySelected as typeof explicitlySelected & {
          kind: 'rotate' | 'zIndex' | 'scale' | 'fade';
          keyframes: AnimationKeyframe<number[]>[];
        };
      }
      return undefined;
    }
    const selectedKeyframe = this.findSelectedKeyframe();
    if (selectedKeyframe?.action.target === targetId && selectedKeyframe.action.kind === kind) {
      return selectedKeyframe.action as typeof selectedKeyframe.action & {
        kind: 'rotate' | 'zIndex' | 'scale' | 'fade';
        keyframes: AnimationKeyframe<number[]>[];
      };
    }
    const candidates = this.project.actions.filter(
      (action) => action.target === targetId && action.kind === kind,
    );
    const active = candidates.filter(
      (action) => this.time >= action.start && this.time <= action.start + action.duration,
    );
    const found = active.length
      ? active.sort((first, second) => second.start - first.start)[0]
      : (candidates
          .filter((action) => action.start <= this.time)
          .sort((first, second) => second.start - first.start)[0] ??
        (candidates.length === 1 ? candidates[0] : undefined));
    if (!found || found.kind === 'move' || !found.keyframes) return undefined;
    return found as typeof found & {
      kind: 'rotate' | 'zIndex' | 'scale' | 'fade';
      keyframes: AnimationKeyframe<number[]>[];
    };
  }

  private tweenValuesAtState(
    kind:
      | 'rotate'
      | 'scale'
      | 'fade'
      | 'stroke'
      | 'textProgress'
      | 'textPathOffset'
      | 'textPathDistance'
      | 'textPathSpacing',
    state: SceneObject,
  ): number[] {
    switch (kind) {
      case 'rotate':
        return [state.rotation];
      case 'scale':
        return [state.scaleX, state.scaleY];
      case 'fade':
        return [state.opacity];
      case 'stroke':
        return [state.strokeProgress ?? 100];
      case 'textProgress':
        return [state.textProgress ?? 100];
      case 'textPathOffset':
        return [state.textPathOffset ?? 0];
      case 'textPathDistance':
        return [state.textPathDistance ?? 0];
      case 'textPathSpacing':
        return [state.textPathSpacing ?? 0];
    }
  }

  private reportAnimationConflict(candidate: AnimationInterval): boolean {
    const conflict = findAnimationConflict(this.project.actions, candidate);
    if (!conflict) return false;
    this.animationMessage = this.i18n.translate('errors.animationConflict', {
      first: this.animationKindName(candidate.kind),
      second: this.animationKindName(conflict.kind),
    });
    return true;
  }

  private animationKindName(kind: AnimationAction['kind']): string {
    const key = {
      move: 'animation.articleMove',
      rotate: 'animation.articleRotate',
      zIndex: 'stacking.zIndex',
      scale: 'animation.articleScale',
      fade: 'animation.articleFade',
      bounce: 'animation.articleBounce',
      pulse: 'animation.articlePulse',
      shake: 'animation.articleShake',
      typewriter: 'animation.articleTypewriter',
      point: 'animation.articlePoint',
      stroke: 'animation.articleStroke',
      textProgress: 'animation.articleTextProgress',
      pathProgress: 'followPath.actionName',
      textPathOffset: 'textPath.offset',
      textPathDistance: 'textPath.distance',
      textPathSpacing: 'textPath.spacing',
    }[kind];
    return this.i18n.translate(key);
  }

  private findAvailableAnimationStart(action: AnimationAction, preferredStart: number): number | undefined {
    const duration = Math.max(action.duration, 1 / this.project.fps);
    const conflicts = findAnimationConflicts(this.project.actions, {
      id: action.id,
      target: action.target,
      kind: action.kind,
      ...(action.kind === 'point' ? { pointId: action.pointId } : {}),
      start: 0,
      duration: this.project.duration,
    }).sort((first, second) => first.start - second.start);

    const search = (requestedStart: number): number | undefined => {
      let start = Math.max(0, Math.min(requestedStart, this.project.duration - duration));
      for (const conflict of conflicts) {
        if (conflict.start + conflict.duration <= start) continue;
        if (conflict.start >= start + duration) return start;
        start = conflict.start + conflict.duration;
      }
      return start + duration <= this.project.duration ? start : undefined;
    };
    return search(preferredStart) ?? search(0);
  }

  private createAnimation(
    targetId: string,
    kind: AnimationKind,
    requestedStart: number,
    requestedDuration: number,
    id: string = crypto.randomUUID(),
  ): AnimationAction {
    const duration = Math.min(this.project.duration, Math.max(1 / this.project.fps, requestedDuration));
    const start = Math.max(0, Math.min(requestedStart, this.project.duration - duration));
    if (kind !== 'move') {
      return this.createTweenAction({ id, target: targetId, start, duration }, kind);
    }
    const state = evaluateScene(this.project, start).find((object) => object.id === targetId);
    const position: [number, number] = [state?.x ?? 0, state?.y ?? 0];
    return {
      id,
      target: targetId,
      kind: 'move',
      start,
      duration,
      locked: false,
      keyframes: createAnimationKeyframePair(start, start + duration, position, position),
    };
  }

  private createTweenAction(
    existing: { id: string; target: string; start: number; duration: number; locked?: boolean },
    kind: Exclude<AnimationKind, 'move'>,
  ): TweenAnimationAction {
    const intervalDuration = Math.min(
      this.project.duration,
      Math.max(1 / this.project.fps, existing.duration),
    );
    const start = Math.max(0, Math.min(existing.start, this.project.duration - intervalDuration));
    const duration = Math.min(intervalDuration, this.project.duration - start);
    const object = evaluateScene(this.project, start).find((item) => item.id === existing.target);
    const values: Record<Exclude<AnimationKind, 'move'>, { from: number[]; to: number[] }> = {
      rotate: { from: [object?.rotation ?? 0], to: [object?.rotation ?? 0] },
      zIndex: { from: [object?.zIndex ?? 0], to: [object?.zIndex ?? 0] },
      scale: {
        from: [object?.scaleX ?? 1, object?.scaleY ?? 1],
        to: [(object?.scaleX ?? 1) * 1.3, (object?.scaleY ?? 1) * 1.3],
      },
      fade: { from: [object?.opacity ?? 1], to: [1] },
      bounce: { from: [0], to: [65] },
      pulse: { from: [0], to: [0.2] },
      shake: { from: [3, 2], to: [10, 5] },
      typewriter: { from: [0], to: [1] },
      stroke: { from: [object?.strokeProgress ?? 100], to: [object?.strokeProgress ?? 100] },
      textProgress: { from: [object?.textProgress ?? 100], to: [object?.textProgress ?? 100] },
      pathProgress: { from: [object?.pathProgress ?? 0], to: [object?.pathProgress ?? 0] },
      textPathOffset: { from: [object?.textPathOffset ?? 0], to: [object?.textPathOffset ?? 0] },
      textPathDistance: { from: [object?.textPathDistance ?? 0], to: [object?.textPathDistance ?? 0] },
      textPathSpacing: { from: [object?.textPathSpacing ?? 0], to: [object?.textPathSpacing ?? 0] },
    };
    const action: TweenAnimationAction = {
      id: existing.id,
      target: existing.target,
      kind,
      start,
      duration,
      ...values[kind],
      ease: 'easeInOut',
      locked: existing.locked ?? false,
    };
    if (
      kind === 'rotate' ||
      kind === 'zIndex' ||
      kind === 'scale' ||
      kind === 'fade' ||
      kind === 'stroke' ||
      kind === 'textProgress' ||
      kind === 'pathProgress' ||
      kind === 'textPathOffset' ||
      kind === 'textPathDistance' ||
      kind === 'textPathSpacing'
    ) {
      action.keyframes = createAnimationKeyframePair(start, start + duration, action.from, action.to);
    }
    return action;
  }

  newProject(): boolean {
    this.finishTextEditing(true);
    if (this.tutorial.active()) this.exitTutorial();
    if (this.queueProjectTransition('new', async () => this.createBlankProjectNow())) return false;
    return this.createBlankProjectNow();
  }

  private createBlankProjectNow(): boolean {
    this.setPointEditing(false);
    this.renderer.setEditingGroup(null);
    this.objectClipboard = null;
    this.clipEditingContext = null;
    this.libraryClipEditingContext = null;
    this.editingClipId = null;
    this.editingGroupId = null;
    this.selectedGeometryPointId = null;
    this.project = this.createBlankProject();
    this.projectSessionId = crypto.randomUUID();
    this.projectFileDestination = null;
    this.projectFileNameHint = '';
    this.projectRevision = 0;
    this.selectedId = null;
    this.selectedActionId = null;
    this.selectedKeyframeId = null;
    this.animationMessage = null;
    this.time = 0;
    this.playing = false;
    this.dirty = false;
    this.clearHistoryForProject();
    this.clearManualGuides();
    this.changed();
    this.fit();
    return true;
  }
  async open(): Promise<boolean> {
    this.finishTextEditing(true);
    if (this.tutorial.active()) this.exitTutorial();
    if (this.queueProjectTransition('open', () => this.openProjectNow())) return false;
    return this.openProjectNow();
  }

  private async openProjectNow(): Promise<boolean> {
    try {
      const startingProjectId = this.projectSessionId;
      const startingRevision = this.projectRevision;
      const opened = await this.projectFiles.openProject();
      if (!opened) return false;
      if (this.projectSessionId !== startingProjectId || this.projectRevision !== startingRevision) {
        this.setProjectFileFeedback('project.fileChangedDuringOpen');
        return false;
      }
      this.setPointEditing(false);
      this.renderer.setEditingGroup(null);
      this.selectedGeometryPointId = null;
      this.clearManualGuides();
      await this.renderer.prepareImages(opened.project);
      if (this.projectSessionId !== startingProjectId || this.projectRevision !== startingRevision) {
        this.setProjectFileFeedback('project.fileChangedDuringOpen');
        return false;
      }
      this.clipEditingContext = null;
      this.libraryClipEditingContext = null;
      this.editingClipId = null;
      this.editingGroupId = null;
      this.project = opened.project;
      this.projectSessionId = crypto.randomUUID();
      this.projectFileDestination = opened.destination;
      this.projectFileNameHint = opened.suggestedFileName;
      this.projectRevision = 0;
      this.objectClipboard = null;
      this.time = Math.min(this.time, opened.project.duration);
      this.selectedId = this.project.objects[0]?.id || null;
      this.selectedKeyframeId = null;
      this.selectedActionId = null;
      this.animationMessage = null;
      this.playing = false;
      this.dirty = false;
      this.undoHistory.length = 0;
      this.redoHistory.length = 0;
      this.undoSelectionHistory.length = 0;
      this.redoSelectionHistory.length = 0;
      this.historySnapshot = this.serializeProject();
      this.historySelectionSnapshot = [...this.selectedObjectIds];
      this.fit();
      return true;
    } catch (error) {
      console.error('Unable to open the project.', error);
      alert(this.i18n.translate('errors.load'));
      return false;
    }
  }

  async editClipFromLibrary(id: string): Promise<boolean> {
    this.finishTextEditing(true);
    if (this.tutorial.active()) this.exitTutorial();
    if (this.queueProjectTransition('edit-library-clip', () => this.openLibraryClipNow(id, true))) return false;
    return this.openLibraryClipNow(id, true);
  }

  async openLibraryClipAsComposition(id: string): Promise<boolean> {
    this.finishTextEditing(true);
    if (this.tutorial.active()) this.exitTutorial();
    if (this.queueProjectTransition('open-clip-as-project', () => this.openLibraryClipNow(id, false))) return false;
    return this.openLibraryClipNow(id, false);
  }

  private async openLibraryClipNow(
    id: string,
    editSource: boolean,
    showLibraryPanel = true,
  ): Promise<boolean> {
    try {
      const before = await this.clipLibrary.refresh();
      const entry = before.clips.find((clip) => clip.id === id);
      if (!entry) throw new Error('clip.missing');
      const content = { ...(await this.clipLibrary.readClip(id)), name: entry.name };
      const after = await this.clipLibrary.refresh();
      if (after.clips.find((clip) => clip.id === id)?.updatedAt !== entry.updatedAt)
        throw new Error('clip.conflict');
      const project = createProjectFromAnimatedClip(content);
      await this.renderer.prepareImages(project);
      const confirmed = await this.clipLibrary.refresh();
      if (confirmed.clips.find((clip) => clip.id === id)?.updatedAt !== entry.updatedAt)
        throw new Error('clip.conflict');
      this.installReplacementProject(project, editSource ? {
        clipId: entry.id,
        name: entry.name,
        folderId: entry.folderId,
        expectedUpdatedAt: entry.updatedAt,
      } : null);
      if (showLibraryPanel) {
        this.clipLibraryVisible = true;
        this.changeDetector.detectChanges();
        this.clipLibraryPanel?.focusClip(entry.id, entry.folderId);
      }
      return true;
    } catch (error) {
      const key = error instanceof Error && error.message === 'clip.missing'
        ? 'clips.libraryClipMissing'
        : error instanceof Error && error.message === 'clip.conflict'
          ? 'clips.libraryClipConflict'
          : 'clips.libraryClipOpenFailed';
      this.setProjectFileFeedback(key);
      return false;
    }
  }

  private installReplacementProject(project: Project, editContext: LibraryClipEditContext | null): void {
    this.setPointEditing(false);
    this.clearManualGuides();
    this.clipEditingContext = null;
    this.editingClipId = null;
    this.libraryClipEditingContext = editContext;
    this.editingGroupId = null;
    this.selectedGeometryPointId = null;
    this.pathSelectionTargetId = null;
    this.textPathSelectionTargetId = null;
    this.objectClipboard = null;
    this.releaseMcpPreviewSession();
    this.project = project;
    this.projectSessionId = crypto.randomUUID();
    this.projectFileDestination = null;
    this.projectFileNameHint = `${project.name}.json`;
    this.projectRevision = 0;
    this.selectedObjectIds = [];
    this.selectedActionId = null;
    this.selectedKeyframeId = null;
    this.animationMessage = null;
    this.time = 0;
    this.playing = false;
    this.dirty = false;
    this.renderer.setEditingGroup(null);
    this.clearHistoryForProject();
    this.fit();
    this.render();
    this.changeDetector.detectChanges();
  }

  openClipUpdateConfirmation(): void {
    if (!this.libraryClipEditingContext) return;
    this.clipUpdateError = '';
    this.clipUpdateProblem = null;
    this.clipUpdateConfirmationOpen = true;
  }

  cancelClipUpdateConfirmation(): void {
    this.clipUpdateConfirmationOpen = false;
    this.clipUpdateError = '';
    if (this.clipUpdateResumesTransition) {
      this.pendingProjectTransition = null;
      this.clipUpdateResumesTransition = false;
    }
  }

  async confirmClipUpdate(): Promise<void> {
    await this.persistEditedLibraryClip();
  }

  private async persistEditedLibraryClip(): Promise<ClipLibraryEntry | null> {
    const context = this.libraryClipEditingContext;
    if (!context) return null;
    this.finishTextEditing(true);
    let updated: ClipLibraryEntry;
    try {
      const content = createAnimatedClipContentFromProject(this.project, undefined, context.name);
      updated = await this.clipLibrary.updateClipContent(context.clipId, content, context.expectedUpdatedAt);
    } catch (error) {
      this.clipUpdateProblem = error instanceof Error && error.message === 'clip.missing'
        ? 'missing'
        : error instanceof Error && error.message === 'clip.conflict'
          ? 'conflict'
          : null;
      const messageKey = this.clipUpdateProblem === 'missing'
        ? 'clips.libraryClipMissing'
        : this.clipUpdateProblem === 'conflict'
          ? 'clips.libraryClipConflict'
          : 'clips.libraryClipUpdateFailed';
      this.clipUpdateError = this.i18n.translate(messageKey);
      this.changeDetector.detectChanges();
      return null;
    }
    context.expectedUpdatedAt = updated.updatedAt;
    this.dirty = false;
    this.historySnapshot = this.serializeProject();
    this.historySelectionSnapshot = [...this.selectedObjectIds];
    this.clipLibraryRenderer.forgetClip(updated.id);
    this.clipUpdateConfirmationOpen = false;
    this.clipUpdateError = '';
    this.clipUpdateProblem = null;
    this.setProjectFileFeedback('clips.libraryClipUpdated');
    try {
      await this.generateLibraryThumbnail(updated.id);
    } catch {
      this.setProjectFileFeedback('clips.libraryClipUpdatedThumbnailFailed');
    }
    this.clipLibraryPanel?.focusClip(updated.id, updated.folderId);
    this.changeDetector.detectChanges();
    if (this.clipUpdateResumesTransition) await this.continuePendingTransition();
    return updated;
  }

  async saveEditedClipAsNew(): Promise<void> {
    const context = this.libraryClipEditingContext;
    if (!context) return;
    await this.clipLibrary.refresh();
    const suffix = this.i18n.translate('clips.clipVariantSuffix');
    this.clipVariantName = this.clipLibrary.suggestAvailableName(`${context.name} ${suffix}`, context.folderId);
    this.clipVariantFolderId = context.folderId;
    this.clipVariantError = '';
    this.clipVariantDialogOpen = true;
  }

  cancelSaveEditedClipAsNew(): void {
    this.clipVariantDialogOpen = false;
    this.clipVariantError = '';
    if (this.clipUpdateResumesTransition) {
      this.pendingProjectTransition = null;
      this.clipUpdateResumesTransition = false;
    }
  }

  async confirmSaveEditedClipAsNew(): Promise<void> {
    if (!this.libraryClipEditingContext) return;
    try {
      const name = this.clipVariantName.trim();
      const content = createAnimatedClipContentFromProject(this.project, undefined, name);
      const entry = await this.clipLibrary.addClip(content, name, this.clipVariantFolderId);
      this.libraryClipEditingContext = {
        clipId: entry.id,
        name: entry.name,
        folderId: entry.folderId,
        expectedUpdatedAt: entry.updatedAt,
      };
      this.dirty = false;
      this.historySnapshot = this.serializeProject();
      this.historySelectionSnapshot = [...this.selectedObjectIds];
      this.clipLibraryRenderer.forgetClip(entry.id);
      this.clipVariantDialogOpen = false;
      this.setProjectFileFeedback('clips.libraryClipVariantCreated');
      try {
        await this.generateLibraryThumbnail(entry.id);
      } catch {
        this.setProjectFileFeedback('clips.libraryClipVariantThumbnailFailed');
      }
      this.clipLibraryVisible = true;
      this.changeDetector.detectChanges();
      this.clipLibraryPanel?.focusClip(entry.id, entry.folderId);
      if (this.clipUpdateResumesTransition) await this.continuePendingTransition();
    } catch (error) {
      const messageKey = error instanceof Error && error.message === 'clip.duplicate'
        ? 'clips.libraryClipNameConflict'
        : 'clips.libraryClipVariantFailed';
      this.clipVariantError = this.i18n.translate(messageKey);
      this.changeDetector.detectChanges();
    }
  }

  async saveClipWorkAsProject(): Promise<boolean> {
    const clipWorkWasDirty = this.dirty;
    const saved = await this.saveAs();
    if (saved && this.libraryClipEditingContext) this.dirty = clipWorkWasDirty;
    return saved;
  }

  private async runMcpClipTransition(id: string, editSource: boolean): Promise<Record<string, unknown>> {
    this.finishTextEditing(true);
    if (this.dirty) throw new Error('LAE_UNSAVED_CHANGES: Save or discard the current work in the editor before opening a library clip through MCP.');
    const opened = await this.openLibraryClipNow(id, editSource, false);
    if (!opened) throw new Error(this.i18n.translate('clips.libraryClipOpenFailed'));
    return {
      clipId: id,
      mode: editSource ? 'edit-library-clip' : 'new-composition',
      name: this.project.name,
      width: this.project.width,
      height: this.project.height,
      fps: this.project.fps,
      duration: this.project.duration,
      objectCount: this.project.objects.length,
      animationCount: this.project.actions.length,
    };
  }

  async openMcpLibraryClipForEdit(id: string): Promise<Record<string, unknown>> {
    return this.runMcpClipTransition(id, true);
  }

  async openMcpLibraryClipAsComposition(id: string): Promise<Record<string, unknown>> {
    return this.runMcpClipTransition(id, false);
  }

  async saveMcpEditedLibraryClip(): Promise<Record<string, unknown>> {
    if (this.dirty && this.libraryClipEditingContext) {
      const entry = await this.persistEditedLibraryClip();
      if (!entry) throw new Error(this.clipUpdateError || 'Unable to update the edited library clip.');
      return { status: 'updated', clipId: entry.id, updatedAt: entry.updatedAt };
    }
    throw new Error('No modified library clip is active.');
  }

  async saveMcpEditedLibraryClipAsNew(name: string, folderId: string | null): Promise<Record<string, unknown>> {
    if (!this.libraryClipEditingContext) throw new Error('No library clip is being edited.');
    this.finishTextEditing(true);
    const content = createAnimatedClipContentFromProject(this.project, undefined, name);
    const entry = await this.clipLibrary.addClip(content, name, folderId);
    this.libraryClipEditingContext = { clipId: entry.id, name: entry.name, folderId: entry.folderId, expectedUpdatedAt: entry.updatedAt };
    this.dirty = false;
    this.historySnapshot = this.serializeProject();
    this.historySelectionSnapshot = [...this.selectedObjectIds];
    this.clipLibraryRenderer.forgetClip(entry.id);
    let thumbnailReady = true;
    try {
      await this.generateLibraryThumbnail(entry.id);
    } catch {
      thumbnailReady = false;
    }
    return {
      status: 'created',
      clipId: entry.id,
      name: entry.name,
      folderId: entry.folderId,
      thumbnailReady,
    };
  }
  async save(): Promise<boolean> {
    this.finishTextEditing(true);
    if (this.libraryClipEditingContext) {
      this.openClipUpdateConfirmation();
      return false;
    }
    return this.saveProjectToCurrentOrNewDestination(false);
  }

  async saveAs(): Promise<boolean> {
    this.finishTextEditing(true);
    return this.saveProjectToCurrentOrNewDestination(true);
  }

  private async saveProjectToCurrentOrNewDestination(forceNewDestination: boolean): Promise<boolean> {
    const projectId = this.projectSessionId;
    const projectSnapshot = this.serializeProject();
    const project = JSON.parse(projectSnapshot) as Project;
    const suggestedFileName = this.projectFileNameHint || `${this.project.name}.json`;
    let result: ProjectFileSaveResult;
    try {
      result =
        forceNewDestination || !this.projectFileDestination
          ? await this.projectFiles.saveProjectAs(project, suggestedFileName)
          : await this.projectFiles.saveProject(project, this.projectFileDestination);
    } catch {
      if (this.projectSessionId === projectId) this.setProjectFileFeedback('project.saveFailed');
      return false;
    }
    if (this.projectSessionId !== projectId) return false;
    this.applyProjectSaveResult(result, projectSnapshot);
    return result.status === 'saved';
  }

  private applyProjectSaveResult(result: ProjectFileSaveResult, projectSnapshot: string): void {
    if (result.status === 'saved') {
      this.projectFileDestination = result.destination;
      this.projectFileNameHint = result.destination.fileName;
      if (this.serializeProject() === projectSnapshot) this.dirty = false;
      this.setProjectFileFeedback('project.saved');
      this.changeDetector.detectChanges();
      return;
    }
    if (result.status === 'download-requested') {
      this.projectFileNameHint = result.fileName;
      this.setProjectFileFeedback('project.downloadRequested');
      return;
    }
    if (result.status === 'destination-required') {
      this.setProjectFileFeedback('project.destinationRequired');
      return;
    }
    if (result.status === 'cancelled') return;
    if (result.reason === 'destination-lost') this.projectFileDestination = null;
    const message =
      result.reason === 'external-change'
        ? 'project.externalFileChanged'
        : result.reason === 'permission'
          ? 'project.savePermissionDenied'
          : 'project.saveFailed';
    this.setProjectFileFeedback(message);
    this.changeDetector.detectChanges();
  }

  private setProjectFileFeedback(messageKey: string): void {
    this.clearProjectFileFeedback();
    this.projectFileFeedback = messageKey;
    this.projectFileFeedbackTimer = setTimeout(() => {
      this.projectFileFeedback = '';
      this.changeDetector.detectChanges();
    }, 5000);
  }

  private clearProjectFileFeedback(): void {
    if (this.projectFileFeedbackTimer) clearTimeout(this.projectFileFeedbackTimer);
    this.projectFileFeedbackTimer = undefined;
    this.projectFileFeedback = '';
  }
  async importImage(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) {
      this.imageAssignmentTarget = null;
      return;
    }
    try {
      if (!['image/png', 'image/jpeg', 'image/svg+xml'].includes(file.type)) {
        throw new Error('Choisissez une image PNG, JPEG ou SVG.');
      }
      const src = await this.readFileAsDataUrl(file);
      const image = new Image();
      image.src = src;
      await image.decode();
      await this.renderer.loadImage(src);
      this.zone.run(() => {
        const targetId = this.imageAssignmentTarget;
        const target = targetId ? this.project.objects.find((object) => object.id === targetId) : undefined;
        if (targetId && target?.kind === 'empty') {
          target.kind = 'image';
          target.width = image.width;
          target.height = image.height;
          target.src = src;
        } else if (!targetId) {
          const id = crypto.randomUUID();
          const scale = Math.min(1, 600 / image.width, 600 / image.height);
          const parent = this.editingGroupId
            ? evaluateScene(this.project, this.time).find((object) => object.id === this.editingGroupId)
            : undefined;
          const position = this.parentLocalPoint(
            { x: this.project.width / 2, y: this.project.height / 2 },
            parent,
          );
          this.project.objects.push({
            id,
            name: file.name,
            kind: 'image',
            ...(this.editingGroupId ? { parentId: this.editingGroupId } : {}),
            x: position.x,
            y: position.y,
            width: image.width,
            height: image.height,
            scaleX: scale / (parent?.scaleX ?? 1),
            scaleY: scale / (parent?.scaleY ?? 1),
            rotation: -(parent?.rotation ?? 0),
            lifetimeStart: 0,
            lifetimeEndLinked: true,
            opacity: 1,
            color: '#ffffff',
            text: '',
            visible: true,
            locked: false,
            src,
          });
          this.selectedId = id;
        }
        this.changed();
        this.changeDetector.detectChanges();
      });
    } catch (error) {
      console.error('Unable to import image.', error);
      console.error('Unable to import image.', error);
      alert(this.i18n.translate('errors.imageUnreadable'));
    } finally {
      this.imageAssignmentTarget = null;
      input.value = '';
    }
  }
  async exportPng() {
    this.finishTextEditing(true);
    const was = this.playing;
    this.playing = false;
    this.render();
    try {
      const total = Math.ceil(this.project.duration * this.project.fps);
      const frames = await this.renderer.exportFrames(this.project, total);
      await this.projectFiles.exportPngSequence(frames, this.project.fps);
    } catch (error) {
      console.error('Unable to export the project.', error);
      alert(this.i18n.translate('export.pngFailed'));
    } finally {
      this.playing = was;
      this.render();
    }
  }
}

function lerpPoint(start: { x: number; y: number }, end: { x: number; y: number }, progress: number) {
  return {
    x: start.x + (end.x - start.x) * progress,
    y: start.y + (end.y - start.y) * progress,
  };
}

function isStrokeProgressObject(object: SceneObject | undefined): boolean {
  return (
    !!object &&
    ['line', 'arrow', 'polyline', 'bezier', 'rect', 'circle', 'triangle', 'polygon'].includes(object.kind)
  );
}

function validateMcpPreviewSize(width: number, height: number): void {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 64 ||
    width > 1280 ||
    height < 64 ||
    height > 720
  ) {
    throw new Error('MCP preview dimensions must be between 64×64 and 1280×720.');
  }
}

function canvasFromPixels(pixels: Uint8Array, width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Unable to allocate the preview pixel canvas.');
  const image = context.createImageData(width, height);
  image.data.set(pixels);
  context.putImageData(image, 0, 0);
  return canvas;
}

function parseMcpProjectChanges(changes: Record<string, unknown>): McpProjectSettings {
  const allowed = new Set(['name', 'width', 'height', 'fps', 'duration', 'backgroundColor']);
  if (!Object.keys(changes).length || Object.keys(changes).some((key) => !allowed.has(key))) {
    throw new Error('Project updates require one or more supported project settings.');
  }
  const settings: McpProjectSettings = {};
  if (changes['name'] !== undefined) {
    if (typeof changes['name'] !== 'string') throw new Error('Project name must be a string.');
    settings.name = changes['name'];
  }
  for (const key of ['width', 'height', 'fps', 'duration'] as const) {
    if (changes[key] === undefined) continue;
    if (typeof changes[key] !== 'number' || !Number.isFinite(changes[key]))
      throw new Error(`${key} must be a finite number.`);
    settings[key] = changes[key];
  }
  if (Object.hasOwn(changes, 'backgroundColor')) {
    const color = changes['backgroundColor'];
    if (color !== null && typeof color !== 'string')
      throw new Error('backgroundColor must be a hex color or null.');
    settings.backgroundColor = color;
  }
  return settings;
}

function validateMcpProjectSettings(settings: McpProjectSettings): void {
  if (settings.name !== undefined && (!settings.name.trim() || settings.name.trim().length > 200)) {
    throw new Error('Project name must contain between 1 and 200 characters.');
  }
  for (const key of ['width', 'height'] as const) {
    const value = settings[key];
    if (value !== undefined && (!Number.isInteger(value) || value < 1 || value > 8192)) {
      throw new Error(`${key} must be an integer between 1 and 8192 pixels.`);
    }
  }
  if (
    settings.fps !== undefined &&
    (!Number.isInteger(settings.fps) || settings.fps < 1 || settings.fps > 240)
  ) {
    throw new Error('FPS must be an integer between 1 and 240.');
  }
  if (
    settings.duration !== undefined &&
    (!Number.isFinite(settings.duration) || settings.duration <= 0 || settings.duration > 3600)
  ) {
    throw new Error('Project duration must be greater than zero and at most 3600 seconds.');
  }
  if (
    settings.backgroundColor !== undefined &&
    settings.backgroundColor !== null &&
    !/^#[0-9a-f]{6}$/i.test(settings.backgroundColor)
  ) {
    throw new Error('Project background must be a six-digit hex color or transparent.');
  }
}
