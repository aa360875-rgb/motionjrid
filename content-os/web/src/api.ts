export async function api<T = any>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`/api/v1${path}`, { method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
  } catch { throw new Error('البرنامج مو شغّال. شغّله بـ npm start وجرّب.'); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error ?? 'صار خطأ. جرّب مرة ثانية.');
  return data;
}
export const PLATFORM: Record<string, string> = { instagram: 'Instagram', threads: 'Threads', tiktok: 'TikTok', x: 'X', pinterest: 'Pinterest', youtube: 'YouTube Shorts' };
export const DAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
export const when = (iso: string) => new Intl.DateTimeFormat('ar-IQ-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Baghdad' }).format(new Date(iso));
