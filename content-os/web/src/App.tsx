import { createContext, createElement, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api } from './api.ts';
import { Icon, type IconName } from './icons.tsx';
import { Intro } from './Intro.tsx';
import { BOX, DOT, STROKES } from './logo.ts';
import { Palette } from './Palette.tsx';
import { Growth, Lexicon, Queue, Radar, Settings, Topics } from './screens.tsx';
import { Studio } from './Studio.tsx';
import { Today } from './Today.tsx';
import { HOSTED, onOutsideChange } from './transport.ts';

export type Status = { ai: boolean; feeds: boolean; search: boolean; /** Shared with someone who may only look. */ view?: boolean; channels: { id: number; platform: string; handle: string }[] };
type Next = { screen: string; text: string; topic?: number; cover?: number };
type Ctx = { status: Status; next?: Next; /** `loading` marks a screen filling itself, which must not wipe a message the creator has not read. */
  act: <T>(work: () => Promise<T>, loading?: boolean) => Promise<T | undefined>; say: (m: string) => void; go: (screen: string, topic?: number) => void; busy: boolean };
const AppContext = createContext<Ctx>(null!);
export const useApp = () => useContext(AppContext);

const NAV: [IconName, string][] = [['today', 'اليوم'], ['radar', 'الرادار'], ['topics', 'بنك المواضيع'], ['studio', 'الاستوديو'], ['queue', 'الطابور'], ['growth', 'النمو'], ['lexicon', 'القاموس'], ['setup', 'الإعدادات']];
const fromHash = () => { const [screen, topic] = location.hash.slice(1).split('-'); return { screen: NAV.some(([k]) => k === screen) ? screen! : 'today', topic: topic ? Number(topic) : undefined }; };

export function App() {
  const [route, setRoute] = useState(fromHash);
  const [status, setStatus] = useState<Status>();
  const [next, setNext] = useState<Next>();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(0);
  const [find, setFind] = useState(false);
  const [night, setNight] = useState(() => { const kept = localStorage.getItem('theme'), host = document.documentElement.dataset.theme; return kept ? kept === 'dark' : host === 'dark'; });
  const [slow, setSlow] = useState(false); const [fresh, setFresh] = useState(0);
  useLayoutEffect(() => { document.documentElement.dataset.theme = night ? 'dark' : 'light'; }, [night]);
  const flip = () => { localStorage.setItem('theme', night ? 'light' : 'dark'); setNight(!night); };
  useEffect(() => { const f = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.code === 'KeyK') { e.preventDefault(); setFind(true); } }; addEventListener('keydown', f); return () => removeEventListener('keydown', f); }, []);
  const refresh = useCallback(async () => { try { setStatus(await api('GET', '/status')); setNext(await api('GET', '/next')); } catch (e) { setNote((e as Error).message); } }, []);
  useEffect(() => { refresh(); const f = () => setRoute(fromHash()); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, [refresh]);
  useLayoutEffect(() => { scrollTo(0, 0); }, [route.screen, route.topic]);
  // Styles hide every control inside main except those marked data-see, so a new button stays hidden from viewers until it is marked.
  useLayoutEffect(() => { document.documentElement.toggleAttribute('data-view', !!status?.view); }, [status?.view]);
  useEffect(() => { const t = setTimeout(() => setSlow(true), 10_000); return () => clearTimeout(t); }, []);
  // Another device saved something: show it, unless that would take a field away from under the writer's hands.
  useEffect(() => onOutsideChange(() => {
    refresh();
    if (document.querySelector('dialog[open]') || document.activeElement?.matches('input,textarea,select')) setNote('أكو تحديث من جهاز ثاني. يطلع بس تبدّل الصفحة.');
    else setFresh((n) => n + 1);
  }), [refresh]);
  const go = useCallback((screen: string, topic?: number) => { location.hash = topic ? `${screen}-${topic}` : screen; }, []);
  const pages = useMemo(() => NAV.map(([k, label]) => ({ icon: k, label, hint: 'صفحة', run: () => go(k) })), [go]);
  const act: Ctx['act'] = useCallback(async (work, loading) => {
    setBusy((n) => n + 1); if (!loading) setNote('');
    try { const r = await work(); await refresh(); return r; } catch (e) { setNote((e as Error).message); return undefined; } finally { setBusy((n) => n - 1); }
  }, [refresh]);

  if (!status) return <p className="boot">{note || (slow ? 'ياخذ وقت أكثر من العادة. تأكد من الإنترنت وخلي الصفحة مفتوحة.' : 'لحظة...')}</p>;
  const Screen = { today: Today, radar: Radar, topics: Topics, queue: Queue, growth: Growth, lexicon: Lexicon, setup: Settings }[route.screen];
  return (
    <AppContext.Provider value={{ status, next, act, say: setNote, go, busy: busy > 0 }}>
      <Intro />
      <Rail view={status.view} current={route.screen} next={next?.screen} go={go} night={night} onNight={flip} onFind={() => setFind(true)} />
      <main aria-busy={busy > 0}>
        {status.view && <p className="viewing">أنت تشوف الخطة للعرض فقط.</p>}
        {next && route.screen !== 'today' && !status.view && <button className="next" onClick={() => go(next.screen, next.topic)}><span>الخطوة الجاية</span> {next.text}</button>}
        {Screen ? <Screen key={fresh} /> : <Studio key={`${route.topic}-${fresh}`} topicId={route.topic} />}
      </main>
      <Dock current={route.screen} next={next?.screen} go={go} />
      {find && <Palette pages={pages} go={go} onClose={() => setFind(false)} />}
      <div className="note" role="status" hidden={!note}>{note}<button onClick={() => setNote('')}>تمام</button></div>
    </AppContext.Provider>
  );
}

