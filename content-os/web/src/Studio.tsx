import { useCallback, useEffect, useState } from 'react';
import { api, PLATFORM } from './api.ts';
import { useApp } from './App.tsx';
import { CoverEditor } from './CoverEditor.tsx';
import { useDraft } from './draft.ts';
import { Storyboard } from './Storyboard.tsx';
import { Sure } from './Sure.tsx';
import { saveFile } from './transport.ts';

type Visual = { type: string; cue: string };
type Hit = { found: string; replacement: string | null; action: string };
type Card = { id: number; kind: 'hook' | 'section' | 'cta'; selected: number; locked: number; linked: boolean; stale_because: number | null; spoken: string; on_screen: string | null; visuals: Visual[]; hits: Hit[] };
type View = { topic: { id: number; title: string; angle: string; status: string; cover: string | null; plan: string | null }; cards: Card[]; verify?: string[] };
type Draft = Pick<Card, 'spoken' | 'on_screen' | 'visuals'>;
const VISUAL: Record<string, string> = { broll: 'B-roll', screen: 'تسجيل شاشة', motion: 'موشن', talking_head: 'علي بالكادر' };
const KIND = { hook: 'هوك', section: 'قسم', cta: 'دعوة التفاعل' };
const EMPTY: Draft = { spoken: '', on_screen: '', visuals: [] };

