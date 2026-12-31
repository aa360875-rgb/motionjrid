import { request } from './transport.ts';

export async function api<T = any>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const r = await request(method, path, body);
  if (!r.ok) throw new Error(r.data.error ?? 'صار خطأ. جرّب مرة ثانية.');
  return r.data;
}
export const PLATFORM: Record<string, string> = { instagram: 'Instagram', threads: 'Threads', tiktok: 'TikTok', x: 'X', pinterest: 'Pinterest', youtube: 'YouTube Shorts' };
export const DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
export const when = (iso: string) => new Intl.DateTimeFormat('ar-IQ-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Baghdad' }).format(new Date(iso));
export const dayOf = (iso: string) => new Intl.DateTimeFormat('ar-IQ-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Baghdad' }).format(new Date(iso));
