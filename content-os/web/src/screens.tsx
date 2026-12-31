import { useCallback, useEffect, useState, type DragEvent, type FormEvent } from 'react';
import { api, dayOf, DAYS, PLATFORM, when } from './api.ts';
import { useApp } from './App.tsx';
import { Cover, coverOf } from './cover.tsx';
import { CoverEditor } from './CoverEditor.tsx';
import { useDraft } from './draft.ts';
import { Phone, SlideApprove, Track } from './Preview.tsx';
import { Sure } from './Sure.tsx';

function useData<T>(path: string) {
  const { act } = useApp(); const [data, setData] = useState<T>();
  const load = useCallback(() => act(async () => setData(await api<T>('GET', path)), true), [act, path]);
  useEffect(() => { load(); }, [load]);
  const send = async (method: 'POST' | 'PATCH' | 'DELETE', p: string, body?: unknown) => { const r = await act(() => api(method, p, body)); if (r) await act(async () => setData(await api<T>('GET', path))); return r; };
  const reload = useCallback(async () => setData(await api<T>('GET', path)), [path]);
  return { data, send, reload };
}
const form = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); return Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>; };

export function Radar() {
  const { status, say, busy, go } = useApp();
  const { data, send } = useData<{ sources: any[]; items: any[] }>('/radar');
  if (!data) return null;
  const promote = async (id: number, rewrite: boolean) => { const r = await send('POST', `/items/${id}/promote`, { rewrite }); if (r) { say(r.verify.length ? `صارت فكرة. تأكد من: ${r.verify.join('، ')}` : 'صارت فكرة ببنك المواضيع.'); go('topics'); } };
  return <><h1>الرادار</h1>
    {status.feeds && <form className="inline" onSubmit={async (e) => { const f = e.currentTarget; if (await send('POST', '/sources', form(e))) f.reset(); }}>
      <label>اسم المصدر<input name="name" required /></label><label>رابط RSS<input name="url" type="url" dir="ltr" required placeholder="https://" /></label><button disabled={busy}>ضيف المصدر</button></form>}
    {status.search && <form className="inline" onSubmit={async (e) => { const r = await send('POST', '/radar/search', form(e)); if (r) say(r.added ? `الأخبار الجديدة: ${r.added}. افتح المصدر قبل ما تعتمد على أي معلومة.` : 'نفس الأخبار الموجودة، ماكو جديد.'); }}>
      <label className="grow">عن شنو تدوّر؟<input name="about" required maxLength={200} defaultValue="Windows وApple وأدوات AI للطلاب والألعاب" /></label><button disabled={busy}>{busy ? 'يبحث بالويب...' : 'جيب أخبار اليوم'}</button></form>}
    {data.sources.length > 0 && <ul className="chips">{data.sources.map((s) => <li key={s.id}>{s.name}{s.fail_count > 0 && ' (ما ينقرأ)'} {status.feeds && s.kind === 'rss' && <button className="link" disabled={busy} onClick={() => send('POST', `/sources/${s.id}/fetch`)}>حدّث</button>} <Sure ask="أكيد؟ احذفه ويّا أخباره" disabled={busy} onYes={() => send('DELETE', `/sources/${s.id}`)} /></li>)}</ul>}
    {data.items.length ? <ul className="rows">{data.items.map((i) => <li key={i.id} className="item"><a href={i.url} target="_blank" rel="noreferrer" dir="auto">{i.title}</a><p dir="auto">{i.excerpt}</p>
      <div className="tools"><span className="hint">{i.source}{i.published_at && `، ${dayOf(i.published_at)}`}</span><button className="link" disabled={busy || !status.ai} onClick={() => promote(i.id, true)}>اكتبها بأسلوبي</button><button className="link" disabled={busy} onClick={() => promote(i.id, false)}>حوّلها لفكرة</button><button className="link" disabled={busy} onClick={() => send('POST', `/items/${i.id}/dismiss`)}>تجاهل</button></div></li>)}</ul>
      : <p className="empty">{status.search ? 'اكتب المواضيع اللي تهمك، وClaude يدوّر على أخبارها ويجيبها هنا ويّا مصادرها.' : !status.feeds ? 'بحث الأخبار يحتاج موافقتك على استعمال Claude. إذا ما طلع زر البحث، حدّث الصفحة.' : data.sources.length ? 'ماكو أخبار جديدة. حدّث المصادر أو ضيف غيرها.' : 'ضيف أول مصدر RSS حتى تطلع الأخبار هنا.'}</p>}</>;
}

