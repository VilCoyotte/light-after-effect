const { spawn } = require('node:child_process');
const path = require('node:path');
const electronPath = require('electron');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electronPath, [path.join(__dirname, '../tests/electron/mcp.integration.cjs')], {
  cwd: path.join(__dirname, '..'),
  env,
  stdio: 'inherit',
});

child.once('error', (error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
child.once('exit', (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0);
  if (process.exitCode === 0) process.stdout.write('Electron MCP integration exited successfully.\n');
});
