import { useCallback, useEffect, useState } from 'react';
import { api, PLATFORM } from './api.ts';
import { useApp } from './App.tsx';
import { CoverEditor } from './CoverEditor.tsx';
import { Storyboard } from './Storyboard.tsx';

type Visual = { type: string; cue: string };
type Hit = { found: string; replacement: string | null; action: string };
type Card = { id: number; kind: 'hook' | 'section' | 'cta'; selected: number; locked: number; linked: boolean; stale_because: number | null; spoken: string; on_screen: string | null; visuals: Visual[]; hits: Hit[] };
type View = { topic: { id: number; title: string; angle: string; status: string; cover: string | null }; cards: Card[]; verify?: string[] };
type Draft = Pick<Card, 'spoken' | 'on_screen' | 'visuals'>;
const VISUAL: Record<string, string> = { broll: 'B-roll', screen: 'تسجيل شاشة', motion: 'موشن', talking_head: 'علي بالكادر' };
const KIND = { hook: 'هوك', section: 'قسم', cta: 'دعوة التفاعل' };
const EMPTY: Draft = { spoken: '', on_screen: '', visuals: [] };

export function Studio({ topicId }: { topicId?: number }) {
  const { act, go, status, busy, say } = useApp();
  const [v, setV] = useState<View>(); const [list, setList] = useState<View['topic'][]>(); const [adding, setAdding] = useState<Card['kind']>(); const [strip, setStrip] = useState(false); const [cover, setCover] = useState(false);
  const load = useCallback(() => act(async () => topicId ? setV(await api('GET', `/topics/${topicId}/studio`)) : setList((await api('GET', '/topics')).filter((t: any) => ['in_production', 'filmed'].includes(t.status)))), [act, topicId]);
  useEffect(() => { load(); }, [load]);
  const post = (path: string, body?: unknown) => act(async () => { const r = await api('POST', path, body); if (r.cards) setV(r); return r; });

  if (!topicId) return <>
    <h1>الاستوديو</h1>
    {list?.length ? <ul className="rows">{list.map((t) => <li key={t.id}><button className="row" onClick={() => go('studio', t.id)}><strong>{t.title}</strong><span>{t.angle}</span></button></li>)}</ul>
      : list && <div className="empty"><p>ماكو موضوع قيد الإنتاج. انقل فكرة من بنك المواضيع حتى تبدي تكتب.</p><button onClick={() => go('topics')}>افتح بنك المواضيع</button></div>}
  </>;
  if (!v) return null;
  const hooks = v.cards.filter((c) => c.kind === 'hook'), hook = hooks.find((c) => c.selected), body = v.cards.filter((c) => c.kind !== 'hook');
  const lastLinked = body.findLastIndex((c) => c.linked);
  const row = (c: Card, i: number) => <Row key={c.id} card={c} onView={setV} bus={i <= lastLinked} last={i === lastLinked} />;
  const save = (kind: Card['kind']) => async (d: Draft) => { if (await post(`/topics/${topicId}/cards`, { kind, ...d })) setAdding(undefined); };

  return <>
    <header className="head"><div><h1>{v.topic.title}</h1><p>{v.topic.angle}</p></div>
      <div className="tools"><button className="quiet" onClick={() => setCover(true)}>الغلاف</button><a className="btn" href={`/api/v1/topics/${topicId}/brief`} download>نزّل ملف التصوير</a>
        {v.topic.status === 'in_production' && <button disabled={!hook} onClick={() => post(`/topics/${topicId}/move`, { status: 'filmed' }).then(load)}>صوّرته</button>}</div></header>
    {cover && <CoverEditor topic={v.topic} onClose={(saved) => { setCover(false); if (saved) load(); }} />}
    {v.verify?.length ? <div className="verify"><strong>تأكد منها قبل التصوير</strong><ul>{v.verify.map((x) => <li key={x}>{x}</li>)}</ul></div> : null}

    <h2>الهوك</h2>
    {hooks.length > 0 && <div className="hooks" role="radiogroup" aria-label="اختيار الهوك">{hooks.map((c) => <button key={c.id} role="radio" aria-checked={!!c.selected} disabled={busy} onClick={() => post(`/cards/${c.id}/select`)}>{c.spoken}</button>)}</div>}
    <div className="tools"><button disabled={busy || !status.ai} onClick={() => post(`/topics/${topicId}/hooks`)}>{busy ? 'لحظة...' : 'اقترح 5 هوكات'}</button><button className="quiet" onClick={() => setAdding('hook')}>اكتب هوك</button></div>
    {!status.ai && <p className="hint">اقتراحات Claude مطفية لأن مفتاح API بعده ما مضاف. الكتابة اليدوية شغّالة.</p>}
    {adding === 'hook' && <Editor init={EMPTY} onSave={save('hook')} onCancel={() => setAdding(undefined)} />}

    {hook && <><div className="script-head"><h2>السكربت</h2><div className="tabs"><button aria-pressed={!strip} onClick={() => setStrip(false)}>نص</button><button aria-pressed={strip} onClick={() => setStrip(true)}>لقطات</button></div></div>
      {strip ? <Storyboard cards={[hook, ...body]} /> : <div className="av"><div className="av-head"><span>اللي ينقال</span><span>اللي ينشاف</span></div>{row(hook, -1)}{body.map(row)}</div>}
      {adding && adding !== 'hook' && <Editor init={EMPTY} onSave={save(adding)} onCancel={() => setAdding(undefined)} />}
      <div className="tools">{!body.length && <button disabled={busy || !status.ai} onClick={() => post(`/topics/${topicId}/draft`)}>{busy ? 'يكتب...' : 'اكتب مسودة السكربت'}</button>}
        <button className="quiet" onClick={() => setAdding('section')}>ضيف قسم</button>{!body.some((c) => c.kind === 'cta') && <button className="quiet" onClick={() => setAdding('cta')}>ضيف دعوة تفاعل</button>}</div>
      <h2>المنشورات</h2>
      <div className="tools">{status.channels.map((ch) => <button key={ch.id} className="quiet" disabled={busy} onClick={async () => { const r = await post(`/topics/${topicId}/posts`, { channel_id: ch.id, ai: status.ai }); if (r) say(`منشور ${PLATFORM[ch.platform]} صار بالطابور للمراجعة.`); }}>جهّز منشور {PLATFORM[ch.platform]}</button>)}</div></>}
  </>;
}