const COLUMNS: [string, string][] = [['future_idea', 'أفكار'], ['in_production', 'قيد الإنتاج'], ['filmed', 'مصوّرة'], ['published', 'منشورة']];
export function Topics() {
  const { go, busy, status, act, say } = useApp();
  const { data, send, reload } = useData<any[]>('/topics');
  const [cover, setCover] = useState<any>(); const [drag, setDrag] = useState<any>(); const [over, setOver] = useState<string>();
  const [dup, setDup] = useState<any>(); const [angles, setAngles] = useState<any[]>();
  const [only, setOnly] = useState('');
  const [paste, setPaste] = useDraft<{ title: string; text: string }>('paste');
  if (!data) return null;
  const planOf = (t: any) => t.plan ? JSON.parse(t.plan) : null;
  const kinds = [...new Set(data.map((t) => planOf(t)?.category).filter(Boolean))] as string[];
  const rank = (t: any) => planOf(t)?.order ?? 0;
  const shown = data.filter((t) => !only || planOf(t)?.category === only);
  // Reserve ideas wait on their own shelf, so the plan itself reads as one list in order.
  const shelves = COLUMNS.flatMap(([k, label]) => { const list = shown.filter((t) => t.status === k); if (k !== 'future_idea') return [{ k, label, id: k, list }];
    const ideas = list.sort((a, b) => rank(a) - rank(b)); return [{ k, label, id: k, list: ideas.filter((t) => !planOf(t)?.reserve) }, { k, label: 'احتياط', id: 'reserve', list: ideas.filter((t) => planOf(t)?.reserve) }]; });
  const importScript = async () => {
    const r = await send('POST', '/scripts', paste); if (!r) return;
    const title = paste!.title; setPaste(undefined);
    if (r.verdict === 'clear') { say(`انقسم السكربت إلى ${r.cards} كارت. راجع التقسيم.`); return go('studio', r.id); }
    setAngles(undefined); setDup({ title, ...r });
  };
  const start = async (t: any) => {
    const r = await send('POST', `/topics/${t.id}/check`); if (!r) return;
    if (r.verdict !== 'clear') { setAngles(undefined); return setDup({ ...t, ...r }); }
    if (await send('POST', `/topics/${t.id}/move`, { status: 'in_production' })) go('studio', t.id);
  };
  // Published is only reached by confirming a real post, so it never accepts a drop.
  const takes = (k: string) => drag && k !== drag.status && k !== 'published' && drag.status !== 'published';
  const drop = (k: string) => { const t = drag; setDrag(undefined); setOver(undefined); if (t.status === 'future_idea') return k === 'in_production' ? start(t) : say('ابدأ الإنتاج أول، وبعدها انقلها لـ «مصوّرة».'); send('POST', `/topics/${t.id}/move`, { status: k }); };
  const target = (k: string) => ({ onDragOver: (e: DragEvent) => { if (takes(k)) { e.preventDefault(); setOver(k); } }, onDragLeave: (e: DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(undefined); }, onDrop: (e: DragEvent) => { e.preventDefault(); if (takes(k)) drop(k); } });
  return <><h1>بنك المواضيع</h1>
    <form className="inline" onSubmit={async (e) => { const f = e.currentTarget; const b = form(e); const r = await send('POST', '/topics', b); if (!r) return; f.reset(); setAngles(undefined); setDup(r.verdict !== 'clear' || r.comparison ? { ...b, ...r } : undefined); }}>
      <label>الفكرة<input name="title" required maxLength={200} /></label><label className="grow">الزاوية: شنو يستفيد المشاهد؟<input name="angle" required maxLength={1000} /></label><button disabled={busy}>ضيف الفكرة</button></form>
    {!paste ? <button className="quiet paste-open" onClick={() => setPaste({ title: '', text: '' })}>عندي سكربت جاهز، ألصقه</button>
      : <form className="editor paste" onSubmit={(e) => { e.preventDefault(); importScript(); }}><h2>الصق السكربت كامل</h2>
        <label>عنوان الفيديو<input required autoFocus maxLength={200} value={paste.title} onChange={(e) => setPaste({ ...paste, title: e.target.value })} /></label>
        <label>السكربت<textarea required rows={10} maxLength={20000} value={paste.text} onChange={(e) => setPaste({ ...paste, text: e.target.value })} /></label>
        <p className="hint">كلامك ما يتغيّر. ينقسم حسب عناوينه (هوك، مشهد، خاتمة)، وإذا بلا عناوين حسب الأسطر الفارغة.</p>
        <div className="tools"><button disabled={busy}>قسّمه إلى كارتات</button><button type="button" className="quiet" onClick={() => setPaste(undefined)}>إلغاء</button></div></form>}
    {dup && <div className="dup" role="alert"><p>{dup.nearest && <>«{dup.title}» {dup.verdict === 'duplicate' ? 'مكررة تقريباً' : 'قريبة'} من «{dup.nearest.title}». </>}{dup.comparison && 'هاي صيغة مقارنة، وأنت تتجنبها.'}</p>
      {angles?.map((a) => <button key={a.title} className="row" onClick={async () => { if (await send('PATCH', `/topics/${dup.id}`, a)) setDup(undefined); }}><strong>{a.title}</strong><span>{a.angle}</span></button>)}
      <form className="inline" onSubmit={async (e) => { if (await send('POST', `/topics/${dup.id}/move`, { status: 'in_production', reason: form(e).reason })) go('studio', dup.id); }}>{dup.nearest && <><label className="grow">إذا تريد تكملها، اكتب السبب<input name="reason" required /></label><button>كمّل رغم التشابه</button></>}
        {status.ai && <button type="button" className="quiet" disabled={busy} onClick={() => act(async () => setAngles((await api('POST', `/topics/${dup.id}/angles`)).angles))}>اقترح 3 زوايا</button>}<button type="button" className="quiet" onClick={() => setDup(undefined)}>خليها فكرة</button></form></div>}
    <ol className={`stages ${drag ? 'dragging' : ''}`} aria-label="المراحل">{COLUMNS.map(([k, label]) => <li key={k} className={[over === k && 'over', takes(k) && 'takes'].filter(Boolean).join(' ')} {...target(k)}><button data-see onClick={() => document.getElementById(`s-${k}`)?.scrollIntoView({ block: 'start' })}><i aria-hidden="true" />{label} <b>{data.filter((t) => t.status === k).length}</b></button></li>)}</ol>
    {kinds.length > 1 && <div className="tabs kinds" aria-label="الفئة"><button data-see aria-pressed={!only} onClick={() => setOnly('')}>الكل</button>{kinds.map((c) => <button data-see key={c} aria-pressed={only === c} onClick={() => setOnly(c)}>{c}</button>)}</div>}
    <div className="shelves">{shelves.map(({ k, label, id, list }) => { if (!list.length) return null; return <section key={id} id={`s-${id}`} className="shelf" {...target(k)}><h2>{label}</h2><ul>
      {list.map((t) => <li key={t.id} className={drag?.id === t.id ? 'moving' : ''} draggable={k !== 'published' && !status.view} onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', t.title); setTimeout(() => setDrag(t)); }} onDragEnd={() => { setDrag(undefined); setOver(undefined); }}>
        <button data-see disabled={status.view} className="cover-btn" onClick={() => setCover(t)} aria-label={`غيّر غلاف ${t.title}`}><Cover spec={coverOf(t)} width={210} /></button>
        <h3>{t.title}</h3>{planOf(t) && <p className="meta">{[!planOf(t).reserve && `رقم ${planOf(t).order}`, planOf(t).category, planOf(t).format, planOf(t).priority].filter(Boolean).join('، ')}</p>}<p>{t.angle}</p><div className="tools">
        {k === 'future_idea' ? <><button className="link" disabled={busy} onClick={() => start(t)}>ابدأ الإنتاج</button>{planOf(t) && <button data-see className="link" onClick={() => go('studio', t.id)}>التفاصيل</button>}</> : <button data-see className="link" onClick={() => go('studio', t.id)}>افتح السكربت</button>}
        {t.source_url && <a className="link" href={t.source_url} target="_blank" rel="noreferrer">المصدر</a>}
        {k === 'future_idea' && <button className="link" disabled={busy} onClick={() => send('POST', `/topics/${t.id}/archive`)}>أرشف</button>}</div></li>)}</ul></section>; })}</div>
    {!data.length && <p className="empty">اكتب أول فكرة فوق، ويطلع غلافها هنا مباشرة.</p>}
    {cover && <CoverEditor topic={cover} onClose={(saved) => { setCover(undefined); if (saved) act(reload); }} />}</>;
}

