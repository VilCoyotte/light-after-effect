const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const API_PATH = '/api/video-export';
const PORT = Number(process.env.LAE_VIDEO_EXPORT_PORT || 4321);
const QUALITY_CRFS = { standard: 23, high: 18, maximum: 14 };
const sessions = new Map();

function sendJson(response, statusCode, value) {
  response.writeHead(statusCode, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

function validateOrigin(request) {
  const origin = request.headers.origin;
  if (!origin) return;
  let host;
  try {
    host = new URL(origin);
  } catch {
    throw Object.assign(new Error('Origine HTTP invalide.'), { statusCode: 403 });
  }
  if (host.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(host.hostname)) {
    throw Object.assign(new Error('Le service vidéo local refuse cette origine.'), { statusCode: 403 });
  }
}

async function readJson(request, maxBytes = 8192) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes)
      throw Object.assign(new Error('La requête est trop volumineuse.'), { statusCode: 413 });
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('Le JSON reçu est invalide.'), { statusCode: 400 });
  }
}

function capture(command, args) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    child.once('error', () => resolve({ code: -1, stdout, stderr }));
    child.once('close', (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

async function checkTools() {
  const [version, encoders] = await Promise.all([
    capture('ffmpeg', ['-version']),
    capture('ffmpeg', ['-hide_banner', '-encoders']),
  ]);
  const output = `${encoders.stdout}\n${encoders.stderr}`;
  return {
    available: version.code === 0,
    ffprobeAvailable: (await capture('ffprobe', ['-version'])).code === 0,
    qtrleAvailable: /\bqtrle\b/.test(output),
    libx264Available: /\blibx264\b/.test(output),
    version: version.stdout.split('\n')[0],
  };
}

function normalizeOptions(value) {
  if (!value || !['mov', 'mp4'].includes(value.format))
    throw Object.assign(new Error('Format vidéo invalide.'), { statusCode: 400 });
  for (const key of ['width', 'height', 'fps', 'frameCount']) {
    if (!Number.isInteger(value[key]) || value[key] <= 0)
      throw Object.assign(new Error(`Paramètre vidéo invalide : ${key}.`), { statusCode: 400 });
  }
  if (
    value.width > 3840 ||
    value.height > 2160 ||
    value.frameCount > 1_000_000 ||
    ![24, 25, 30, 50, 60].includes(value.fps)
  ) {
    throw Object.assign(
      new Error('La cadence, les dimensions ou la durée dépassent les limites prises en charge.'),
      {
        statusCode: 400,
      },
    );
  }
  if (value.format === 'mp4' && (value.width % 2 || value.height % 2))
    throw Object.assign(new Error('Les dimensions MP4 doivent être paires pour YUV420P.'), {
      statusCode: 400,
    });
  if (value.format === 'mp4' && !Object.hasOwn(QUALITY_CRFS, value.quality))
    throw Object.assign(new Error('Niveau de qualité MP4 invalide.'), { statusCode: 400 });
  if (value.format === 'mp4' && !/^#[0-9a-f]{6}$/i.test(value.backgroundColor))
    throw Object.assign(new Error('Couleur de fond MP4 invalide.'), { statusCode: 400 });
  return {
    format: value.format,
    width: value.width,
    height: value.height,
    fps: value.fps,
    frameCount: value.frameCount,
    quality: value.quality,
    backgroundColor: value.backgroundColor,
    fileName: String(value.fileName || value.projectName || 'composition').slice(0, 120),
  };
}

function outputName(fileName, format) {
  const safeName =
    fileName
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
      .trim()
      .replace(/\.(mov|mp4)$/i, '') || 'composition';
  return `${safeName}.${format}`;
}

function ffmpegArgs(options, outputPath) {
  const args = [
    '-hide_banner',
    '-loglevel',
    'error',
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
  return [...args, outputPath];
}

function createSession(options) {
  const id = randomUUID();
  return fsp.mkdtemp(path.join(os.tmpdir(), `lae-export-${id}-`)).then((directory) => {
    const outputPath = path.join(directory, `output.${options.format}`);
    const child = spawn('ffmpeg', ffmpegArgs(options, outputPath), { stdio: ['pipe', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-16_000);
    });
    const completion = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code) =>
        code === 0
          ? resolve()
          : reject(new Error(stderr.trim() || `FFmpeg s’est arrêté avec le code ${code}.`)),
      );
    });
    completion.catch(() => undefined);
    const session = {
      id,
      options,
      outputPath,
      outputName: outputName(options.fileName, options.format),
      directory,
      child,
      completion,
      receivedFrames: 0,
      frameBytes: options.width * options.height * 4,
    };
    sessions.set(id, session);
    return session;
  });
}

