import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';

mkdirSync('data/backups', { recursive: true });
const file = `data/backups/content-os-${new Date().toISOString().replace(/[:.]/g, '-')}.db`;
const db = new Database('data/content-os.db', { fileMustExist: true });
await db.backup(file);
const copy = new Database(file, { readonly: true });
const ok = copy.pragma('integrity_check', { simple: true });
copy.close(); db.close();
if (ok !== 'ok') throw new Error(`backup is damaged: ${ok}`);
console.log(`Backup checked and saved: ${file}`);