const TABS: [string, string][] = [['all', 'الكل'], ['in_review', 'بالمراجعة'], ['scheduled', 'مجدولة'], ['published', 'منشورة']];
const STATE: Record<string, string> = { draft: 'مسودة', in_review: 'بالمراجعة', approved: 'موافق عليه', scheduled: 'مجدول', publishing: 'ينتشر', published: 'منشور', failed: 'فشل', needs_check: 'يحتاج تأكد' };
export function Queue() {
  const [tab, setTab] = useState('all');
  const { data, send } = useData<any[]>(`/posts?tab=${tab}`);
  return <><h1>الطابور</h1><div className="tabs" role="tablist">{TABS.map(([k, l]) => <button data-see key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{l}</button>)}</div>
    {data && (data.length ? data.map((p) => <Post key={p.id} p={p} send={send} />) : <p className="empty">ماكو منشورات هنا. جهّز منشور من الاستوديو بعد ما تختار الهوك.</p>)}</>;
}
function Post({ p, send }: { p: any; send: ReturnType<typeof useData>['send'] }) {
  const { say, busy, status } = useApp(); const [draft, setDraft] = useDraft<{ from: number; body: string; title: string }>(`post-${p.id}`);
  const { body, title } = draft?.from === p.revision ? draft! : { body: p.body as string, title: (p.title ?? '') as string };
  const setBody = (b: string) => setDraft({ from: p.revision, body: b, title }), setTitle = (t: string) => setDraft({ from: p.revision, body, title: t }); const live = p.status === 'published', fixed = live || status.view;
  const dirty = body !== p.body || title !== (p.title ?? ''); const titled = ['pinterest', 'youtube'].includes(p.platform);
  const save = async () => { const r = await send('PATCH', `/posts/${p.id}`, { body, title: title || null }); if (r?.replaced.length) say(`القاموس بدّل: ${r.replaced.map((h: any) => `«${h.found}» بـ «${h.replacement}»`).join('، ')}. اقرأ الجملة وتأكد.`); };
  return <article className="post"><Phone post={{ ...p, title }} body={body} />
    <div><header><h3>{p.topic}</h3><p>{PLATFORM[p.platform]}، {STATE[p.status]}{p.scheduled_at && p.status === 'scheduled' && ` ${when(p.scheduled_at)}`}</p></header><Track status={p.status} />{titled && <label>العنوان<input value={title} disabled={fixed} onChange={(e) => setTitle(e.target.value)} /></label>}
      <label className="sr" htmlFor={`b${p.id}`}>نص المنشور</label><textarea id={`b${p.id}`} dir="auto" rows={Math.min(10, body.split('\n').length + 2)} value={body} disabled={fixed} onChange={(e) => setBody(e.target.value)} />
      {!dirty && p.hits.map((h: any, i: number) => <p key={i} className="hit">«{h.found}» {h.replacement ? <>بديلها «{h.replacement}». احفظ التبديل حتى تكمل.</> : h.action === 'warn' ? 'انتبه لهاي الكلمة' : 'كلمة ممنوعة، لازم تغيّرها'}</p>)}
      {!!p.stale && !live && <p className="hint">السكربت تغيّر بعد ما انكتب هذا المنشور. راجعه.</p>}
      <div className="tools">
        {dirty ? <button disabled={busy} onClick={save}>احفظ التعديل</button> : <>
          {p.status === 'in_review' && (p.passed ? <><button className="approve" disabled={busy} onClick={() => send('POST', `/posts/${p.id}/approve`)}>موافق</button><SlideApprove disabled={busy} onDone={() => send('POST', `/posts/${p.id}/approve`)} /></> : p.hits.some((h: any) => h.replacement) && <button disabled={busy} onClick={save}>طبّق البدائل</button>)}
          {p.status === 'approved' && <><button disabled={busy} onClick={() => send('POST', `/posts/${p.id}/schedule`, { mode: 'now' })}>انشر هسه</button><button className="quiet" disabled={busy} onClick={() => send('POST', `/posts/${p.id}/schedule`, { mode: 'next_slot' })}>أقرب موعد فارغ</button>
            <form className="when" onSubmit={(e) => { const at = form(e).at!; send('POST', `/posts/${p.id}/schedule`, { mode: 'fixed', at: new Date(`${at}:00+03:00`).toISOString() }); }}><input type="datetime-local" name="at" required aria-label="وقت النشر بتوقيت بغداد" /><button className="quiet" disabled={busy}>جدول</button></form></>}
          {p.status === 'scheduled' && <><button className="quiet" onClick={() => navigator.clipboard.writeText([title, body].filter(Boolean).join('\n\n')).then(() => say('انسخ النص. الصقه بالتطبيق وانشر الفيديو.'), () => say('ما گدرت أنسخ. حدد النص وانسخه بيدك.'))}>انسخ النص</button>
            <form className="when" onSubmit={(e) => send('POST', `/posts/${p.id}/published`, form(e))}><input name="permalink" type="url" dir="ltr" required placeholder="رابط المنشور بعد النشر" aria-label="رابط المنشور" /><button disabled={busy}>نشرته</button></form><button className="link" disabled={busy} onClick={() => send('POST', `/posts/${p.id}/unschedule`)}>ألغِ الجدولة</button></>}</>}
        {live ? <a className="link" href={p.permalink} target="_blank" rel="noreferrer">افتح المنشور</a> : <Sure ask="أكيد؟ احذف المنشور" disabled={busy} onYes={() => send('DELETE', `/posts/${p.id}`)} />}</div></div></article>;
}

