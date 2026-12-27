import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateVideoDimensions, calculateVideoFrameCount } from './video-export-settings';

test('resolution presets fit the whole composition without cropping and preserve its aspect ratio', () => {
  assert.deepEqual(calculateVideoDimensions(1920, 1080, 'fullHd'), { width: 1920, height: 1080 });
  assert.deepEqual(calculateVideoDimensions(1280, 960, 'fullHd'), { width: 1440, height: 1080 });
  const oddRatio = calculateVideoDimensions(1001, 1000, 'hd');
  assert.ok(oddRatio.width <= 1280 && oddRatio.height <= 720);
  assert.ok(oddRatio.width % 2 === 0 && oddRatio.height % 2 === 0);
  assert.ok(Math.abs(oddRatio.width / oddRatio.height - 1001 / 1000) < 0.003);
});

test('frame count covers [0, duration) and never adds the exact terminal frame', () => {
  assert.equal(calculateVideoFrameCount(2, 30), 60);
  assert.equal(calculateVideoFrameCount(2.01, 30), 61);
  assert.equal(calculateVideoFrameCount(2.3, 25), 58);
});