async function writeFrames(request, session) {
  const contentLength = Number(request.headers['content-length']);
  const frameCount = contentLength / session.frameBytes;
  if (!Number.isInteger(frameCount) || frameCount < 1)
    throw Object.assign(new Error('Taille de bloc d’images invalide.'), { statusCode: 400 });
  if (session.receivedFrames + frameCount > session.options.frameCount)
    throw Object.assign(new Error('Le nombre d’images dépasse la durée annoncée.'), { statusCode: 400 });

  let receivedBytes = 0;
  for await (const chunk of request) {
    receivedBytes += chunk.length;
    if (receivedBytes > contentLength)
      throw Object.assign(new Error('Bloc d’images trop volumineux.'), { statusCode: 413 });
    if (!session.child.stdin.write(chunk))
      await new Promise((resolve, reject) => {
        session.child.stdin.once('drain', resolve);
        session.child.stdin.once('error', reject);
      });
  }
  if (receivedBytes !== contentLength)
    throw Object.assign(new Error('Bloc d’images incomplet.'), { statusCode: 400 });
  session.receivedFrames += frameCount;
}

async function removeSession(session, terminate = false) {
  sessions.delete(session.id);
  if (terminate && session.child.exitCode === null) session.child.kill('SIGTERM');
  await session.completion.catch(() => undefined);
  await fsp.rm(session.directory, { recursive: true, force: true });
}

const server = http.createServer(async (request, response) => {
  try {
    validateOrigin(request);
    const url = new URL(request.url, 'http://127.0.0.1');
    if (request.method === 'GET' && url.pathname === `${API_PATH}/check`) {
      sendJson(response, 200, await checkTools());
      return;
    }
    if (request.method === 'POST' && url.pathname === `${API_PATH}/sessions`) {
      const options = normalizeOptions(await readJson(request));
      const tools = await checkTools();
      const requiredEncoder = options.format === 'mov' ? tools.qtrleAvailable : tools.libx264Available;
      if (!tools.available || !requiredEncoder)
        throw Object.assign(new Error('FFmpeg ne dispose pas de l’encodeur demandé.'), { statusCode: 503 });
      const session = await createSession(options);
      sendJson(response, 201, {
        id: session.id,
        outputName: session.outputName,
        width: options.width,
        height: options.height,
        frameCount: options.frameCount,
      });
      return;
    }

    const match = url.pathname.match(/^\/api\/video-export\/sessions\/([\da-f-]+)(?:\/(frames|finish))?$/i);
    if (!match) {
      sendJson(response, 404, { error: 'Route vidéo inconnue.' });
      return;
    }
    const session = sessions.get(match[1]);
    if (!session)
      throw Object.assign(new Error('Session d’export expirée ou inconnue.'), { statusCode: 404 });

    if (request.method === 'POST' && match[2] === 'frames') {
      await writeFrames(request, session);
      response.writeHead(204);
      response.end();
      return;
    }
    if (request.method === 'POST' && match[2] === 'finish') {
      if (session.receivedFrames !== session.options.frameCount)
        throw Object.assign(new Error('Toutes les images n’ont pas été transmises.'), { statusCode: 400 });
      session.child.stdin.end();
      await session.completion;
      const file = await fsp.stat(session.outputPath);
      response.writeHead(200, {
        'content-type': session.options.format === 'mov' ? 'video/quicktime' : 'video/mp4',
        'content-length': file.size,
        'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(session.outputName)}`,
        'x-video-output-name': encodeURIComponent(session.outputName),
      });
      const stream = fs.createReadStream(session.outputPath);
      stream.once('error', () => response.destroy());
      stream.once('close', () => void removeSession(session));
      stream.pipe(response);
      return;
    }
    if (request.method === 'DELETE' && !match[2]) {
      await removeSession(session, true);
      response.writeHead(204);
      response.end();
      return;
    }
    sendJson(response, 405, { error: 'Méthode HTTP non prise en charge.' });
  } catch (error) {
    if (!response.headersSent)
      sendJson(response, error.statusCode || 500, { error: error.message || 'Erreur du service vidéo.' });
    else response.destroy();
  }
});

server.listen(PORT, '127.0.0.1', () => {
  process.stdout.write(`Service vidéo local actif sur http://127.0.0.1:${PORT}${API_PATH}\n`);
});

server.on('error', (error) => {
  process.stderr.write(`Impossible de démarrer le service vidéo local : ${error.message}\n`);
  process.exitCode = 1;
});

process.on('SIGINT', () => {
  for (const session of sessions.values()) void removeSession(session, true);
  server.close(() => process.exit(0));
});
process.on('SIGTERM', () => {
  for (const session of sessions.values()) void removeSession(session, true);
  server.close(() => process.exit(0));
});
