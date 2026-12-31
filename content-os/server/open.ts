import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { prepareDb, type DB } from './db.ts';
import { Database } from './sqlite.ts';

export function openDb(path: string): DB {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.exec('PRAGMA journal_mode = WAL');
  return prepareDb(db, readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8'));
}
