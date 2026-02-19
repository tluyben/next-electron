#!/usr/bin/env ts-node
/**
 * create-package.ts
 *
 * Usage:
 *   npm run create-package /path/to/your/nextjs/project [options]
 *
 * Options:
 *   --skip-build        Skip running `npm run build` (assume already built)
 *   --skip-electron     Only prepare app-resources, don't run electron-builder
 *   --target linux      Only build for linux (linux | mac | win | all)
 *
 * What it does:
 *   1. Ensures the Next.js project uses output: 'standalone'
 *   2. Builds the Next.js project
 *   3. Copies standalone output to app-resources/next-app/
 *   4. Backs up SQLite databases using the official SQLite backup API
 *   5. Copies & rewrites .env so paths work at runtime
 *   6. Rebuilds native modules (e.g. better-sqlite3) for Electron's Node.js
 *   7. Runs electron-builder to produce distributable binaries
 */

import path from 'path';
import fs from 'fs';
import { execSync, spawnSync } from 'child_process';
import Database from 'better-sqlite3';

// ─── CLI args ─────────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
const projectArg = args.find((a) => !a.startsWith('--'));
const skipBuild = args.includes('--skip-build');
const skipElectron = args.includes('--skip-electron');
const targetFlag = args.find((a) => a.startsWith('--target='))?.split('=')[1];

if (!projectArg) {
  console.error('Usage: npm run create-package /path/to/your/nextjs/project [--skip-build] [--skip-electron] [--target=linux|mac|win|all]');
  process.exit(1);
}

const projectPath = path.resolve(projectArg);
const rootDir = path.join(__dirname, '..');
const appResourcesDir = path.join(rootDir, 'app-resources', 'next-app');

// ─── Logging ──────────────────────────────────────────────────────────────────