export function Studio({ topicId }: { topicId?: number }) {
  const { act, go, status, busy, say } = useApp();
  const [v, setV] = useState<View>(); const [list, setList] = useState<View['topic'][]>(); const [strip, setStrip] = useState(false); const [cover, setCover] = useState(false);
  const [adding, setAdding] = useDraft<{ kind: Card['kind']; d: Draft }>(`new-${topicId}`);
  const load = useCallback(() => act(async () => topicId ? setV(await api('GET', `/topics/${topicId}/studio`)) : setList((await api('GET', '/topics')).filter((t: any) => ['in_production', 'filmed'].includes(t.status))), true), [act, topicId]);
  useEffect(() => { load(); }, [load]);
  const post = (path: string, body?: unknown) => act(async () => { const r = await api('POST', path, body); if (r.cards) setV(r); return r; });

  if (!topicId) return <>
    <h1>الاستوديو</h1>
    {list?.length ? <ul className="rows">{list.map((t) => <li key={t.id}><button data-see className="row" onClick={() => go('studio', t.id)}><strong>{t.title}</strong><span>{t.angle}</span></button></li>)}</ul>
      : list && <div className="empty"><p>ماكو موضوع قيد الإنتاج. انقل فكرة من بنك المواضيع حتى تبدي تكتب.</p><button onClick={() => go('topics')}>افتح بنك المواضيع</button></div>}
  </>;
  if (!v) return null;
  const hooks = v.cards.filter((c) => c.kind === 'hook'), hook = hooks.find((c) => c.selected), body = v.cards.filter((c) => c.kind !== 'hook');
  const lastLinked = body.findLastIndex((c) => c.linked);
  const row = (c: Card, i: number) => <Row key={c.id} card={c} onView={setV} bus={i <= lastLinked} last={i === lastLinked} />;
  const save = async () => { if (await post(`/topics/${topicId}/cards`, { kind: adding!.kind, ...tidy(adding!.d) })) setAdding(undefined); };

  const plan = v.topic.plan ? JSON.parse(v.topic.plan) : null;

  return <>
    <header className="head"><div><h1>{v.topic.title}</h1><p>{v.topic.angle}</p></div>
      <div className="tools"><button className="quiet" onClick={() => setCover(true)}>الغلاف</button><button data-see className="quiet" onClick={() => act(async () => { await saveFile(`brief-${topicId}.json`, new Blob([JSON.stringify(await api('GET', `/topics/${topicId}/brief`), null, 2)], { type: 'application/json' })); return true; })}>نزّل ملف التصوير</button>
        {v.topic.status === 'in_production' && <button disabled={!hook} onClick={() => post(`/topics/${topicId}/move`, { status: 'filmed' }).then(load)}>صوّرته</button>}</div></header>
    {cover && <CoverEditor topic={v.topic} onClose={(saved) => { setCover(false); if (saved) load(); }} />}
    {plan && <section className="plan" aria-label="خطة الفيديو"><p className="hint">{[plan.category, plan.format, plan.priority].filter(Boolean).join('، ')}</p>
      {plan.points.length > 0 && <><h2>نقاط الفيديو</h2><ul>{plan.points.map((x: string) => <li key={x}>{x}</li>)}</ul></>}
      {plan.question && <p><b>سؤال التعليقات</b> {plan.question}</p>}
      {hook && !body.length && plan.points.length > 0 && <div className="tools"><button className="quiet" disabled={busy} onClick={() => post(`/topics/${topicId}/outline`)}>حوّل النقاط إلى كارتات</button></div>}
      {plan.check && <div className="verify"><strong>تأكد منها قبل التصوير</strong><p>{plan.check}</p></div>}</section>}
    {v.verify?.length ? <div className="verify"><strong>تأكد منها قبل التصوير</strong><ul>{v.verify.map((x) => <li key={x}>{x}</li>)}</ul></div> : null}

    <h2>الهوك</h2>
    {hooks.length > 0 && <div className="hooks" role="radiogroup" aria-label="اختيار الهوك">{hooks.map((c) => <button data-see key={c.id} role="radio" aria-checked={!!c.selected} disabled={busy || status.view} onClick={() => post(`/cards/${c.id}/select`)}>{c.spoken}</button>)}</div>}
    <div className="tools"><button disabled={busy || !status.ai} onClick={() => post(`/topics/${topicId}/hooks`)}>{busy ? 'لحظة...' : 'اقترح 5 هوكات'}</button><button className="quiet" onClick={() => setAdding({ kind: 'hook', d: EMPTY })}>اكتب هوك</button></div>
    {!status.ai && !status.view && <p className="hint">اقتراحات Claude مطفية حالياً. الكتابة اليدوية شغّالة.</p>}
    {adding?.kind === 'hook' && <Editor d={adding.d} onChange={(d) => setAdding({ ...adding, d })} onSave={save} onCancel={() => setAdding(undefined)} />}

    {hook && <><div className="script-head"><h2>السكربت</h2><div className="tabs"><button data-see aria-pressed={!strip} onClick={() => setStrip(false)}>نص</button><button data-see aria-pressed={strip} onClick={() => setStrip(true)}>لقطات</button></div></div>
      {strip ? <Storyboard cards={[hook, ...body]} /> : <div className="av"><div className="av-head"><span>اللي ينقال</span><span>اللي ينشاف</span></div>{row(hook, -1)}{body.map(row)}</div>}
      {adding && adding.kind !== 'hook' && <Editor d={adding.d} onChange={(d) => setAdding({ ...adding, d })} onSave={save} onCancel={() => setAdding(undefined)} />}
      <div className="tools">{!body.length && <button disabled={busy || !status.ai} onClick={() => post(`/topics/${topicId}/draft`)}>{busy ? 'يكتب...' : 'اكتب مسودة السكربت'}</button>}
        <button className="quiet" onClick={() => setAdding({ kind: 'section', d: EMPTY })}>ضيف قسم</button>{!body.some((c) => c.kind === 'cta') && <button className="quiet" onClick={() => setAdding({ kind: 'cta', d: EMPTY })}>ضيف دعوة تفاعل</button>}</div>
      {!status.view && <h2>المنشورات</h2>}
      <div className="tools">{status.channels.map((ch) => <button key={ch.id} className="quiet" disabled={busy} onClick={async () => { const r = await post(`/topics/${topicId}/posts`, { channel_id: ch.id, ai: status.ai }); if (r) say(`منشور ${PLATFORM[ch.platform]} صار بالطابور للمراجعة.`); }}>جهّز منشور {PLATFORM[ch.platform]}</button>)}</div></>}
  </>;
}

