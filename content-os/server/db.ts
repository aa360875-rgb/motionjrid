import { Database } from './sqlite.ts';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { PROMPTS } from './prompts.ts';

export type DB = Database;
export const now = () => new Date().toISOString();

export function openDb(path: string): DB {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA journal_mode = WAL');
  if (db.prepare('PRAGMA user_version').value() === 0) {
    db.transaction(() => {
      db.exec(readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8'));
      for (const platform of ['instagram', 'tiktok'])
        db.prepare(`INSERT INTO channels(platform,handle,provider) VALUES (?,'a1i.tech','manual')`).run(platform);
      for (const [key, body] of Object.entries(PROMPTS)) {
        const id = db.prepare('INSERT INTO prompts(key) VALUES (?)').run(key).lastInsertRowid;
        const v = db.prepare(`INSERT INTO prompt_versions(prompt_id,version,body,model,params,note,created_at)
          VALUES (?,1,?,'claude-opus-5-6','{"effort":"medium"}','النسخة الأولى',?)`).run(id, body, now()).lastInsertRowid;
        db.prepare('UPDATE prompts SET active_version_id=? WHERE id=?').run(v, id);
      }
      db.exec('PRAGMA user_version = 1');
    })();
  }
  // Later schema changes, applied in order to databases that already hold work.
  const migrations = ['ALTER TABLE topics ADD COLUMN cover TEXT CHECK (cover IS NULL OR json_valid(cover))'];
  for (let v = db.prepare('PRAGMA user_version').value() as number; v <= migrations.length; v++)
    db.transaction(() => { db.exec(migrations[v - 1]!); db.exec(`PRAGMA user_version = ${v + 1}`); })();
  return db;
}
