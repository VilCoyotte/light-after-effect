export interface PerformanceFrameInput {
  intervalMs: number;
  evaluationMs: number;
  synchronizationMs: number;
  geometryMs: number;
  textMs: number;
  renderCpuMs: number;
  overlayMs: number;
  angularTimelineMs: number;
  objectCount: number;
  visibleCount: number;
  animatedCount: number;
  groupCount: number;
  created: number;
  destroyed: number;
  geometryRebuilds: number;
  hierarchyChanges: number;
  compositionTime: number;
}

export interface PerformanceSnapshot {
  running: boolean;
  elapsedMs: number;
  renderedFrames: number;
  sampleWindowFrames: number;
  requestAnimationFrameCallbacks: number;
  fps: number;
  targetFps: number;
  meanIntervalMs: number;
  medianIntervalMs: number;
  p95IntervalMs: number;
  maxIntervalMs: number;
  overBudget: number;
  estimatedSkippedFrames: number;
  meanEvaluationMs: number;
  meanSynchronizationMs: number;
  meanGeometryMs: number;
  meanTextMs: number;
  meanRenderCpuMs: number;
  meanOverlayMs: number;
  meanAngularTimelineMs: number;
  objectCount: number;
  visibleCount: number;
  animatedCount: number;
  groupCount: number;
  createdPerFrame: number;
  destroyedPerFrame: number;
  geometryRebuildsPerFrame: number;
  hierarchyChangesPerFrame: number;
  memoryUsedMb: number | null;
  memoryAtStartMb: number | null;
  memoryChangeMb: number | null;
}

const CAPACITY = 900;

/** Fixed-size playback sample ring. No samples or objects are allocated per frame. */
export class PerformanceDiagnostics {
  private readonly intervals = new Float64Array(CAPACITY);
  private readonly evaluation = new Float64Array(CAPACITY);
  private readonly synchronization = new Float64Array(CAPACITY);
  private readonly geometry = new Float64Array(CAPACITY);
  private readonly text = new Float64Array(CAPACITY);
  private readonly renderCpu = new Float64Array(CAPACITY);
  private readonly overlay = new Float64Array(CAPACITY);
  private readonly angularTimeline = new Float64Array(CAPACITY);
  private cursor = 0;
  private count = 0;
  private startTime = 0;
  private stopTime = 0;
  private frameTotal = 0;
  private rafCallbackTotal = 0;
  private overBudget = 0;
  private skipped = 0;
  private lastCompositionFrame = -1;
  private created = 0;
  private destroyed = 0;
  private geometryRebuilds = 0;
  private hierarchyChanges = 0;
  private currentObjectCount = 0;
  private currentVisibleCount = 0;
  private totalVisibleCount = 0;
  private currentAnimatedCount = 0;
  private currentGroupCount = 0;
  private memoryAtStartMb: number | null = null;
  running = false;

  start(now: number): void {
    this.reset();
    this.startTime = now;
    this.memoryAtStartMb = this.readMemoryMb();
    this.running = true;
  }

  stop(now: number): void {
    if (this.running) this.stopTime = now;
    this.running = false;
  }

  reset(now?: number): void {
    this.cursor = 0;
    this.count = 0;
    this.frameTotal = 0;
    this.rafCallbackTotal = 0;
    this.overBudget = 0;
    this.skipped = 0;
    this.lastCompositionFrame = -1;
    this.created = 0;
    this.destroyed = 0;
    this.geometryRebuilds = 0;
    this.hierarchyChanges = 0;
    this.totalVisibleCount = 0;
    this.currentObjectCount = 0;
    this.currentVisibleCount = 0;
    this.currentAnimatedCount = 0;
    this.currentGroupCount = 0;
    this.startTime = 0;
    this.stopTime = 0;
    this.memoryAtStartMb = null;
    if (this.running && now !== undefined) {
      this.startTime = now;
      this.memoryAtStartMb = this.readMemoryMb();
    }
  }

