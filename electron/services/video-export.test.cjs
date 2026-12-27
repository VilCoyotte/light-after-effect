const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { mkdtemp, readFile, readdir, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { VideoExportService, buildFfmpegArgs, validateOptions } = require('./video-export.cjs');

const baseOptions = {
  format: 'mov',
  quality: 'high',
  width: 100,
  height: 100,
  fps: 25,
  frameCount: 3,
  backgroundColor: '#203040',
  projectName: 'Essai été',
};

test('video options select exact codecs, alpha, quality levels, no audio and faststart', () => {
  const mov = buildFfmpegArgs(validateOptions(baseOptions), '/tmp/test.mov');
  assert.ok(mov.includes('qtrle'));
  assert.ok(mov.includes('argb'));
  assert.ok(mov.includes('-an'));
  assert.equal(mov.at(-1), '/tmp/test.mov');

  for (const [quality, crf] of [
    ['standard', '23'],
    ['high', '18'],
    ['maximum', '14'],
  ]) {
    const mp4 = buildFfmpegArgs(validateOptions({ ...baseOptions, format: 'mp4', quality }), '/tmp/test.mp4');
    assert.ok(mp4.includes('libx264'));
    assert.ok(mp4.includes('yuv420p'));
    assert.ok(mp4.includes(crf));
    assert.ok(mp4.includes('+faststart'));
    assert.ok(mp4.includes('-an'));
  }
  assert.throws(() => validateOptions({ ...baseOptions, format: 'mp4', width: 101 }), /paires/);
});

test('real FFmpeg produces a lossless transparent QTRLE MOV at the chosen path', async (t) => {
  if (!(await executableAvailable('ffmpeg')) || !(await executableAvailable('ffprobe'))) {
    t.skip('FFmpeg and FFprobe are not installed.');
    return;
  }
  const directory = await mkdtemp(path.join(tmpdir(), 'lae-video été test '));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const outputPath = path.join(directory, 'composition été.mov');
  const service = new VideoExportService({
    dialogs: { showSaveDialog: async () => ({ canceled: false, filePath: outputPath }) },
    systemShell: { showItemInFolder() {} },
  });
  const progressMessages = [];
  const window = {
    isDestroyed: () => false,
    webContents: { send: (_name, message) => progressMessages.push(message) },
  };
  const destination = await service.start(window, baseOptions);
  assert.equal(destination.outputPath, outputPath);
  const frame = Buffer.alloc(baseOptions.width * baseOptions.height * 4);
  for (let index = 0; index < frame.length; index += 4) {
    frame[index] = 77;
    frame[index + 1] = 120;
    frame[index + 2] = 200;
    frame[index + 3] = 0;
  }
  setPixel(frame, 100, 10, 10, [240, 40, 20, 255]);
  setPixel(frame, 100, 30, 30, [25, 100, 230, 128]);
  setPixel(frame, 100, 60, 60, [240, 240, 240, 64]);
  for (let index = 0; index < baseOptions.frameCount; index += 1) await service.writeFrame(frame);
  const result = await service.finish();
  const probe = result.probe.streams[0];
  assert.equal(probe.codec_name, 'qtrle');
  assert.equal(probe.pix_fmt, 'argb');
  assert.equal(Number(probe.width), 100);
  assert.equal(Number(probe.height), 100);
  assert.equal(probe.nb_frames, '3');
  assert.equal(probe.avg_frame_rate, '25/1');
  const streams = await capture('ffprobe', [
    '-v',
    'error',
    '-show_entries',
    'stream=codec_type',
    '-of',
    'csv=p=0',
    outputPath,
  ]);
  assert.deepEqual(streams.trim().split('\n'), ['video'], 'the MOV contains no audio stream');
  const decoded = await captureBuffer('ffmpeg', [
    '-v',
    'error',
    '-i',
    outputPath,
    '-frames:v',
    '1',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgba',
    'pipe:1',
  ]);
  assert.equal(decoded.length, 100 * 100 * 4);
  assert.equal(decoded[3], 0, 'background remains fully transparent');
  assert.equal(decoded[pixelOffset(100, 10, 10) + 3], 255, 'opaque content remains opaque');
  assert.equal(decoded[pixelOffset(100, 30, 30) + 3], 128, 'partial transparency survives QTRLE');
  assert.equal(decoded[pixelOffset(100, 60, 60) + 3], 64, 'antialiased edge alpha survives QTRLE');
  assert.ok(progressMessages.some((message) => message.generatedFrames === 3));
});

test('MP4 export composes opaque pixels, confirms overwrite, and cancellation preserves old output', async (t) => {
  if (!(await executableAvailable('ffmpeg')) || !(await executableAvailable('ffprobe'))) {
    t.skip('FFmpeg and FFprobe are not installed.');
    return;
  }
  const directory = await mkdtemp(path.join(tmpdir(), 'lae-video-cancel-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const outputPath = path.join(directory, 'existing.mp4');
  await writeFile(outputPath, 'existing export');
  const refusingService = new VideoExportService({
    dialogs: {
      showSaveDialog: async () => ({ canceled: false, filePath: outputPath }),
      showMessageBox: async () => ({ response: 0 }),
    },
    systemShell: { showItemInFolder() {} },
  });
  assert.equal(await refusingService.start(null, { ...baseOptions, format: 'mp4' }), null);
  assert.equal(await readFile(outputPath, 'utf8'), 'existing export');

  const service = new VideoExportService({
    dialogs: {
      showSaveDialog: async () => ({ canceled: false, filePath: path.join(directory, 'cancel.mp4') }),
    },
    systemShell: { showItemInFolder() {} },
  });
  await service.start(null, { ...baseOptions, format: 'mp4', frameCount: 500 });
  await service.cancel();
  assert.deepEqual(await readdir(directory), ['existing.mp4'], 'cancel removes only the temporary output');
  assert.equal(await readFile(outputPath, 'utf8'), 'existing export');

  const mp4Path = path.join(directory, 'composition été.mp4');
  const mp4Service = new VideoExportService({
    dialogs: { showSaveDialog: async () => ({ canceled: false, filePath: mp4Path }) },
    systemShell: { showItemInFolder() {} },
  });
  const mp4Options = { ...baseOptions, format: 'mp4', frameCount: 3 };
  await mp4Service.start(null, mp4Options);
  const opaqueFrame = Buffer.alloc(100 * 100 * 4);
  for (let index = 0; index < opaqueFrame.length; index += 4) {
    opaqueFrame[index] = 32;
    opaqueFrame[index + 1] = 64;
    opaqueFrame[index + 2] = 96;
    opaqueFrame[index + 3] = 255;
  }
  for (let index = 0; index < 3; index += 1) await mp4Service.writeFrame(opaqueFrame);
  const mp4Result = await mp4Service.finish();
  assert.equal(mp4Result.probe.streams[0].codec_name, 'h264');
  assert.equal(mp4Result.probe.streams[0].pix_fmt, 'yuv420p');
  assert.equal(mp4Result.probe.streams[0].avg_frame_rate, '25/1');
  assert.equal(mp4Result.probe.streams[0].nb_frames, '3');
  const mp4Streams = await capture('ffprobe', [
    '-v',
    'error',
    '-show_entries',
    'stream=codec_type',
    '-of',
    'csv=p=0',
    mp4Path,
  ]);
  assert.deepEqual(mp4Streams.trim().split('\n'), ['video'], 'the MP4 contains no audio stream');
  const mp4Pixels = await captureBuffer('ffmpeg', [
    '-v',
    'error',
    '-i',
    mp4Path,
    '-frames:v',
    '1',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'rgb24',
    'pipe:1',
  ]);
  const sample = (50 * 100 + 50) * 3;
  assert.ok(Math.abs(mp4Pixels[sample] - 32) < 8, 'the opaque background red component is retained');
  assert.ok(Math.abs(mp4Pixels[sample + 1] - 64) < 8, 'the opaque background green component is retained');
  assert.ok(Math.abs(mp4Pixels[sample + 2] - 96) < 8, 'the opaque background blue component is retained');
});

function setPixel(buffer, width, x, y, rgba) {
  Buffer.from(rgba).copy(buffer, pixelOffset(width, x, y));
}

function pixelOffset(width, x, y) {
  return (y * width + x) * 4;
}

function executableAvailable(command) {
  return new Promise((resolve) => {
    const child = spawn(command, ['-version'], { stdio: 'ignore' });
    child.once('error', () => resolve(false));
    child.once('close', (code) => resolve(code === 0));
  });
}

function capture(command, args) {
  return captureBuffer(command, args).then((output) => output.toString('utf8'));
}

function captureBuffer(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = [];
    let stderr = '';
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.once('error', reject);
    child.once('close', (code) =>
      code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`${command} failed: ${stderr}`)),
    );
  });
}
