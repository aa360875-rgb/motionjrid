import { now, type DB } from './db.ts';

export type CardInput = { spoken: string; on_screen?: string | null; visuals?: unknown[] };
export type Card = {
  id: number; script_id: number; kind: 'hook' | 'section' | 'cta'; position: number; selected: number; locked: number;
  current_revision_id: number; spoken: string; on_screen: string | null; visuals: { type: string; cue: string }[]; linked: boolean; stale_because: number | null;
};

export const getCard = (db: DB, id: number) => {
  const c = db.prepare(`SELECT c.*, r.spoken, r.on_screen, r.visuals FROM cards c JOIN card_revisions r ON r.id = c.current_revision_id WHERE c.id = ?`).get(id) as any;
  return c && ({ ...c, visuals: JSON.parse(c.visuals) } as Card);
};

export function cards(db: DB, scriptId: number): Card[] {
  const stale = new Map((db.prepare('SELECT card_id, source_card_id FROM stale_cards').all() as any[]).map((s) => [s.card_id, s.source_card_id]));
  const linked = new Set(db.prepare('SELECT dependent_card_id FROM card_dependencies').pluck().all());
  return (db.prepare('SELECT id FROM cards WHERE script_id = ? ORDER BY position, id').pluck().all(scriptId) as number[])
    .map((id) => ({ ...getCard(db, id), linked: linked.has(id), stale_because: stale.get(id) ?? null }));
}

export function scriptFor(db: DB, topicId: number): number {
  const found = db.prepare('SELECT id FROM scripts WHERE topic_id = ? ORDER BY id DESC LIMIT 1').pluck().get(topicId) as number | undefined;
  return found ?? Number(db.prepare('INSERT INTO scripts(topic_id,title,created_at) SELECT id,title,? FROM topics WHERE id=?').run(now(), topicId).lastInsertRowid);
}

export function revise(db: DB, cardId: number, c: CardInput, author: 'human' | 'ai', run: number | null = null): number {
  const r = Number(db.prepare(`INSERT INTO card_revisions(card_id,spoken,on_screen,visuals,author,run_id,created_at) VALUES (?,?,?,?,?,?,?)`)
    .run(cardId, c.spoken, c.on_screen || null, JSON.stringify(c.visuals ?? []), author, run, now()).lastInsertRowid);
  db.prepare('UPDATE cards SET current_revision_id=? WHERE id=?').run(r, cardId);
  return r;
}

export function addCard(db: DB, scriptId: number, kind: Card['kind'], c: CardInput, author: 'human' | 'ai', opts: { run?: number; link?: boolean } = {}): number {
  const hook = db.prepare(`SELECT id FROM cards WHERE script_id=? AND kind='hook' AND selected=1`).pluck().get(scriptId) as number | undefined;
  const order = { hook: 0, section: 1000, cta: 9000 }[kind];
  const last = db.prepare('SELECT max(position) FROM cards WHERE script_id=? AND kind=?').pluck().get(scriptId, kind) as number | null;
  const id = Number(db.prepare('INSERT INTO cards(script_id,kind,position,selected) VALUES (?,?,?,?)')
    .run(scriptId, kind, (last ?? order) + 1, kind === 'hook' && hook ? 0 : 1).lastInsertRowid);
  revise(db, id, c, author, opts.run ?? null);
  if (opts.link && hook) link(db, id, hook);
  return id;
}

const depend = (db: DB, dependent: number, source: number) =>
  db.prepare(`INSERT OR REPLACE INTO card_dependencies SELECT ?, id, current_revision_id FROM cards WHERE id=?`).run(dependent, source);
export const link = (db: DB, a: number, b: number) => { depend(db, a, b); depend(db, b, a); };
export const unlink = (db: DB, a: number, b: number) =>
  db.prepare('DELETE FROM card_dependencies WHERE (dependent_card_id=? AND source_card_id=?) OR (dependent_card_id=? AND source_card_id=?)').run(a, b, b, a);

/** Marks a card as agreeing with whatever changed, in both directions, so the pair does not flag each other forever. */
export function settle(db: DB, cardId: number): void {
  const sources = db.prepare('SELECT source_card_id FROM stale_cards WHERE card_id=?').pluck().all(cardId) as number[];
  for (const s of sources) link(db, cardId, s);
}

/** Linked sections follow the newly chosen hook and become stale, because they were written for the previous one. */
export function selectHook(db: DB, cardId: number): void {
  const card = getCard(db, cardId);
  const old = db.prepare(`SELECT id FROM cards WHERE script_id=? AND kind='hook' AND selected=1`).pluck().get(card.script_id) as number | undefined;
  if (old === cardId) return;
  if (old) db.prepare('UPDATE cards SET selected=0 WHERE id=?').run(old);
  db.prepare('UPDATE cards SET selected=1 WHERE id=?').run(cardId);
  if (!old) return;
  db.prepare('UPDATE card_dependencies SET source_card_id=? WHERE source_card_id=?').run(cardId, old);
  db.prepare('UPDATE card_dependencies SET dependent_card_id=? WHERE dependent_card_id=?').run(cardId, old);
}