export function Growth() {
  const { status, busy } = useApp(); const { data, send } = useData<any[]>('/growth');
  return <><h1>النمو</h1><p className="lead">سجّل عدد المتابعين كل يوم. هذا التاريخ ما ينجمع بأثر رجعي.</p>
    <form className="inline" onSubmit={async (e) => { const f = e.currentTarget; const b = form(e); if (await send('POST', '/growth', { channel_id: +b.channel_id!, followers: +b.followers! })) f.reset(); }}>
      <label>الحساب<select name="channel_id">{status.channels.map((c) => <option key={c.id} value={c.id}>{PLATFORM[c.platform]} @{c.handle}</option>)}</select></label><label>المتابعين اليوم<input name="followers" type="number" min={0} required /></label><button disabled={busy}>سجّل</button></form>
    {data?.length ? <table><thead><tr><th>اليوم</th><th>الحساب</th><th>المتابعين</th><th>الصافي</th></tr></thead><tbody>{data.map((r) => <tr key={r.day + r.channel_id}><td>{r.day}</td><td>{PLATFORM[r.platform]}</td><td>{r.followers}</td>
      <td>{r.net === null ? 'أول تسجيل' : <><bdi dir="ltr">{r.net > 0 ? `+${r.net}` : r.net}</bdi>{r.days_covered > 1 && ` خلال ${r.days_covered} أيام`}</>}</td></tr>)}</tbody></table> : data && <p className="empty">ماكو تسجيلات بعد. افتح حسابك وسجّل رقم اليوم.</p>}</>;
}

