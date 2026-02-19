/**
 * SQLite database module using better-sqlite3.
 *
 * The database file path is resolved from:
 *   1. DATABASE_PATH env var (set by Electron at runtime to userData location)
 *   2. DATABASE_URL env var (file: prefix stripped)
 *   3. Default: ./data/sample.db relative to process.cwd()
 *
 * This way the same code works in both Next.js dev mode and Electron production.
 */

import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';

function resolveDbPath(): string {
  if (process.env.DATABASE_PATH) {
    return process.env.DATABASE_PATH;
  }
  if (process.env.DATABASE_URL) {
    // Strip file: prefix used by Prisma-style connection strings
    return process.env.DATABASE_URL.replace(/^file:/, '');
  }
  // Development default
  const devPath = path.join(process.cwd(), 'data', 'sample.db');
  return devPath;
}

let _db: Database.Database | null = null;

export function getDb(): Database.Database {
  if (_db) return _db;

  const dbPath = resolveDbPath();

  // Ensure the directory exists
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  _db = new Database(dbPath);
  _db.pragma('journal_mode = WAL');
  _db.pragma('foreign_keys = ON');

  initSchema(_db);
  return _db;
}

function initSchema(db: Database.Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS notes (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      title     TEXT NOT NULL,
      content   TEXT NOT NULL DEFAULT '',
      created_at DATETIME NOT NULL DEFAULT (datetime('now')),
      updated_at DATETIME NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TRIGGER IF NOT EXISTS notes_updated_at
    AFTER UPDATE ON notes
    BEGIN
      UPDATE notes SET updated_at = datetime('now') WHERE id = NEW.id;
    END;
  `);

  // Seed data for demo
  const count = (db.prepare('SELECT COUNT(*) as c FROM notes').get() as { c: number }).c;
  if (count === 0) {
    db.prepare("INSERT INTO notes (title, content) VALUES (?, ?)").run(
      'Welcome to Next Electron!',
      'This note is stored in a SQLite database and packaged with your Electron app.'
    );
    db.prepare("INSERT INTO notes (title, content) VALUES (?, ?)").run(
      'How it works',
      'Run `npm run create-package /path/to/this/app` from the next-electron directory to package this into a desktop app.'
    );
  }
}

export interface Note {
  id: number;
  title: string;
  content: string;
  created_at: string;
  updated_at: string;
}
