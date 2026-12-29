const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { dialog, shell } = require('electron');

const QUALITY_CRFS = { standard: 23, high: 18, maximum: 14 };

class VideoExportService {
  constructor({ processSpawn = spawn, filesystem = fs, dialogs = dialog, systemShell = shell } = {}) {
    this.spawn = processSpawn;
    this.fs = filesystem;
    this.dialogs = dialogs;
    this.shell = systemShell;
    this.active = null;
    this.lastOutputPath = null;
  }

  async checkTools() {
    const [ffmpeg, ffprobe, encoders] = await Promise.all([
      this.runCapture('ffmpeg', ['-version']),
      this.runCapture('ffprobe', ['-version']),
      this.runCapture('ffmpeg', ['-hide_banner', '-encoders']),
    ]);
    const available = ffmpeg.code === 0 && ffprobe.code === 0;
    const output = `${encoders.stdout}\n${encoders.stderr}`;
    return {
      available,
      version: ffmpeg.stdout.split('\n')[0],
      ffprobeAvailable: ffprobe.code === 0,
      qtrleAvailable: /\bqtrle\b/.test(output),
      libx264Available: /\blibx264\b/.test(output),
    };
  }

  async start(window, options, translate = (key) => key) {
    if (this.active) throw new Error('Un export vidéo est déjà en cours.');
    const normalized = validateOptions(options);
    const tools = await this.checkTools();
    if (!tools.available || !tools.ffprobeAvailable) {
      throw new Error('FFmpeg et FFprobe sont nécessaires. Installez-les avec : sudo apt install ffmpeg');
    }
    if (normalized.format === 'mov' && !tools.qtrleAvailable) {
      throw new Error('L’encodeur QTRLE est absent de cette installation FFmpeg.');
    }
    if (normalized.format === 'mp4' && !tools.libx264Available) {
      throw new Error('L’encodeur libx264 est absent de cette installation FFmpeg.');
    }

    const extension = `.${normalized.format}`;
    const picked = await this.dialogs.showSaveDialog(window, {
      title: translate('export.title'),
      defaultPath: `${safeFileName(normalized.projectName)}${extension}`,
      filters: [
        {
          name: translate(normalized.format === 'mov' ? 'export.quicktime' : 'export.videoMp4'),
          extensions: [normalized.format],
        },
      ],
    });
    if (picked.canceled || !picked.filePath) return null;
    const parsed = path.parse(picked.filePath);
    const outputPath = path.join(parsed.dir, `${parsed.name}${extension}`);
    try {
      await this.fs.access(outputPath);
      const answer = await this.dialogs.showMessageBox(window, {
        type: 'warning',
        buttons: [translate('common.cancel'), translate('export.replace')],
        defaultId: 0,
        cancelId: 0,
        title: translate('export.replaceTitle'),
        message: translate('export.replacePrompt', { file: path.basename(outputPath) }),
      });
      if (answer.response !== 1) return null;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }

    const tempPath = path.join(parsed.dir, `.${parsed.name}.${randomUUID()}.partial${extension}`);
    const args = buildFfmpegArgs(normalized, tempPath);
    const child = this.spawn('ffmpeg', args, { stdio: ['pipe', 'ignore', 'pipe', 'pipe'] });
    const active = {
      child,
      window,
      options: normalized,
      outputPath,
      tempPath,
      generatedFrames: 0,
      encodedFrames: 0,
      startedAt: Date.now(),
      cancelled: false,
      closed: new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('close', (code, signal) => {
          if (code === 0 && !active.cancelled) resolve();
          else
            reject(new Error(active.cancelled ? 'Export annulé.' : `FFmpeg a échoué (${signal || code}).`));
        });
      }),
    };
    this.active = active;
    let progressText = '';
    child.stdio[3].setEncoding('utf8');
    child.stdio[3].on('data', (chunk) => {
      progressText += chunk;
      const lines = progressText.split('\n');
      progressText = lines.pop() || '';
      for (const line of lines) {
        const [key, value] = line.split('=');
        if (key === 'frame' && Number.isFinite(Number(value))) active.encodedFrames = Number(value);
        if (key === 'progress') this.sendProgress(window, active);
      }
    });
    child.stderr.on('data', (chunk) => {
      active.stderr = `${active.stderr || ''}${chunk}`.slice(-16_000);
    });
    return {
      outputPath,
      width: normalized.width,
      height: normalized.height,
      totalFrames: normalized.frameCount,
    };
  }

  async writeFrame(data) {
    const active = this.requireActive();
    if (active.cancelled) throw new Error('Export annulé.');
    if (
      !(data instanceof Uint8Array) ||
      data.byteLength !== active.options.width * active.options.height * 4
    ) {
      throw new Error('Données de l’image vidéo invalides.');
    }
    const buffer = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    if (!active.child.stdin.write(buffer)) await once(active.child.stdin, 'drain');
    active.generatedFrames += 1;
    this.sendProgress(active.window, active);
  }

  async finish() {
    const active = this.requireActive();
    active.child.stdin.end();
    try {
      await active.closed;
      const probe = await this.runCapture('ffprobe', [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=codec_name,codec_type,pix_fmt,width,height,avg_frame_rate,nb_frames,duration:format=duration',
        '-of',
        'json',
        active.tempPath,
      ]);
      if (probe.code !== 0) throw new Error('FFprobe n’a pas pu lire la vidéo finalisée.');
      const metadata = JSON.parse(probe.stdout);
      await this.fs.rename(active.tempPath, active.outputPath);
      this.lastOutputPath = active.outputPath;
      const stat = await this.fs.stat(active.outputPath);
      return { outputPath: active.outputPath, size: stat.size, probe: metadata };
    } catch (error) {
      await this.fs.rm(active.tempPath, { force: true });
      throw new Error(`${error.message}${active.stderr ? `\n${active.stderr.trim()}` : ''}`);
    } finally {
      this.active = null;
    }
  }

  async cancel() {
    const active = this.active;
    if (!active) return;
    active.cancelled = true;
    active.child.stdin.destroy();
    active.child.kill('SIGTERM');
    const killTimer = setTimeout(() => active.child.kill('SIGKILL'), 2_000);
    try {
      await active.closed;
    } catch {}
    clearTimeout(killTimer);
    await this.fs.rm(active.tempPath, { force: true });
    if (this.active === active) this.active = null;
  }

  openFolder(filePath) {
    if (!this.lastOutputPath || path.resolve(String(filePath)) !== path.resolve(this.lastOutputPath)) {
      throw new Error('Ce chemin ne correspond pas au dernier export vidéo généré.');
    }
    return this.shell.showItemInFolder(this.lastOutputPath);
  }

  requireActive() {
    if (!this.active) throw new Error('Aucun export vidéo actif.');
    return this.active;
  }

  sendProgress(window, active) {
    if (window?.webContents && !window.isDestroyed()) {
      const encodedFrames = Math.min(active.encodedFrames, active.options.frameCount);
      const elapsedSeconds = (Date.now() - active.startedAt) / 1000;
      const rate = encodedFrames / Math.max(elapsedSeconds, 0.1);
      window.webContents.send('video-export:progress', {
        generatedFrames: active.generatedFrames,
        encodedFrames,
        totalFrames: active.options.frameCount,
        elapsedSeconds,
        remainingSeconds: encodedFrames > 1 ? (active.options.frameCount - encodedFrames) / rate : null,
        percent: Math.min(99, (encodedFrames / active.options.frameCount) * 100),
      });
    }
  }

  runCapture(command, args) {
    return new Promise((resolve) => {
      const child = this.spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => (stdout += chunk));
      child.stderr.on('data', (chunk) => (stderr += chunk));
      child.once('error', () => resolve({ code: -1, stdout, stderr }));
      child.once('close', (code) => resolve({ code: code ?? -1, stdout, stderr }));
    });
  }
}