  record(frame: PerformanceFrameInput, targetFps: number): void {
    if (!this.running) return;
    const index = this.cursor;
    this.intervals[index] = frame.intervalMs;
    this.evaluation[index] = frame.evaluationMs;
    this.synchronization[index] = frame.synchronizationMs;
    this.geometry[index] = frame.geometryMs;
    this.text[index] = frame.textMs;
    this.renderCpu[index] = frame.renderCpuMs;
    this.overlay[index] = frame.overlayMs;
    this.angularTimeline[index] = frame.angularTimelineMs;
    this.cursor = (index + 1) % CAPACITY;
    this.count = Math.min(CAPACITY, this.count + 1);
    this.frameTotal++;
    if (frame.intervalMs > 1000 / targetFps) this.overBudget++;
    const compositionFrame = Math.floor(frame.compositionTime * targetFps + 1e-6);
    if (this.lastCompositionFrame >= 0 && compositionFrame > this.lastCompositionFrame + 1)
      this.skipped += compositionFrame - this.lastCompositionFrame - 1;
    this.lastCompositionFrame = compositionFrame;
    this.created += frame.created;
    this.destroyed += frame.destroyed;
    this.geometryRebuilds += frame.geometryRebuilds;
    this.hierarchyChanges += frame.hierarchyChanges;
    this.currentObjectCount = frame.objectCount;
    this.currentVisibleCount = frame.visibleCount;
    this.totalVisibleCount += frame.visibleCount;
    this.currentAnimatedCount = frame.animatedCount;
    this.currentGroupCount = frame.groupCount;
  }

  recordAnimationFrameCallback(): void {
    if (this.running) this.rafCallbackTotal++;
  }

  recordAngularTimeline(milliseconds: number): void {
    if (!this.running || this.count === 0) return;
    const previous = (this.cursor + CAPACITY - 1) % CAPACITY;
    this.angularTimeline[previous] += milliseconds;
  }

  snapshot(now: number, targetFps: number): PerformanceSnapshot {
    const elapsedMs = this.running ? now - this.startTime : Math.max(0, this.stopTime - this.startTime);
    let total = 0;
    let maximum = 0;
    for (let i = 0; i < this.count; i++) {
      const value = this.intervals[i];
      total += value;
      maximum = Math.max(maximum, value);
    }
    const sorted = Array.from(this.intervals.subarray(0, this.count)).sort((a, b) => a - b);
    const average = (values: Float64Array): number => {
      let sum = 0;
      for (let i = 0; i < this.count; i++) sum += values[i];
      return this.count ? sum / this.count : 0;
    };
    const memoryUsedMb = this.readMemoryMb();
    const intervalMean = this.count ? total / this.count : 0;
    return {
      running: this.running,
      elapsedMs,
      renderedFrames: this.frameTotal,
      sampleWindowFrames: this.count,
      requestAnimationFrameCallbacks: this.rafCallbackTotal,
      fps: elapsedMs > 0 ? (this.frameTotal * 1000) / elapsedMs : 0,
      targetFps,
      meanIntervalMs: intervalMean,
      medianIntervalMs: sorted.length ? sorted[Math.floor((sorted.length - 1) * 0.5)] : 0,
      p95IntervalMs: sorted.length ? sorted[Math.ceil(sorted.length * 0.95) - 1] : 0,
      maxIntervalMs: maximum,
      overBudget: this.overBudget,
      estimatedSkippedFrames: this.skipped,
      meanEvaluationMs: average(this.evaluation),
      meanSynchronizationMs: average(this.synchronization),
      meanGeometryMs: average(this.geometry),
      meanTextMs: average(this.text),
      meanRenderCpuMs: average(this.renderCpu),
      meanOverlayMs: average(this.overlay),
      meanAngularTimelineMs: average(this.angularTimeline),
      objectCount: this.currentObjectCount,
      visibleCount: this.frameTotal ? this.totalVisibleCount / this.frameTotal : this.currentVisibleCount,
      animatedCount: this.currentAnimatedCount,
      groupCount: this.currentGroupCount,
      createdPerFrame: this.frameTotal ? this.created / this.frameTotal : 0,
      destroyedPerFrame: this.frameTotal ? this.destroyed / this.frameTotal : 0,
      geometryRebuildsPerFrame: this.frameTotal ? this.geometryRebuilds / this.frameTotal : 0,
      hierarchyChangesPerFrame: this.frameTotal ? this.hierarchyChanges / this.frameTotal : 0,
      memoryUsedMb,
      memoryAtStartMb: this.memoryAtStartMb,
      memoryChangeMb:
        memoryUsedMb !== null && this.memoryAtStartMb !== null ? memoryUsedMb - this.memoryAtStartMb : null,
    };
  }

  private readMemoryMb(): number | null {
    const memoryApi = (
      globalThis.performance as Performance & {
        memory?: { usedJSHeapSize?: number };
      }
    ).memory;
    return typeof memoryApi?.usedJSHeapSize === 'number' ? memoryApi.usedJSHeapSize / (1024 * 1024) : null;
  }
}