const ACTION: Record<string, string> = { replace: 'بدّلها', block: 'امنعها', warn: 'نبّهني' };
export function Lexicon() {
  const { busy, act } = useApp(); const { data, send } = useData<any[]>('/lexicon'); const [action, setAction] = useState('replace'); const [out, setOut] = useState<any>();
  return <><h1>القاموس</h1><p className="lead">كل منشور ينفحص على هاي القواعد قبل الموافقة وقبل النشر.</p>
    <form className="inline" onSubmit={async (e) => { const f = e.currentTarget; const b = form(e); if (await send('POST', '/lexicon', { pattern: b.pattern, action, match_mode: b.prefixes ? 'word_with_prefixes' : 'word', replacement: action === 'replace' ? b.replacement : null })) f.reset(); }}>
      <label>الكلمة<input name="pattern" required /></label><label>الإجراء<select value={action} onChange={(e) => setAction(e.target.value)}>{Object.entries(ACTION).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
      {action === 'replace' && <label>البديل<input name="replacement" required /></label>}<label className="check"><input type="checkbox" name="prefixes" defaultChecked /> ويّا الـ، و، ب، ل</label><button disabled={busy}>ضيف القاعدة</button></form>
    {data?.length ? <table><thead><tr><th>الكلمة</th><th>الإجراء</th><th>البديل</th><th /></tr></thead><tbody>{data.map((r) => <tr key={r.id}><td>{r.pattern}</td><td>{ACTION[r.action]}</td><td>{r.replacement}</td><td><button className="link" disabled={busy} onClick={() => send('DELETE', `/lexicon/${r.id}`)}>احذف</button></td></tr>)}</tbody></table> : data && <p className="empty">القاموس فارغ. ضيف أول كلمة ما تريدها تطلع بمنشوراتك.</p>}
    <h2>جرّب نص</h2><form onSubmit={(e) => { const text = form(e).text!; act(async () => setOut(await api('POST', '/lexicon/test', { text }))); }}><label className="sr" htmlFor="try">النص</label><textarea id="try" name="text" rows={3} required /><div className="tools"><button disabled={busy}>افحص</button></div></form>
    {out && <div className="out"><p dir="auto">{out.text}</p><p className="hint">{out.replaced.length ? `تبدّلت ${out.replaced.map((h: any) => `«${h.found}»`).join('، ')}. ` : 'ما تبدّل شي. '}{out.passed ? 'النص ينجح بالفحص.' : `بعده بيه: ${out.remaining.map((h: any) => `«${h.found}»`).join('، ')}.`}</p></div>}</>;
}

const PROMPT: Record<string, string> = { hooks: 'الهوكات', script: 'السكربت', refresh: 'تحديث الكارت', caption: 'نص المنشور', angle: 'الزوايا الجديدة', rewrite: 'اكتبها بأسلوبي' };
export function Settings() {
  const { status, busy } = useApp(); const slots = useData<any[]>('/slots'), prompts = useData<any[]>('/prompts'); const [open, setOpen] = useState<number>();
  const name = (id: number) => { const c = status.channels.find((x) => x.id === id); return c ? PLATFORM[c.platform] : ''; }; const cur = prompts.data?.find((p) => p.id === open);
  return <><h1>الإعدادات</h1>
    <h2>الحسابات</h2><ul className="chips">{status.channels.map((c) => <li key={c.id}>{PLATFORM[c.platform]} <bdi>@{c.handle}</bdi></li>)}</ul>
    <form className="inline" onSubmit={async (e) => { const f = e.currentTarget; if (await slots.send('POST', '/channels', form(e))) f.reset(); }}><label>المنصة<select name="platform">{Object.entries(PLATFORM).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label><label>اسم الحساب<input name="handle" dir="ltr" required /></label><button disabled={busy}>ضيف الحساب</button></form>
    <h2>مواعيد النشر</h2>{slots.data && slots.data.length > 0 && <ul className="chips">{slots.data.map((s) => <li key={s.id}>{name(s.channel_id)}، {DAYS[s.weekday]} <bdi>{s.local_time}</bdi> <button className="link" onClick={() => slots.send('DELETE', `/slots/${s.id}`)}>احذف</button></li>)}</ul>}
    <form className="inline" onSubmit={(e) => { const b = form(e); slots.send('POST', '/slots', { channel_id: +b.channel_id!, weekday: +b.weekday!, local_time: b.local_time }); }}><label>الحساب<select name="channel_id">{status.channels.map((c) => <option key={c.id} value={c.id}>{PLATFORM[c.platform]}</option>)}</select></label><label>اليوم<select name="weekday">{DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}</select></label><label>الساعة بتوقيت بغداد<input type="time" name="local_time" required /></label><button disabled={busy}>ضيف الموعد</button></form>
    <h2>تعليمات Claude</h2><div className="tabs">{prompts.data?.map((p) => <button key={p.id} aria-pressed={open === p.id} onClick={() => setOpen(p.id)}>{PROMPT[p.key]}</button>)}</div>
    {cur && <form key={`${cur.id}-${cur.active_version_id}`} onSubmit={(e) => prompts.send('POST', `/prompts/${cur.id}/versions`, form(e))}><label>النص الحالي<textarea name="body" rows={12} required defaultValue={cur.versions.find((v: any) => v.id === cur.active_version_id)?.body} /></label><label>شنو غيّرت؟<input name="note" /></label><div className="tools"><button disabled={busy}>احفظ نسخة جديدة</button></div>
      <ul className="rows">{cur.versions.map((v: any) => <li key={v.id} className="ver">نسخة {v.version} {v.note && `، ${v.note}`} {v.id === cur.active_version_id ? <b>الشغّالة</b> : <button type="button" className="link" disabled={busy} onClick={() => prompts.send('POST', `/prompts/${cur.id}/activate`, { version_id: v.id })}>ارجع لهاي النسخة</button>}</li>)}</ul></form>}</>;
}