function validateOptions(options) {
  if (!options || (options.format !== 'mov' && options.format !== 'mp4'))
    throw new Error('Format vidéo invalide.');
  for (const key of ['width', 'height', 'fps', 'frameCount']) {
    if (!Number.isInteger(options[key]) || options[key] <= 0)
      throw new Error(`Paramètre vidéo invalide : ${key}.`);
  }
  if (
    options.width > 3840 ||
    options.height > 2160 ||
    options.frameCount > 1_000_000 ||
    ![24, 25, 30, 50, 60].includes(options.fps)
  ) {
    throw new Error('La cadence, les dimensions ou la durée dépassent les limites prises en charge.');
  }
  if (options.format === 'mp4' && (options.width % 2 || options.height % 2)) {
    throw new Error('Les dimensions MP4 doivent être paires pour YUV420P.');
  }
  if (options.format === 'mp4' && !Object.hasOwn(QUALITY_CRFS, options.quality)) {
    throw new Error('Niveau de qualité MP4 invalide.');
  }
  if (options.format === 'mp4' && !/^#[0-9a-f]{6}$/i.test(options.backgroundColor)) {
    throw new Error('Couleur de fond MP4 invalide.');
  }
  return { ...options };
}

function buildFfmpegArgs(options, outputPath) {
  const args = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-nostats',
    '-progress',
    'pipe:3',
    '-f',
    'rawvideo',
    '-pixel_format',
    'rgba',
    '-video_size',
    `${options.width}x${options.height}`,
    '-framerate',
    String(options.fps),
    '-i',
    'pipe:0',
    '-frames:v',
    String(options.frameCount),
    '-an',
  ];
  if (options.format === 'mov') {
    args.push('-c:v', 'qtrle', '-pix_fmt', 'argb', '-f', 'mov');
  } else {
    args.push(
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-crf',
      String(QUALITY_CRFS[options.quality]),
      '-preset',
      'medium',
      '-movflags',
      '+faststart',
      '-f',
      'mp4',
    );
  }
  args.push(outputPath);
  return args;
}

function safeFileName(name) {
  return String(name || 'composition').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_');
}

function once(emitter, event) {
  return new Promise((resolve, reject) => {
    const onError = (error) => {
      emitter.removeListener(event, onEvent);
      reject(error);
    };
    const onEvent = (...args) => {
      emitter.removeListener('error', onError);
      resolve(...args);
    };
    emitter.once(event, onEvent);
    emitter.once('error', onError);
  });
}

module.exports = { VideoExportService, buildFfmpegArgs, validateOptions };
