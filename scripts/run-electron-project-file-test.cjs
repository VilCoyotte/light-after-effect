const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const electronPath = require('electron');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

async function main() {
  const appDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'lae-electron-files-app-'));
  try {
    await fs.writeFile(path.join(appDirectory, 'package.json'), JSON.stringify({ main: 'index.cjs' }));
    await fs.writeFile(
      path.join(appDirectory, 'index.cjs'),
      `require(${JSON.stringify(path.resolve(__dirname, '../tests/electron/project-save.integration.cjs'))});\n`,
    );
    const child = spawn(electronPath, ['--no-sandbox', appDirectory], {
      cwd: path.join(__dirname, '..'),
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk) => {
      output += chunk.toString();
      process.stdout.write(chunk);
    });
    child.stderr.on('data', (chunk) => process.stderr.write(chunk));
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (exitCode, signal) => resolve(exitCode ?? (signal ? 1 : 0)));
    });
    if (
      code === 0 &&
      !output.includes('Electron project, animated-clip and personal-library IPC integration passed')
    )
      throw new Error('Electron exited before the project file integration reached its success assertion.');
    process.exitCode = code;
  } finally {
    await fs.rm(appDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

main().catch((error) => {
  process.stderr.write(`${error.stack ?? error}\n`);
  process.exitCode = 1;
});
