import { useEffect, useRef, useState } from 'react';
import { api } from './api.ts';
import { useApp } from './App.tsx';
import { Cover, coverOf, COVERS, downloadCover } from './cover.tsx';

export function CoverEditor({ topic, onClose }: { topic: { id: number; title: string; cover: string | null }; onClose: (saved: boolean) => void }) {
  const { act, busy } = useApp();
  const dialog = useRef<HTMLDialogElement>(null);
  const [spec, setSpec] = useState(() => coverOf(topic));
  const shown = { ...spec, text: spec.text.trim() || topic.title };
  useEffect(() => { dialog.current!.showModal(); }, []);
  return <dialog ref={dialog} className="cover-editor" onClose={() => onClose(false)} aria-labelledby="ce">
    <div className="ce-now"><Cover spec={shown} width={270} live /></div>
    <form onSubmit={async (e) => { e.preventDefault(); const text = spec.text.trim(); if (await act(() => api('PATCH', `/topics/${topic.id}/cover`, { style: spec.style, text: text === topic.title ? '' : text }))) onClose(true); }}>
      <h2 id="ce">غلاف الفيديو</h2>
      <label>النص على الغلاف<textarea rows={2} maxLength={120} value={spec.text} onChange={(e) => setSpec({ ...spec, text: e.target.value })} /></label>
      <p className="hint">الأقصر أقوى: 3 إلى 5 كلمات.</p>
      <div className="ce-styles" role="radiogroup" aria-label="تصميم الغلاف">{COVERS.map((name, i) => <button type="button" key={name} role="radio" aria-checked={spec.style === i} onClick={() => setSpec({ ...spec, style: i })}><Cover spec={{ ...shown, style: i }} width={84} /><span>{name}</span></button>)}</div>
      <div className="tools"><button disabled={busy}>احفظ الغلاف</button><button type="button" className="quiet" onClick={() => act(async () => { await downloadCover(shown); return true; })}>نزّله PNG</button><button type="button" className="link" onClick={() => onClose(false)}>إغلاق</button></div>
    </form></dialog>;
}