function Row({ card: c, onView, bus, last }: { card: Card; onView: (v: View) => void; bus: boolean; last: boolean }) {
  const { act, status, busy } = useApp();
  const [edit, setEdit] = useDraft<{ d: Draft; ai?: Draft }>(`card-${c.id}`);
  const go = (action: string) => act(async () => onView(await api('POST', `/cards/${c.id}/${action}`)));
  const suggest = () => act(async () => { const { suggestion: d } = await api('POST', `/cards/${c.id}/suggest`); setEdit({ d, ai: d }); });
  const save = () => act(async () => { const d = tidy(edit!.d), same = !!edit!.ai && JSON.stringify(d) === JSON.stringify(tidy(edit!.ai)); onView(await api('PATCH', `/cards/${c.id}`, { ...d, from_ai: same })); setEdit(undefined); });
  const cls = ['av-row', c.kind, bus && 'bus', last && 'last', c.linked && c.kind !== 'hook' && 'linked', c.stale_because && 'stale'].filter(Boolean).join(' ');
  return <article className={cls}>
    <i className="pad" aria-hidden="true" />
    {edit ? <div className="av-edit">{edit.ai && <p className="was"><span>قبل</span> {c.spoken}</p>}<Editor d={edit.d} onChange={(d) => setEdit({ ...edit, d })} onSave={save} onCancel={() => setEdit(undefined)} /></div> : <>
      <div className="say"><small>{KIND[c.kind]}{c.locked ? '، مقفول' : ''}</small><p>{c.spoken}</p>
        {c.hits.map((h, i) => <p key={i} className="hit">«{h.found}» {h.replacement ? <>بديلها «{h.replacement}»</> : h.action === 'warn' ? 'انتبه لهاي الكلمة' : 'كلمة ممنوعة'}</p>)}
        {c.stale_because && <div className="stale-note"><p>تغيّر الكارت المرتبط بهذا. بعده ينسجم؟</p><div className="tools">{!c.locked && <button disabled={busy || !status.ai} onClick={suggest}>اقترح تحديث</button>}<button className="quiet" disabled={busy} onClick={() => go('keep')}>بعده صحيح</button></div></div>}</div>
      <div className="see">{c.on_screen && <p className="screen-text">{c.on_screen}</p>}<ul>{c.visuals.map((x, i) => <li key={i}><b>{VISUAL[x.type]}</b> {x.cue}</li>)}</ul>{!c.on_screen && !c.visuals.length && <p className="hint">بلا لقطات بعد</p>}</div>
      <div className="row-tools"><button className="link" onClick={() => setEdit({ d: { spoken: c.spoken, on_screen: c.on_screen, visuals: c.visuals } })}>عدّل</button><button className="link" disabled={busy} onClick={() => go(c.locked ? 'unlock' : 'lock')}>{c.locked ? 'افتح القفل' : 'اقفل'}</button>
        {c.kind !== 'hook' && <><button className="link" disabled={busy} onClick={() => go(c.linked ? 'unlink' : 'link')}>{c.linked ? 'افصل عن الهوك' : 'اربط بالهوك'}</button><Sure ask="أكيد؟ احذف الكارت" disabled={busy} onYes={() => go('delete')} /></>}</div></>}
  </article>;
}

const tidy = (d: Draft): Draft => ({ spoken: d.spoken, on_screen: d.on_screen ?? '', visuals: d.visuals.filter((x) => x.cue.trim()) });
function Editor({ d, onChange, onSave, onCancel }: { d: Draft; onChange: (d: Draft) => void; onSave: () => void; onCancel: () => void }) {
  const { busy } = useApp();
  const vis = d.visuals, setVis = (visuals: Visual[]) => onChange({ ...d, visuals });
  const set = (i: number, p: Partial<Visual>) => setVis(vis.map((x, j) => j === i ? { ...x, ...p } : x));
  return <form className="editor" onSubmit={(e) => { e.preventDefault(); onSave(); }}>
    <label>اللي ينقال<textarea required autoFocus rows={3} value={d.spoken} onChange={(e) => onChange({ ...d, spoken: e.target.value })} /></label>
    <label>نص الشاشة<input value={d.on_screen ?? ''} onChange={(e) => onChange({ ...d, on_screen: e.target.value })} /></label>
    <fieldset><legend>اللقطات</legend>{vis.map((x, i) => <div className="vis" key={i}><select aria-label="نوع اللقطة" value={x.type} onChange={(e) => set(i, { type: e.target.value })}>{Object.entries(VISUAL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      <input aria-label="وصف اللقطة" value={x.cue} onChange={(e) => set(i, { cue: e.target.value })} /><button type="button" className="link" onClick={() => setVis(vis.filter((_, j) => j !== i))}>شيل</button></div>)}
      <button type="button" className="link" onClick={() => setVis([...vis, { type: 'broll', cue: '' }])}>ضيف لقطة</button></fieldset>
    <div className="tools"><button disabled={busy}>احفظ</button><button type="button" className="quiet" onClick={onCancel}>إلغاء</button></div>
  </form>;
}
