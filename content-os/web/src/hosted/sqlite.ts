/** The same small interface as server/sqlite.ts, over SQLite compiled to JavaScript and held in memory. */
declare const initSqlJs: () => Promise<{ Database: new (bytes?: Uint8Array) => any }>;
class SqlError extends Error {}
export const isConstraint = (e: unknown) => e instanceof SqlError;
const guard = <T>(work: () => T): T => { try { return work(); } catch (e) { throw new SqlError(e instanceof Error ? e.message : String(e)); } };

export class Database {
  #db: any; #engine: Awaited<ReturnType<typeof initSqlJs>>; #depth = 0;
  private constructor(engine: Awaited<ReturnType<typeof initSqlJs>>) { this.#engine = engine; this.#db = new engine.Database(); }
  static async create() { return new Database(await initSqlJs()); }
  /** Replaces the contents in place, so everything already holding this object sees the new data. */
  load(bytes?: Uint8Array) { this.#db.close(); this.#db = new this.#engine.Database(bytes); this.exec('PRAGMA foreign_keys = ON'); }
  /** Exporting reopens the database, which resets its settings and its change counter. */
  bytes(): Uint8Array { const b = this.#db.export(); this.exec('PRAGMA foreign_keys = ON'); return b; }
  changes(): number { return this.prepare('SELECT total_changes()').value() as number; }
  exec(sql: string) { guard(() => this.#db.exec(sql)); }
  prepare(sql: string) {
    const rows = (a: unknown[], limit = Infinity): Record<string, unknown>[] => guard(() => {
      const s = this.#db.prepare(sql);
      try { s.bind(a); const out = []; while (out.length < limit && s.step()) out.push(s.getAsObject()); return out; } finally { s.free(); }
    });
    const first = (row?: object) => row && Object.values(row)[0];
    return {
      run: (...a: unknown[]) => { rows(a); return { changes: this.#db.getRowsModified() as number, lastInsertRowid: this.#db.exec('SELECT last_insert_rowid()')[0].values[0][0] as number }; },
      get: (...a: unknown[]): unknown => rows(a, 1)[0],
      all: (...a: unknown[]): unknown[] => rows(a),
      value: (...a: unknown[]): unknown => first(rows(a, 1)[0]),
      values: (...a: unknown[]): unknown[] => rows(a).map(first),
    };
  }
  transaction<T>(work: () => T): () => T {
    return () => {
      const name = `t${this.#depth}`, nested = this.#depth > 0;
      this.exec(nested ? `SAVEPOINT ${name}` : 'BEGIN');
      this.#depth++;
      try {
        const result = work();
        this.exec(nested ? `RELEASE ${name}` : 'COMMIT');
        return result;
      } catch (e) {
        try { this.exec(nested ? `ROLLBACK TO ${name}; RELEASE ${name}` : 'ROLLBACK'); } catch { /* SQLite already rolled back */ }
        throw e;
      } finally { this.#depth--; }
    };
  }
}
