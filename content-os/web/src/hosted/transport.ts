import schema from '../../../db/schema.sql?raw';
import { prepareDb, type DB } from '../../../server/db.ts';
import type { Model } from '../../../server/model.ts';
import { failure, routes, type Api } from '../../../server/routes.ts';
import { viewerModel, viewerSearch } from './claude.ts';
import { Database } from './sqlite.ts';
import { Store } from './store.ts';

/** The hosted version: the same routes as the server, run inside the page, with the page's cloud store behind them. */
export const HOSTED = true;
const use = async (name: string): Promise<any> => (window as any).claude?.use(name) ?? null;

const listeners = new Set<() => void>();
export const onOutsideChange = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
const announce = () => listeners.forEach((f) => f());

type Handler = Parameters<Api['get']>[1];
const table: { method: string; pattern: RegExp; names: string[]; handler: Handler }[] = [];
const on = (method: string) => (path: string, handler: Handler) => {
  const names = [...path.matchAll(/:(\w+)/g)].map((m) => m[1]!);
  table.push({ method, names, handler, pattern: new RegExp(`^${path.replace(/:\w+/g, '([^/]+)')}$`) });
};

let model: Model | null = null, search: ReturnType<typeof viewerSearch> | null = null;
/** Someone the page was shared with reads it. Only its owner writes; the cloud store enforces the same rule. */
let view = false;
const boot = (async () => {
  const [cloud, user] = await Promise.all([use('db'), use('user')]);
  if (user) view = !(await user.isOwner());
  if (!cloud) throw new Error('ما گدرت أوصل لبياناتك. افتح الرابط وأنت مسجّل دخول بحسابك على claude.ai.');
  const db = await Database.create();
  const store = new Store(cloud, db, () => { prepareDb(db as unknown as DB, schema); }, announce);
  await store.open();
  routes({ get: on('GET'), post: on('POST'), patch: on('PATCH'), delete: on('DELETE') }, db as unknown as DB, { model: () => model, search: () => search });
  return store;
})();
boot.catch(() => {});
// Claude may answer late or not at all; the app works without it and shows the buttons when it arrives.
use('sample').then(async (sample) => {
  if (!sample) return;
  model = viewerModel(sample);
  if ((await sample.limits().catch(() => null))?.webSearch) search = viewerSearch(sample);
  await boot; announce();
}).catch(() => {});

export async function request(method: string, path: string, body?: unknown): Promise<{ ok: boolean; data: any }> {
  const store = await boot;
  if (view && method !== 'GET') return { ok: false, data: { error: 'هاي الصفحة للعرض فقط، ما ينحفظ بيها تغيير.' } };
  const url = new URL(path, 'https://app.invalid');
  // Fixed paths win over patterns, as they do in Fastify.
  const hit = table.filter((r) => r.method === method && r.pattern.test(url.pathname)).sort((a, b) => a.names.length - b.names.length)[0];
  if (!hit) return { ok: false, data: { error: 'هذا الطلب ما موجود.' } };
  const values = hit.pattern.exec(url.pathname)!.slice(1);
  try {
    const data = await hit.handler({ params: Object.fromEntries(hit.names.map((n, i) => [n, values[i]])), query: Object.fromEntries(url.searchParams), body: body === undefined ? undefined : structuredClone(body) }, { header: () => {} });
    if (method !== 'GET') await store.save();
    return { ok: true, data: path === '/status' ? { ...data as object, view } : data };
  } catch (e) {
    const known = failure(e);
    if (!known) console.error(method, path, e);
    return { ok: false, data: { error: known?.error ?? ((e as Error).message || 'صار خطأ. جرّب مرة ثانية.') } };
  }
}

export async function saveFile(filename: string, blob: Blob): Promise<void> {
  const downloads = await use('downloads');
  if (!downloads) throw new Error('التنزيل مو متوفر هنا. افتح الصفحة بالمتصفح.');
  try { await downloads.save({ filename, data: blob }); } catch (e: any) {
    if (e?.code === 'declined') return;
    throw new Error(e?.code === 'host_unavailable' ? 'تطبيق الموبايل ما يگدر ينزّل الملف. افتح الرابط بالمتصفح.' : 'ما گدرت أنزّل الملف. جرّب مرة ثانية.');
  }
}
