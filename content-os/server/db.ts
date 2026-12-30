import Database from 'better-sqlite3';
import * as sqliteVec from 'sqlite-vec';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { PROMPTS } from './prompts.ts';

export type DB = Database.Database;
export const now = () => new Date().toISOString();

export function openDb(path: string): DB {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma('foreign_keys = ON');
  db.pragma('journal_mode = WAL');
  sqliteVec.load(db);
  if (db.pragma('user_version', { simple: true }) === 0) {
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
      db.pragma('user_version = 1');
    })();
  }
  return db;
}