function log(msg: string) { console.log(`\n▸ ${msg}`); }
function ok(msg: string)  { console.log(`  ✓ ${msg}`); }
function warn(msg: string) { console.warn(`  ⚠ ${msg}`); }
function fail(msg: string): never {
  console.error(`\n✗ ${msg}`);
  process.exit(1);
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function copyDirSync(src: string, dest: string) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirSync(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function findFiles(dir: string, pattern: RegExp, results: string[] = []): string[] {
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    // Skip node_modules and .next directories
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.next' || entry.name === '.git') continue;
      findFiles(fullPath, pattern, results);
    } else if (pattern.test(entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

function run(cmd: string, cwd: string, label: string) {
  console.log(`  $ ${cmd}`);
  const result = spawnSync(cmd, { shell: true, cwd, stdio: 'inherit' });
  if (result.status !== 0) {
    fail(`${label} failed (exit ${result.status})`);
  }
}

// ─── Step 1: Validate project ─────────────────────────────────────────────────

log('Validating Next.js project…');

if (!fs.existsSync(projectPath)) fail(`Project path does not exist: ${projectPath}`);

const pkgJsonPath = path.join(projectPath, 'package.json');
if (!fs.existsSync(pkgJsonPath)) fail(`No package.json found in ${projectPath}`);

const projectPkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf-8'));
const nextVersion: string | undefined =
  projectPkg.dependencies?.next || projectPkg.devDependencies?.next;

if (!nextVersion) fail('This does not appear to be a Next.js project (no "next" in dependencies).');
ok(`Found Next.js project: ${projectPkg.name ?? '(unnamed)'}, next@${nextVersion}`);

// ─── Step 2: Ensure output: 'standalone' ─────────────────────────────────────

log("Checking Next.js config for output: 'standalone'…");

type NextConfigPatch = { patched: boolean; configPath: string; original: string };

function patchNextConfig(): NextConfigPatch {
  const candidates = ['next.config.ts', 'next.config.mts', 'next.config.js', 'next.config.mjs', 'next.config.cjs'];
  let configPath = '';
  for (const c of candidates) {
    const p = path.join(projectPath, c);
    if (fs.existsSync(p)) { configPath = p; break; }
  }

  if (!configPath) {
    // Create minimal next.config.ts
    configPath = path.join(projectPath, 'next.config.ts');
    const content = `import type { NextConfig } from 'next';\nconst config: NextConfig = { output: 'standalone' };\nexport default config;\n`;
    fs.writeFileSync(configPath, content);
    ok('Created next.config.ts with output: standalone');
    return { patched: false, configPath, original: '' };
  }

  const original = fs.readFileSync(configPath, 'utf-8');

  if (/output\s*:\s*['"]standalone['"]/.test(original)) {
    ok("output: 'standalone' already set.");
    return { patched: false, configPath, original };
  }

  warn("output: 'standalone' not found — temporarily patching config for build…");

  // Try to inject into the config object. We look for the opening of the config export.
  let patched = original;

  // Strategy: insert `output: 'standalone',` after the first `{` in the config object
  // Works for most common patterns: `const config = {`, `module.exports = {`, etc.
  const insertAfter = /(\bNextConfig\b[^=]*=\s*\{|module\.exports\s*=\s*\{|export default\s*\{|const\s+\w+\s*(?::\s*NextConfig)?\s*=\s*\{)/;
  const match = insertAfter.exec(patched);
  if (match) {
    const insertPos = match.index + match[0].length;
    patched = patched.slice(0, insertPos) + "\n  output: 'standalone'," + patched.slice(insertPos);
    fs.writeFileSync(configPath, patched);
    ok('Patched config (will be restored after build)');
    return { patched: true, configPath, original };
  }

  warn('Could not auto-patch config. Proceeding anyway — build may fail without standalone output.');
  return { patched: false, configPath, original };
}

const configPatch = patchNextConfig();

// ─── Step 3: Install dependencies if needed ───────────────────────────────────

if (!fs.existsSync(path.join(projectPath, 'node_modules'))) {
  log('Installing project dependencies…');
  run('npm install', projectPath, 'npm install');
}

// ─── Step 4: Build Next.js project ───────────────────────────────────────────

if (!skipBuild) {
  log('Building Next.js project…');
  try {
    run('npm run build', projectPath, 'next build');
  } finally {
    // Always restore patched config
    if (configPatch.patched) {
      fs.writeFileSync(configPatch.configPath, configPatch.original);
      ok('Restored original next.config');
    }
  }
} else {
  if (configPatch.patched) {
    fs.writeFileSync(configPatch.configPath, configPatch.original);
  }
  warn('Skipping build (--skip-build)');
}

// ─── Step 5: Validate standalone output ──────────────────────────────────────

log('Validating standalone build output…');

const standaloneDir = path.join(projectPath, '.next', 'standalone');
const staticDir = path.join(projectPath, '.next', 'static');

if (!fs.existsSync(standaloneDir)) {
  fail(
    `.next/standalone not found. Make sure your next.config has output: 'standalone'.\n` +
    `Add this to your next.config.ts:\n  const config: NextConfig = { output: 'standalone' };`
  );
}
ok('Standalone build found');

// ─── Step 6: Copy standalone output ──────────────────────────────────────────

log('Copying standalone output to app-resources/next-app…');

// Clean destination
if (fs.existsSync(appResourcesDir)) {
  fs.rmSync(appResourcesDir, { recursive: true, force: true });
}
fs.mkdirSync(appResourcesDir, { recursive: true });

// Copy standalone (includes server.js + node_modules)
copyDirSync(standaloneDir, appResourcesDir);
ok('Copied standalone server');

// ── Detect server.js location ──────────────────────────────────────────────
// Next.js places server.js at the project root relative to outputFileTracingRoot.
// It may be at standalone root or in a subdirectory.
function findServerJs(dir: string, depth = 0): string | null {
  if (depth > 3) return null;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue;
    if (entry.name === 'server.js' && entry.isFile()) {
      return path.join(dir, 'server.js');
    }
    if (entry.isDirectory()) {
      const found = findServerJs(path.join(dir, entry.name), depth + 1);
      if (found) return found;
    }
  }
  return null;
}

const serverJsAbsolute = findServerJs(appResourcesDir);
if (!serverJsAbsolute) {
  fail('Could not find server.js in the standalone output. The Next.js build may have failed.');
}
const serverJsRelative = path.relative(appResourcesDir, serverJsAbsolute);
const serverCwdAbsolute = path.dirname(serverJsAbsolute);
ok(`Found server.js at: ${serverJsRelative}`);

// Copy .next/static next to server.js (where server.js expects it)
const destStaticDir = path.join(serverCwdAbsolute, '.next', 'static');
if (fs.existsSync(staticDir)) {
  copyDirSync(staticDir, destStaticDir);
  ok('Copied .next/static');
}

// Copy public dir next to server.js
const publicDir = path.join(projectPath, 'public');
if (fs.existsSync(publicDir)) {
  copyDirSync(publicDir, path.join(serverCwdAbsolute, 'public'));
  ok('Copied public/');
}

// Write server info manifest so Electron main.ts knows where to start
fs.writeFileSync(
  path.join(appResourcesDir, 'next-electron.json'),
  JSON.stringify({ serverScript: serverJsRelative }, null, 2)
);

// ─── Step 7: Back up SQLite databases ────────────────────────────────────────

log('Looking for SQLite databases…');

const dbPattern = /\.(db|sqlite|sqlite3|db3)(\.\w+)?$/i;
const dbFiles = findFiles(projectPath, dbPattern);

const dataDir = path.join(appResourcesDir, 'data');
fs.mkdirSync(dataDir, { recursive: true });

interface DbEntry {
  envVar: string;
  filename: string;
  format: 'url' | 'path';
}

const dbManifestEntries: DbEntry[] = [];

if (dbFiles.length === 0) {
  warn('No SQLite database files found.');
} else {
  for (const dbFile of dbFiles) {
    const filename = path.basename(dbFile);
    const destPath = path.join(dataDir, filename);
    console.log(`  Backing up: ${dbFile} → ${destPath}`);

    try {
      // VACUUM INTO creates an atomic, consistent backup (synchronous, SQLite built-in)
      const db = new Database(dbFile, { readonly: true });
      db.exec(`VACUUM INTO '${destPath.replace(/'/g, "''")}'`);
      db.close();
    } catch (err) {
      warn(`Could not backup ${filename} via VACUUM INTO, falling back to file copy: ${err}`);
      fs.copyFileSync(dbFile, destPath);
    }
    ok(`Database backed up: ${filename}`);
  }
}

// ─── Step 8: Process .env ─────────────────────────────────────────────────────

log('Processing .env…');

const envPath = path.join(projectPath, '.env');
const envLocalPath = path.join(projectPath, '.env.local');
const envProductionPath = path.join(projectPath, '.env.production');

const envOtherOverrides: Record<string, string> = {};

function processEnvFile(src: string, dbFilenames: string[]): string | null {
  if (!fs.existsSync(src)) return null;

  const lines = fs.readFileSync(src, 'utf-8').split('\n');
  const processed: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();

    // Keep comments and blank lines
    if (!trimmed || trimmed.startsWith('#')) {
      processed.push(line);
      continue;
    }

    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) { processed.push(line); continue; }

    const key = trimmed.slice(0, eqIdx).trim();
    let value = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');

    // Check if value references a database file
    const matchedDb = dbFilenames.find((fn) => value.includes(fn));
    if (matchedDb) {
      // Detect if it's a URL format (file:...) or a plain path
      if (value.startsWith('file:')) {
        // e.g. file:/absolute/path/to/db.sqlite -> file:{{USERDATA}}/db.sqlite
        processed.push(`# Original: ${key}=${value}`);
        processed.push(`${key}=file:{{USERDATA}}/${matchedDb}`);
        dbManifestEntries.push({ envVar: key, filename: matchedDb, format: 'url' });
      } else {
        // Plain path: /absolute/path/to/db.sqlite -> {{USERDATA}}/db.sqlite
        processed.push(`# Original: ${key}=${value}`);
        processed.push(`${key}={{USERDATA}}/${matchedDb}`);
        dbManifestEntries.push({ envVar: key, filename: matchedDb, format: 'path' });
      }
      continue;
    }

    // Check for other absolute paths that might need rewriting
    if (path.isAbsolute(value) && fs.existsSync(value)) {
      warn(`${key} references an absolute path that won't work in the packaged app: ${value}`);
    }

    processed.push(line);
  }

  return processed.join('\n');
}

const dbFilenames = dbFiles.map((f) => path.basename(f));

// Process .env, .env.local, .env.production in priority order
// We merge them, with later files taking precedence
const envFiles = [envPath, envProductionPath, envLocalPath];
const mergedEnv: Record<string, string> = {};

for (const ef of envFiles) {
  if (!fs.existsSync(ef)) continue;
  const lines = fs.readFileSync(ef, 'utf-8').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    mergedEnv[trimmed.slice(0, eqIdx).trim()] = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, '');
  }
}

// Write processed .env to app-resources
const processedLines: string[] = [
  '# Generated by next-electron create-package',
  '# DB paths use {{USERDATA}} placeholder — replaced at runtime by Electron',
  '',
];

for (const [key, value] of Object.entries(mergedEnv)) {
  const matchedDb = dbFilenames.find((fn) => value.includes(fn));
  if (matchedDb) {
    processedLines.push(`# Original: ${key}=${value}`);
    if (value.startsWith('file:')) {
      processedLines.push(`${key}=file:{{USERDATA}}/${matchedDb}`);
      if (!dbManifestEntries.find((e) => e.envVar === key)) {
        dbManifestEntries.push({ envVar: key, filename: matchedDb, format: 'url' });
      }
    } else {
      processedLines.push(`${key}={{USERDATA}}/${matchedDb}`);
      if (!dbManifestEntries.find((e) => e.envVar === key)) {
        dbManifestEntries.push({ envVar: key, filename: matchedDb, format: 'path' });
      }
    }
  } else {
    processedLines.push(`${key}=${value}`);
  }
}

fs.writeFileSync(path.join(appResourcesDir, '.env'), processedLines.join('\n') + '\n');
ok('.env written');

// ─── Step 9: Write db-manifest.json ──────────────────────────────────────────

const manifest = {
  databases: dbManifestEntries,
  envOverrides: envOtherOverrides,
};
fs.writeFileSync(
  path.join(appResourcesDir, 'db-manifest.json'),
  JSON.stringify(manifest, null, 2)
);
ok('db-manifest.json written');

// ─── Step 10: Rebuild native modules for Electron ────────────────────────────

log('Rebuilding native modules for Electron…');

// Check if any native modules exist in the standalone node_modules
const standaloneNativeModules = findNativeModules(path.join(appResourcesDir, 'node_modules'));

function findNativeModules(nmDir: string): string[] {
  const found: string[] = [];
  if (!fs.existsSync(nmDir)) return found;
  for (const entry of fs.readdirSync(nmDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const pkgDir = path.join(nmDir, entry.name);
    // Check for .node files (native addons)
    const hasNativeAddon = findFiles(pkgDir, /\.node$/).length > 0;
    if (hasNativeAddon) {
      found.push(entry.name);
    }
    // Also check scoped packages (@scope/package)
    if (entry.name.startsWith('@')) {
      for (const sub of fs.readdirSync(pkgDir, { withFileTypes: true })) {
        if (!sub.isDirectory()) continue;
        const subPkgDir = path.join(pkgDir, sub.name);
        if (findFiles(subPkgDir, /\.node$/).length > 0) {
          found.push(`${entry.name}/${sub.name}`);
        }
      }
    }
  }
  return found;
}

if (standaloneNativeModules.length === 0) {
  warn('No native modules found in standalone output — skipping rebuild.');
} else {
  ok(`Found native modules: ${standaloneNativeModules.join(', ')}`);

  // Get Electron version
  const electronPkgPath = path.join(rootDir, 'node_modules', 'electron', 'package.json');
  if (!fs.existsSync(electronPkgPath)) {
    fail('electron package not found in node_modules. Run npm install in the next-electron directory first.');
  }
  const electronVersion: string = JSON.parse(fs.readFileSync(electronPkgPath, 'utf-8')).version;
  ok(`Electron version: ${electronVersion}`);

  const rebuildBin = path.join(rootDir, 'node_modules', '.bin', 'electron-rebuild');
  const rebuildCmd = `"${rebuildBin}" --version ${electronVersion} --module-dir "${appResourcesDir}" --force`;

  console.log(`  $ ${rebuildCmd}`);
  const result = spawnSync(rebuildCmd, {
    shell: true,
    cwd: rootDir,
    stdio: 'inherit',
  });

  if (result.status !== 0) {
    warn('electron-rebuild exited with errors. Native modules may not work correctly.');
  } else {
    ok('Native modules rebuilt for Electron');
  }
}

// ─── Step 11: Run electron-builder ───────────────────────────────────────────

if (!skipElectron) {
  log('Running electron-builder…');

  // First compile Electron TypeScript
  run('npm run build:electron', rootDir, 'TypeScript compile');

  let builderCmd = 'npx electron-builder';
  if (targetFlag === 'linux') builderCmd += ' --linux';
  else if (targetFlag === 'mac') builderCmd += ' --mac';
  else if (targetFlag === 'win') builderCmd += ' --win';
  // 'all' or no flag = build all targets (may require platform-specific tooling)

  run(builderCmd, rootDir, 'electron-builder');
  ok(`Distributables written to: ${path.join(rootDir, 'dist')}`);
} else {
  warn('Skipping electron-builder (--skip-electron)');
  log('app-resources/next-app is ready. Run `npm run package` to build binaries.');
}

// ─── Done ─────────────────────────────────────────────────────────────────────

console.log('\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
console.log('  next-electron packaging complete!');
if (!skipElectron) {
  console.log(`  Output: ${path.join(rootDir, 'dist')}`);
}
console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');
