import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

/** Thin layer over the SQLite built into Node, so nothing has to be compiled on the creator's computer. */
export class Database {
  #db: DatabaseSync; #depth = 0;
  constructor(path: string, options: { readOnly?: boolean; allowExtension?: boolean } = {}) { this.#db = new DatabaseSync(path, options); }
  get raw() { return this.#db; }
  exec(sql: string) { this.#db.exec(sql); }
  close() { this.#db.close(); }
  prepare(sql: string) {
    const s = this.#db.prepare(sql);
    const args = (a: unknown[]) => a as SQLInputValue[];
    const first = (row: object | undefined) => row && Object.values(row)[0];
    return {
      run: (...a: unknown[]) => s.run(...args(a)),
      get: (...a: unknown[]): unknown => { const r = s.get(...args(a)); return r && { ...r }; },
      all: (...a: unknown[]): unknown[] => s.all(...args(a)).map((r) => ({ ...r })),
      value: (...a: unknown[]): unknown => first(s.get(...args(a))),
      values: (...a: unknown[]): unknown[] => s.all(...args(a)).map(first),
    };
  }
  /** Inner calls join as savepoints, so a failure inside still undoes only its own work. */
  transaction<T>(work: () => T): () => T {
    return () => {
      const name = `t${this.#depth}`;
      this.#db.exec(this.#depth ? `SAVEPOINT ${name}` : 'BEGIN IMMEDIATE');
      const nested = this.#depth++ > 0;
      try {
        const result = work();
        this.#db.exec(nested ? `RELEASE ${name}` : 'COMMIT');
        return result;
      } catch (e) {
        if (this.#db.isTransaction) this.#db.exec(nested ? `ROLLBACK TO ${name}; RELEASE ${name}` : 'ROLLBACK');
        throw e;
      } finally { this.#depth--; }
    };
  }
}
export const isConstraint = (e: any) => e?.code === 'ERR_SQLITE_ERROR' && (e.errcode & 0xff) === 19;
