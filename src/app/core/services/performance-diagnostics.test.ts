import assert from 'node:assert/strict';
import test from 'node:test';
import { PerformanceDiagnostics } from './performance-diagnostics';

const frame = (intervalMs: number, compositionTime = 0) => ({
  intervalMs,
  evaluationMs: 1,
  synchronizationMs: 2,
  geometryMs: 3,
  textMs: 4,
  renderCpuMs: 5,
  overlayMs: 6,
  angularTimelineMs: 0,
  objectCount: 8,
  visibleCount: 6,
  animatedCount: 3,
  groupCount: 1,
  created: 1,
  destroyed: 0,
  geometryRebuilds: 4,
  hierarchyChanges: 6,
  compositionTime,
});

test('records only while active and reports playback timing plus scene counters', () => {
  const metrics = new PerformanceDiagnostics();
  metrics.record(frame(50), 30);
  assert.equal(metrics.snapshot(1000, 30).renderedFrames, 0);
  metrics.start(1000);
  metrics.record(frame(50), 30);
  metrics.record(frame(20), 30);
  metrics.stop(1070);
  const snapshot = metrics.snapshot(1100, 30);
  assert.equal(snapshot.renderedFrames, 2);
  assert.equal(snapshot.overBudget, 1);
  assert.equal(snapshot.meanEvaluationMs, 1);
  assert.equal(snapshot.visibleCount, 6);
  assert.equal(snapshot.geometryRebuildsPerFrame, 4);
  assert.equal(snapshot.elapsedMs, 70);
});

test('uses bounded samples and estimates skipped composition frames', () => {
  const metrics = new PerformanceDiagnostics();
  metrics.start(0);
  metrics.record(frame(100, 0), 30);
  metrics.record(frame(100, 0.1), 30);
  metrics.record(frame(100, 0.4), 30);
  const snapshot = metrics.snapshot(300, 30);
  assert.equal(snapshot.estimatedSkippedFrames, 10);
  assert.ok(snapshot.p95IntervalMs <= snapshot.maxIntervalMs);
  for (let index = 0; index < 1200; index++) metrics.record(frame(10, index / 30), 30);
  assert.equal(metrics.snapshot(13000, 30).renderedFrames, 1203);
});
