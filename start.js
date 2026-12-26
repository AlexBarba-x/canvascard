// start.js — launches Canvas Card main server + Indigo AI server together
// On Render, both run in the same container/process group.
'use strict';
const { spawn } = require('child_process');
const path = require('path');

// Ensure data directories exist. Prefer DATA_DIR (Render disk at /data);
// fall back to a local folder if that mount is missing or not writable.
const fs = require('fs');
function resolveDataDir() {
  const preferred = process.env.DATA_DIR || '/data';
  try {
    fs.mkdirSync(preferred, { recursive: true });
    fs.accessSync(preferred, fs.constants.W_OK);
    return preferred;
  } catch (e) {
    const fallback = path.join(__dirname, '.data');
    console.error('[start] DATA_DIR', preferred, 'unavailable (' + e.message + '); using', fallback);
    fs.mkdirSync(fallback, { recursive: true });
    return fallback;
  }
}
const DATA_DIR = resolveDataDir();
process.env.DATA_DIR = DATA_DIR;
const dirs = [
  DATA_DIR,
  path.join(DATA_DIR, 'print-orders'),
  path.join(DATA_DIR, 'orders'),
  path.join(DATA_DIR, 'user-data'),
  path.join(DATA_DIR, 'email-outbox'),
  path.join(DATA_DIR, 'private'),
];
for (const d of dirs) {
  try { fs.mkdirSync(d, { recursive: true }); console.log('[start] ensured', d); }
  catch (e) { console.error('[start] could not create', d, e.message); }
}

function launch(cmd, args, label, env) {
  const proc = spawn(cmd, args, {
    stdio: 'inherit',
    env: Object.assign({}, process.env, env || {}),
    cwd: __dirname,
  });
  proc.on('exit', (code, signal) => {
    console.error(`[start] ${label} exited with code=${code} signal=${signal} — restarting in 3s`);
    setTimeout(() => launch(cmd, args, label, env), 3000);
  });
  proc.on('error', (e) => console.error(`[start] ${label} error:`, e.message));
  console.log(`[start] launched ${label}`);
}

// Launch main Canvas Card server
launch('node', ['server.js'], 'canvascard-main');

// Launch Indigo AI server on port 8901 (proxied by main server)
launch('node', ['--experimental-vm-modules', 'indigo/server.mjs'], 'indigo-ai', {
  STATIC_ROOT: __dirname,
  INDIGO_PORT: '8901',
});