function Row({ card: c, onView, bus, last }: { card: Card; onView: (v: View) => void; bus: boolean; last: boolean }) {
  const { act, status, busy } = useApp();
  const [edit, setEdit] = useState<{ d: Draft; ai: boolean }>();
  const go = (action: string) => act(async () => onView(await api('POST', `/cards/${c.id}/${action}`)));
  const suggest = () => act(async () => setEdit({ d: (await api('POST', `/cards/${c.id}/suggest`)).suggestion, ai: true }));
  const save = (d: Draft) => act(async () => { const same = edit!.ai && JSON.stringify(d) === JSON.stringify(edit!.d); onView(await api('PATCH', `/cards/${c.id}`, { ...d, from_ai: same })); setEdit(undefined); });
  const cls = ['av-row', c.kind, bus && 'bus', last && 'last', c.linked && c.kind !== 'hook' && 'linked', c.stale_because && 'stale'].filter(Boolean).join(' ');
  return <article className={cls}>
    <i className="pad" aria-hidden="true" />
    {edit ? <div className="av-edit">{edit.ai && <p className="was"><span>قبل</span> {c.spoken}</p>}<Editor init={edit.d} onSave={save} onCancel={() => setEdit(undefined)} /></div> : <>
      <div className="say"><small>{KIND[c.kind]}{c.locked ? '، مقفول' : ''}</small><p>{c.spoken}</p>
        {c.hits.map((h, i) => <p key={i} className="hit">«{h.found}» {h.replacement ? <>بديلها «{h.replacement}»</> : h.action === 'warn' ? 'انتبه لهاي الكلمة' : 'كلمة ممنوعة'}</p>)}
        {c.stale_because && <div className="stale-note"><p>تغيّر الكارت المرتبط بهذا. بعده ينسجم؟</p><div className="tools">{!c.locked && <button disabled={busy || !status.ai} onClick={suggest}>اقترح تحديث</button>}<button className="quiet" disabled={busy} onClick={() => go('keep')}>بعده صحيح</button></div></div>}</div>
      <div className="see">{c.on_screen && <p className="screen-text">{c.on_screen}</p>}<ul>{c.visuals.map((x, i) => <li key={i}><b>{VISUAL[x.type]}</b> {x.cue}</li>)}</ul>{!c.on_screen && !c.visuals.length && <p className="hint">بلا لقطات بعد</p>}</div>
      <div className="row-tools"><button className="link" onClick={() => setEdit({ d: c, ai: false })}>عدّل</button><button className="link" disabled={busy} onClick={() => go(c.locked ? 'unlock' : 'lock')}>{c.locked ? 'افتح القفل' : 'اقفل'}</button>
        {c.kind !== 'hook' && <><button className="link" disabled={busy} onClick={() => go(c.linked ? 'unlink' : 'link')}>{c.linked ? 'افصل عن الهوك' : 'اربط بالهوك'}</button><button className="link" disabled={busy} onClick={() => confirm('تحذف الكارت؟') && go('delete')}>احذف</button></>}</div></>}
  </article>;
}

function Editor({ init, onSave, onCancel }: { init: Draft; onSave: (d: Draft) => void; onCancel: () => void }) {
  const { busy } = useApp();
  const [spoken, setSpoken] = useState(init.spoken), [screen, setScreen] = useState(init.on_screen ?? ''), [vis, setVis] = useState(init.visuals);
  const set = (i: number, p: Partial<Visual>) => setVis(vis.map((x, j) => j === i ? { ...x, ...p } : x));
  return <form className="editor" onSubmit={(e) => { e.preventDefault(); onSave({ spoken, on_screen: screen, visuals: vis.filter((x) => x.cue.trim()) }); }}>
    <label>اللي ينقال<textarea required autoFocus rows={3} value={spoken} onChange={(e) => setSpoken(e.target.value)} /></label>
    <label>نص الشاشة<input value={screen} onChange={(e) => setScreen(e.target.value)} /></label>
    <fieldset><legend>اللقطات</legend>{vis.map((x, i) => <div className="vis" key={i}><select aria-label="نوع اللقطة" value={x.type} onChange={(e) => set(i, { type: e.target.value })}>{Object.entries(VISUAL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      <input aria-label="وصف اللقطة" value={x.cue} onChange={(e) => set(i, { cue: e.target.value })} /><button type="button" className="link" onClick={() => setVis(vis.filter((_, j) => j !== i))}>شيل</button></div>)}
      <button type="button" className="link" onClick={() => setVis([...vis, { type: 'broll', cue: '' }])}>ضيف لقطة</button></fieldset>
    <div className="tools"><button disabled={busy}>احفظ</button><button type="button" className="quiet" onClick={onCancel}>إلغاء</button></div>
  </form>;
}
