const { spawn } = require('node:child_process');
const path = require('node:path');

const videoServerUrl = 'http://127.0.0.1:4321/api/video-export/check';
const children = new Set();
let ownsVideoServer = false;
let stopping = false;

async function waitForVideoServer(child) {
  for (let attempt = 0; attempt < 80; attempt++) {
    if (child?.exitCode !== null && child?.exitCode !== undefined)
      throw new Error('Le service vidéo local s’est arrêté avant de devenir disponible.');
    try {
      const response = await fetch(videoServerUrl);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error('Le service vidéo local n’a pas répondu sur le port 4321.');
}

function stopChildren(signal = 'SIGTERM') {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (child.exitCode === null) child.kill(signal);
  }
}

async function start() {
  let videoServer;
  try {
    const response = await fetch(videoServerUrl);
    if (!response.ok) throw new Error('Existing video service did not respond successfully.');
  } catch {
    videoServer = spawn(process.execPath, [path.join(__dirname, 'video-export-server.cjs')], {
      stdio: 'inherit',
    });
    ownsVideoServer = true;
    children.add(videoServer);
    videoServer.once('exit', (code) => {
      if (stopping) return;
      stopChildren();
      process.exitCode = code || 1;
    });
    await waitForVideoServer(videoServer);
  }

  const cli = require.resolve('@angular/cli/bin/ng.js');
  const angular = spawn(process.execPath, [cli, 'serve', ...process.argv.slice(2)], { stdio: 'inherit' });
  children.add(angular);
  angular.once('exit', (code) => {
    if (ownsVideoServer && videoServer?.exitCode === null) videoServer.kill('SIGTERM');
    if (!stopping) stopping = true;
    process.exitCode = code ?? 1;
  });
}

process.on('SIGINT', () => stopChildren('SIGINT'));
process.on('SIGTERM', () => stopChildren('SIGTERM'));
process.on('exit', () => {
  for (const child of children) {
    if (child.exitCode === null) child.kill('SIGTERM');
  }
});

start().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  stopChildren();
  process.exitCode = 1;
});
