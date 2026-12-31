/** The computer version: the app's own server on this machine. The hosted build swaps this file for hosted/transport.ts. */
export const HOSTED = false;
export async function request(method: string, path: string, body?: unknown): Promise<{ ok: boolean; data: any }> {
  let r: Response;
  try {
    r = await fetch(`/api/v1${path}`, { method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
  } catch { throw new Error('البرنامج مو شغّال. شغّل start.bat وجرّب.'); }
  return { ok: r.ok, data: await r.json().catch(() => ({})) };
}
export async function saveFile(name: string, blob: Blob): Promise<void> {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
/** Calls back when the data changed from outside this page. */
export const onOutsideChange = (_: () => void): (() => void) => () => {};
