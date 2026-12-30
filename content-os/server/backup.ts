import { backup } from 'node:sqlite';
import { existsSync, mkdirSync } from 'node:fs';
import { Database } from './sqlite.ts';

if (!existsSync('data/content-os.db')) throw new Error('data/content-os.db was not found');
mkdirSync('data/backups', { recursive: true });
const file = `data/backups/content-os-${new Date().toISOString().replace(/[:.]/g, '-')}.db`;
const db = new Database('data/content-os.db');
await backup(db.raw, file);
db.close();
const copy = new Database(file, { readOnly: true });
const ok = copy.prepare('PRAGMA integrity_check').value();
copy.close();
if (ok !== 'ok') throw new Error(`backup is damaged: ${ok}`);
console.log(`Backup checked and saved: ${file}`);