/** The dot of the "i" is the only lime in the layout; its trace runs to the screen that holds the next step. */
function Rail({ view, current, next, go, night, onNight, onFind }: { view?: boolean; current: string; next?: string; go: Ctx['go']; night: boolean; onNight: () => void; onFind: () => void }) {
  const rail = useRef<HTMLElement>(null), dot = useRef<SVGCircleElement>(null);
  const [trace, setTrace] = useState<{ d: string; x: number; y: number }>();
  useLayoutEffect(() => {
    const draw = () => {
      const item = rail.current?.querySelector(`[data-key="${next}"]`);
      if (!item || !dot.current || innerWidth <= 860) return setTrace(undefined);
      const box = rail.current!.getBoundingClientRect(), r = { left: box.left, top: box.top - rail.current!.scrollTop }, a = dot.current.getBoundingClientRect(), b = item.getBoundingClientRect();
      const x = a.left + a.width / 2 - r.left, y = a.top - r.top, edge = 14, ty = b.top + b.height / 2 - r.top, end = b.left - r.left + 16;
      setTrace({ d: `M${x} ${y}V${y - 6}L${x - 10} ${y - 16}H${edge + 12}L${edge} ${y - 4}V${ty - (end - edge)}L${end} ${ty}`, x: end, y: ty });
    };
    draw(); document.fonts?.ready.then(draw); addEventListener('resize', draw); return () => removeEventListener('resize', draw);
  }, [next]);
  return (
    <nav ref={rail} className="rail" aria-label="الأقسام">
      <svg className="logo" viewBox={BOX} role="img" aria-label="ali tech">
        <path d={STROKES} /><circle ref={dot} cx={DOT.cx} cy={DOT.cy} r={DOT.r} strokeWidth={DOT.ring} />
      </svg>
      {trace && <svg className="trace" key={trace.d} aria-hidden="true"><path className="case" d={trace.d} pathLength={1} /><path d={trace.d} pathLength={1} /><circle cx={trace.x} cy={trace.y} r={4.5} /></svg>}
      <ul>{NAV.map(([k, label]) => <li key={k}><button data-key={k} className={next === k ? 'is-next' : ''} aria-current={current === k ? 'page' : undefined} onClick={() => go(k)}><Icon name={k} />{label}</button></li>)}</ul>
      <div className="rail-tools"><button onClick={onFind}><Icon name="search" /><span>بحث</span><kbd dir="ltr">Ctrl K</kbd></button>
        <button onClick={onNight} aria-pressed={night} aria-label="الوضع الليلي"><Icon name={night ? 'sun' : 'moon'} /><span>{night ? 'نهاري' : 'ليلي'}</span></button>
        {HOSTED && !view && createElement('claude-share')}</div>
    </nav>
  );
}

/** Phones get a thumb-height bar; the less used screens sit behind "more". */
const DOCK: IconName[] = ['today', 'topics', 'studio', 'queue'];
function Dock({ current, next, go }: { current: string; next?: string; go: Ctx['go'] }) {
  const [open, setOpen] = useState(false);
  const item = ([k, label]: [IconName, string]) => <button key={k} className={next === k ? 'is-next' : ''} aria-current={current === k ? 'page' : undefined} onClick={() => { setOpen(false); go(k); }}><Icon name={k} size={22} />{label}</button>;
  const rest = NAV.filter(([k]) => !DOCK.includes(k));
  return <nav className="dock" aria-label="تنقل الموبايل" onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}>
    {open && <div className="dock-more">{rest.map(item)}</div>}
    <div>{NAV.filter(([k]) => DOCK.includes(k)).map(item)}<button aria-expanded={open} aria-current={rest.some(([k]) => k === current) ? 'page' : undefined} onClick={() => setOpen(!open)}><Icon name="more" size={22} />المزيد</button></div></nav>;
}
