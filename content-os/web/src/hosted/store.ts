import type { Database } from './sqlite.ts';

/**
 * Keeps the whole database file in the page's own cloud store. Each save writes new parts first and then moves
 * one small pointer, so a save that breaks halfway leaves the last good copy in place.
 */
type Copy = { key: string; parts: number; at: string };
type Head = Copy & { older: Copy[] };
const HEAD = 'content-os/head', PARTS = 'content-os/files/parts', PART = 200_000, KEEP = 5;

const pipe = async (bytes: Uint8Array, through: CompressionStream | DecompressionStream) =>
  new Uint8Array(await new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(through as any)).arrayBuffer());
const toText = (b: Uint8Array) => { let s = ''; for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode(...b.subarray(i, i + 32768)); return btoa(s); };
const toBytes = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export class Store {
  #cloud: any; #db: Database; #prepare: () => void; #changed: () => void;
  #head?: Head; #saved?: Uint8Array; #mark = 0; #mine = new Set<string>(); #queue: Promise<unknown> = Promise.resolve();
  constructor(cloud: any, db: Database, prepare: () => void, changed: () => void) { this.#cloud = cloud; this.#db = db; this.#prepare = prepare; this.#changed = changed; }

  /** Resolves once the store has truly answered; an unanswered store is never taken for an empty one. */
  open(): Promise<void> {
    return new Promise((resolve, reject) => {
      let opened = false;
      this.#cloud.doc(HEAD).onSnapshot((snap: any) => {
        if (snap.metadata.fromCache) return;
        const head = snap.exists ? snap.data() as Head : undefined;
        this.#turn(async () => {
          if (!opened) { await this.#load(head); opened = true; resolve(); }
          else if (head?.key && head.key !== this.#head?.key && !this.#mine.has(head.key) && this.#db.changes() === this.#mark) { await this.#load(head); this.#changed(); }
        }).catch((e) => { if (!opened) reject(e); });
      }, () => { const e = new Error('انقطع الاتصال بمكان الحفظ. حدّث الصفحة.'); if (opened) { this.#queue = Promise.reject(e); this.#queue.catch(() => {}); } reject(e); });
    });
  }

  #turn<T>(work: () => Promise<T>): Promise<T> { const next = this.#queue.then(work); this.#queue = next.catch(() => {}); return next; }

  async #load(head?: Head) {
    let bytes: Uint8Array | undefined;
    if (head?.key) {
      const parts = await Promise.all(Array.from({ length: head.parts }, (_, i) => this.#cloud.doc(`${PARTS}/${head.key}-${i}`).get()));
      if (parts.some((p) => !p.exists)) throw new Error('بيانات محفوظة ما انقرأت كاملة. حدّث الصفحة، وما انمسح منها شي.');
      bytes = await pipe(toBytes(parts.map((p) => p.data().text).join('')), new DecompressionStream('gzip'));
    }
    this.#db.load(bytes); this.#prepare();
    this.#head = head; this.#saved = this.#db.bytes(); this.#mark = this.#db.changes();
  }

  /** Saves if anything changed. On failure the memory goes back to the last saved state, so trying again is safe. */
  save(): Promise<void> {
    return this.#turn(async () => {
      if (this.#db.changes() === this.#mark) return;
      const bytes = this.#db.bytes(); this.#mark = this.#db.changes();
      const key = crypto.randomUUID(); this.#mine.add(key);
      let outside: Head | undefined;
      try {
        const text = toText(await pipe(bytes, new CompressionStream('gzip')));
        const parts = Math.ceil(text.length / PART);
        const [now] = await Promise.all([this.#cloud.doc(HEAD).get(),
          ...Array.from({ length: parts }, (_, i) => this.#cloud.doc(`${PARTS}/${key}-${i}`).set({ text: text.slice(i * PART, (i + 1) * PART) }))]);
        const live = now.exists ? now.data() as Head : undefined;
        if (live?.key !== this.#head?.key) { outside = live; throw new Error('conflict'); }
        const all: Copy[] = this.#head ? [{ key: this.#head.key, parts: this.#head.parts, at: this.#head.at }, ...this.#head.older] : [];
        const head: Head = { key, parts, at: new Date().toISOString(), older: all.slice(0, KEEP) };
        await this.#cloud.doc(HEAD).set(head);
        this.#head = head; this.#saved = bytes;
        for (const old of all.slice(KEEP)) for (let i = 0; i < old.parts; i++) this.#cloud.doc(`${PARTS}/${old.key}-${i}`).delete().catch(() => {});
      } catch (e) {
        if (outside) { await this.#load(outside); this.#changed(); throw new Error('جهاز ثاني غيّر البيانات قبلك. حدّثتها هسه، عيد آخر خطوة.'); }
        this.#db.load(this.#saved); this.#mark = this.#db.changes();
        throw new Error((e as any)?.code === 'quota_exceeded' ? 'مساحة الحفظ امتلت. ما انحفظت آخر خطوة.' : (e as any)?.code === 'invalid_argument' ? 'هاي الصفحة للعرض فقط بهذا الحساب، ما ينحفظ التغيير.' : 'ما انحفظت آخر خطوة. تأكد من الإنترنت وجرّب مرة ثانية.');
      }
    });
  }
}
