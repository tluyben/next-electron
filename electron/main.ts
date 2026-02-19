import { app, BrowserWindow, dialog, shell } from 'electron';
import path from 'path';
import fs from 'fs';
import net from 'net';
import { ChildProcess, spawn } from 'child_process';

// ─── Types ───────────────────────────────────────────────────────────────────

interface DbManifest {
  databases: Array<{
    envVar: string;
    filename: string;
    format: 'url' | 'path'; // file:./x.db vs /x.db
  }>;
  envOverrides: Record<string, string>; // other env vars with placeholder paths
}

// ─── Globals ─────────────────────────────────────────────────────────────────

let mainWindow: BrowserWindow | null = null;
let serverProcess: ChildProcess | null = null;
let serverPort: number | null = null;

const isDev = !app.isPackaged;

// ─── Paths ───────────────────────────────────────────────────────────────────

function getNextAppDir(): string {
  if (isDev) {
    return path.join(__dirname, '../../app-resources/next-app');
  }
  return path.join(process.resourcesPath, 'next-app');
}

function getUserDataDir(): string {
  return path.join(app.getPath('userData'), 'data');
}

// ─── Port finding ────────────────────────────────────────────────────────────

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        reject(new Error('Failed to get server address'));
        return;
      }
      const port = address.port;
      server.close(() => resolve(port));
    });
  });
}

// ─── Database initialization ──────────────────────────────────────────────────

function initDatabases(nextAppDir: string): Record<string, string> {
  const manifestPath = path.join(nextAppDir, 'db-manifest.json');
  const userDataDir = getUserDataDir();
  const envOverrides: Record<string, string> = {};

  if (!fs.existsSync(manifestPath)) {
    return envOverrides;
  }

  const manifest: DbManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));

  // Ensure userData/data directory exists
  fs.mkdirSync(userDataDir, { recursive: true });

  for (const db of manifest.databases) {
    const bundledDbPath = path.join(nextAppDir, 'data', db.filename);
    const userDbPath = path.join(userDataDir, db.filename);

    // Copy bundled DB to userData on first run
    if (!fs.existsSync(userDbPath) && fs.existsSync(bundledDbPath)) {
      console.log(`[init] Copying database ${db.filename} to userData`);
      fs.copyFileSync(bundledDbPath, userDbPath);
    }

    // Set the env var override to point to the userData location
    if (db.format === 'url') {
      envOverrides[db.envVar] = `file:${userDbPath}`;
    } else {
      envOverrides[db.envVar] = userDbPath;
    }
  }

  // Apply any other env overrides from the manifest (non-db path vars)
  for (const [key, value] of Object.entries(manifest.envOverrides || {})) {
    envOverrides[key] = value.replace('{{USERDATA}}', userDataDir);
  }

  return envOverrides;
}

// ─── Next.js server ───────────────────────────────────────────────────────────

function resolveServerScript(nextAppDir: string): { serverScript: string; serverCwd: string } {
  // Read the manifest written by create-package to find the correct server.js location
  const manifestPath = path.join(nextAppDir, 'next-electron.json');
  if (fs.existsSync(manifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as { serverScript: string };
    const serverScript = path.join(nextAppDir, manifest.serverScript);
    return { serverScript, serverCwd: path.dirname(serverScript) };
  }
  // Fallback: assume server.js at the root
  return { serverScript: path.join(nextAppDir, 'server.js'), serverCwd: nextAppDir };
}

async function startNextServer(): Promise<number> {
  const port = await findFreePort();
  const nextAppDir = getNextAppDir();
  const { serverScript, serverCwd } = resolveServerScript(nextAppDir);

  if (!fs.existsSync(serverScript)) {
    const msg = `Next.js server not found at ${serverScript}.\nRun "npm run create-package /path/to/your/nextjs/project" first.`;
    dialog.showErrorBox('Missing Next.js app', msg);
    app.quit();
    process.exit(1);
  }

  const dbEnvOverrides = initDatabases(nextAppDir);

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PORT: String(port),
    HOSTNAME: '127.0.0.1',
    NODE_ENV: 'production',
    ...dbEnvOverrides,
  };

  // Load .env from the next-app dir (values are overridden by dbEnvOverrides above)
  const envFilePath = path.join(nextAppDir, '.env');
  if (fs.existsSync(envFilePath)) {
    const lines = fs.readFileSync(envFilePath, 'utf-8').split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx === -1) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      const value = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
      // Don't override values already set (dbEnvOverrides take priority)
      if (!(key in dbEnvOverrides) && !(key in (process.env as object))) {
        env[key] = value;
      }
    }
  }

  console.log(`[server] Starting Next.js server on port ${port}`);
  console.log(`[server] server.js: ${serverScript}`);
  console.log(`[server] cwd: ${serverCwd}`);

  serverProcess = spawn(process.execPath, [serverScript], {
    env,
    cwd: serverCwd,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  serverProcess.stdout?.on('data', (data: Buffer) => {
    process.stdout.write(`[next] ${data.toString()}`);
  });

  serverProcess.stderr?.on('data', (data: Buffer) => {
    process.stderr.write(`[next:err] ${data.toString()}`);
  });

  serverProcess.on('exit', (code) => {
    console.log(`[server] Next.js process exited with code ${code}`);
  });

  await waitForServer(port);
  serverPort = port;
  return port;
}

// ─── Wait for server ──────────────────────────────────────────────────────────

async function waitForServer(port: number, timeoutMs = 30000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      // Simple TCP connect check (faster than HTTP)
      await new Promise<void>((resolve, reject) => {
        const sock = net.createConnection({ port, host: '127.0.0.1' });
        sock.on('connect', () => { sock.destroy(); resolve(); });
        sock.on('error', reject);
        sock.setTimeout(500, () => { sock.destroy(); reject(new Error('timeout')); });
      });
      console.log(`[server] Next.js ready on port ${port}`);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  console.warn('[server] Timed out waiting for Next.js server — loading anyway');
}

// ─── Window ───────────────────────────────────────────────────────────────────

function createWindow(port: number): void {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
    show: false,
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow!.show();
  });

  // Open external links in the OS browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://127.0.0.1') || url.startsWith('http://localhost')) {
      return { action: 'allow' };
    }
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.loadURL(`http://127.0.0.1:${port}`);

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// ─── App lifecycle ────────────────────────────────────────────────────────────

app.whenReady().then(async () => {
  try {
    const port = await startNextServer();
    createWindow(port);
  } catch (err) {
    console.error('[main] Fatal error:', err);
    dialog.showErrorBox('Startup Error', String(err));
    app.quit();
  }

  app.on('activate', () => {
    // macOS: re-create window when dock icon is clicked
    if (BrowserWindow.getAllWindows().length === 0 && serverPort !== null) {
      createWindow(serverPort);
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  if (serverProcess && !serverProcess.killed) {
    console.log('[main] Stopping Next.js server...');
    serverProcess.kill('SIGTERM');
  }
});
