import type { Database } from './sqlite.ts';
import { PROMPTS } from './prompts.ts';

export type DB = Database;
export const now = () => new Date().toISOString();

/** Creates the tables in an empty database, or brings an older one up to date. */
export function prepareDb(db: DB, schema: string): DB {
  db.exec('PRAGMA foreign_keys = ON');
  if (db.prepare('PRAGMA user_version').value() === 0) {
    db.transaction(() => {
      db.exec(schema);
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
  const migrations = ['ALTER TABLE topics ADD COLUMN cover TEXT CHECK (cover IS NULL OR json_valid(cover))',
    'ALTER TABLE topics ADD COLUMN plan TEXT CHECK (plan IS NULL OR json_valid(plan))'];
  for (let v = db.prepare('PRAGMA user_version').value() as number; v <= migrations.length; v++)
    db.transaction(() => { db.exec(migrations[v - 1]!); db.exec(`PRAGMA user_version = ${v + 1}`); })();
  return db;
}
