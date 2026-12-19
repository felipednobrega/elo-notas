import { mkdirSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const command = process.argv[2];
if (command === 'build') {
  mkdirSync('desktop/runtime', { recursive: true });
  copyFileSync(process.execPath, 'desktop/runtime/' + (process.platform === 'win32' ? 'node.exe' : 'node'));
  if(process.platform !== 'win32') { const {chmodSync}=await import('node:fs'); chmodSync('desktop/runtime/node',0o755); }
  const build = spawnSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build'], { stdio: 'inherit' });
  if (build.error) console.error(build.error.message);
  if (build.status !== 0) process.exit(build.status ?? 1);
  const result = spawnSync(process.execPath, ['node_modules/electron-builder/out/cli/cli.js', ...(process.platform === 'darwin' ? ['--mac','dmg','zip'] : ['--win','nsis','--x64'])], { stdio: 'inherit', env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' } });
  if (result.error) console.error(result.error.message);
  process.exit(result.status ?? 1);
} else {
  const electron = require('electron');
  const result = spawnSync(electron, ['.'], { stdio: 'inherit', env: { ...process.env, ELO_NODE_PATH: process.execPath, ELECTRON_RUN_AS_NODE: '' } });
  if (result.error) console.error(result.error.message);
  process.exit(result.status ?? 1);
}
