# next-electron

Package **any** Next.js 15 app (with SQLite / better-sqlite3) into a distributable Electron desktop application for **macOS (Apple Silicon)**, **Linux (x64 / ARM64)** and **Windows (x64)**.

---

## Prerequisites

- Node.js 18+ (via nvm, volta, or system install)
- npm 9+
- The Next.js project you want to package must already exist

---

## Setup

```bash
cd next-electron
npm install
```

---

## Customise before first build

Edit two things in this repo:

**1. `electron-builder.yml`** — change `productName` to your app name:
```yaml
productName: My App   # becomes the window title, file names, and menu bar name
```

**2. `package.json`** — change `homepage` and `author`:
```json
"homepage": "https://yoursite.com",
"author": { "name": "Your Name", "email": "you@example.com" }
```

**3. `build/icon.png`** (optional) — replace with a 512×512 PNG for your app icon. A placeholder is already there.

---

## Usage

```bash
npm run create-package -- /path/to/your/nextjs-project
```

> **Note the `--`** — this is required by npm to pass arguments to the script.

### Options

```bash
npm run create-package -- /path/to/app [options]

  --skip-build       Skip `npm run build` (reuse existing .next/ output)
  --skip-electron    Prepare app-resources only — don't run electron-builder
  --target=linux     Build only for linux (linux | mac | win)
```

### Examples

```bash
# Full build for all platforms (requires appropriate tooling per platform)
npm run create-package -- /home/alice/my-nextjs-app

# Linux only (fastest, works natively on Linux)
npm run create-package -- /home/alice/my-nextjs-app --target=linux

# Already built? Skip the Next.js build step
npm run create-package -- /home/alice/my-nextjs-app --target=linux --skip-build

# Just prepare the resources, build binaries later
npm run create-package -- /home/alice/my-nextjs-app --skip-electron
npm run package:linux   # then build whenever ready
```

### What the command does

| Step | Action |
|------|--------|
| 1 | Validates the project has `next` in `package.json` |
| 2 | Temporarily adds `output: 'standalone'` to `next.config` if missing, restores it after build |
| 3 | Runs `npm run build` inside your project |
| 4 | Detects where `server.js` landed in the standalone output |
| 5 | Copies `.next/standalone`, `.next/static` and `public/` to `app-resources/next-app/` |
| 6 | **Backs up all `.db`/`.sqlite` files** using SQLite's `VACUUM INTO` (atomic, consistent) |
| 7 | Copies `.env`, rewriting DB paths to `{{USERDATA}}/filename.db` (filled in at runtime) |
| 8 | Writes `db-manifest.json` so Electron knows which env vars to override with real paths |
| 9 | Rebuilds native modules (e.g. `better-sqlite3`) for Electron's Node.js version |
| 10 | Runs `electron-builder` to produce binaries in `dist/` |

---

## Output

```
dist/
  Next.js App-1.0.0.AppImage          # Linux x64
  Next.js App-1.0.0-arm64.AppImage    # Linux ARM64
  next-electron_1.0.0_amd64.deb       # Linux x64 .deb
  next-electron_1.0.0_arm64.deb       # Linux ARM64 .deb
  Next.js App-1.0.0.dmg               # macOS ARM64 (built on macOS)
  Next.js App Setup 1.0.0.exe         # Windows x64 (built on Windows/Linux+Wine)
```

---

## Requirements for your Next.js project

### 1. `output: 'standalone'` in next.config

`create-package` will add this automatically if it's missing, but setting it yourself is cleaner and avoids any config-patching edge cases:

```ts
// next.config.ts
import type { NextConfig } from 'next';
const config: NextConfig = { output: 'standalone' };
export default config;
```

### 2. Read the DB path from `process.env`

At runtime, Electron sets `DATABASE_PATH` (or the env var you use in `.env`) to the writable per-user data directory. Your database code must read from the env var rather than a hardcoded path:

```ts
// lib/db.ts — works in both Next.js dev and Electron production
const dbPath =
  process.env.DATABASE_PATH ||          // set by Electron at runtime
  process.env.DATABASE_URL?.replace(/^file:/, '') ||  // Prisma-style
  './data/app.db';                      // local dev fallback
```

See `sample-app/lib/db.ts` for the full pattern with `better-sqlite3`.

**Where does the DB live at runtime?**

| OS | Path |
|----|------|
| Linux | `~/.config/<AppName>/data/<dbfile>` |
| macOS | `~/Library/Application Support/<AppName>/data/<dbfile>` |
| Windows | `%APPDATA%\<AppName>\data\<dbfile>` |

The bundled DB is copied there on first launch. Subsequent launches use the live copy (so user data persists across updates).

---

## Testing with the sample app

The included `sample-app/` is a minimal Next.js 15 notes app with SQLite and `better-sqlite3`.

```bash
# Install sample-app deps and run in Next.js dev mode
npm run sample-app:install
npm run sample-app:dev
# → http://localhost:3000

# Package it into Electron (Linux example)
npm run create-package -- sample-app --target=linux

# Or use the path form if you're in a different directory
npm run create-package -- ./sample-app --target=linux
```

---

## How the runtime works

```
Electron main process
  ├── reads next-electron.json → locates server.js
  ├── finds a free TCP port
  ├── reads db-manifest.json → resolves DB env vars to userData paths
  ├── copies bundled DBs to userData/data/ (first run only)
  ├── spawns Next.js standalone server.js as a child process
  ├── waits for the TCP port to accept connections (30s timeout)
  └── opens BrowserWindow → http://127.0.0.1:<port>
```

The Next.js app runs identically to how it runs in a hosted production environment — only the delivery mechanism changes.

---

## Available scripts

| Script | What it does |
|--------|-------------|
| `npm run create-package -- <path>` | Full pipeline: build → copy → package |
| `npm run package:linux` | Run electron-builder for Linux only |
| `npm run package:mac` | Run electron-builder for macOS only |
| `npm run package:win` | Run electron-builder for Windows only |
| `npm run package` | All platforms at once |
| `npm run dev` | Launch Electron in dev mode (requires `app-resources/next-app/` to exist — run `create-package -- <path> --skip-electron` first) |
| `npm run build:electron` | Compile Electron TypeScript only |
| `npm run sample-app:install` | Install sample-app npm dependencies |
| `npm run sample-app:dev` | Run sample-app in Next.js dev mode |

---

## Platform / cross-compilation notes

- **Linux AppImage / .deb** — build natively on Linux. Also buildable from macOS/Windows via Docker (electron-builder detects this automatically).
- **macOS DMG** — must be built on macOS. Code-signing requires an Apple Developer certificate; unsigned builds work for private distribution.
- **Windows NSIS installer** — can be cross-compiled from Linux using Wine (installed automatically by electron-builder if needed). For production, building on Windows avoids Wine quirks.

---

## Targets configured in `electron-builder.yml`

| Platform | Format | Arch |
|----------|--------|------|
| Linux | AppImage, .deb | x64, arm64 |
| macOS | .dmg, .zip | arm64 (M1/M2/M3) |
| Windows | NSIS installer, portable | x64 |

To add macOS Intel (x64) or Windows ARM64, add the arch to the relevant section in `electron-builder.yml`.
