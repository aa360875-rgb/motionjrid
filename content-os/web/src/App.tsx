import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from './api.ts';
import { BOX, DOT, STROKES } from './logo.ts';
import { Growth, Lexicon, Queue, Radar, Settings, Topics } from './screens.tsx';
import { Studio } from './Studio.tsx';

export type Status = { ai: boolean; channels: { id: number; platform: string; handle: string }[] };
type Ctx = { status: Status; act: <T>(work: () => Promise<T>) => Promise<T | undefined>; say: (m: string) => void; go: (screen: string, topic?: number) => void; busy: boolean };
const AppContext = createContext<Ctx>(null!);
export const useApp = () => useContext(AppContext);

const NAV: [string, string][] = [['radar', 'الرادار'], ['topics', 'بنك المواضيع'], ['studio', 'الاستوديو'], ['queue', 'الطابور'], ['growth', 'النمو'], ['lexicon', 'القاموس'], ['settings', 'الإعدادات']];
const fromHash = () => { const [screen, topic] = location.hash.slice(1).split('/'); return { screen: NAV.some(([k]) => k === screen) ? screen! : 'topics', topic: topic ? Number(topic) : undefined }; };

export function App() {
  const [route, setRoute] = useState(fromHash);
  const [status, setStatus] = useState<Status>();
  const [next, setNext] = useState<{ screen: string; text: string; topic?: number }>();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(0);
  const refresh = useCallback(async () => { try { setStatus(await api('GET', '/status')); setNext(await api('GET', '/next')); } catch (e) { setNote((e as Error).message); } }, []);
  useEffect(() => { refresh(); const f = () => setRoute(fromHash()); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, [refresh]);
  const go = (screen: string, topic?: number) => { location.hash = topic ? `${screen}/${topic}` : screen; };
  const act: Ctx['act'] = useCallback(async (work) => {
    setBusy((n) => n + 1); setNote('');
    try { const r = await work(); await refresh(); return r; } catch (e) { setNote((e as Error).message); return undefined; } finally { setBusy((n) => n - 1); }
  }, [refresh]);

  if (!status) return <p className="boot">{note || 'لحظة...'}</p>;
  const Screen = { radar: Radar, topics: Topics, queue: Queue, growth: Growth, lexicon: Lexicon, settings: Settings }[route.screen];
  return (
    <AppContext.Provider value={{ status, act, say: setNote, go, busy: busy > 0 }}>
      <Rail current={route.screen} next={next?.screen} go={go} />
      <main aria-busy={busy > 0}>
        {next && <button className="next" onClick={() => go(next.screen, next.topic)}><span>الخطوة الجاية</span> {next.text}</button>}
        {Screen ? <Screen /> : <Studio key={route.topic} topicId={route.topic} />}
      </main>
      <div className="note" role="status" hidden={!note}>{note}<button onClick={() => setNote('')}>تمام</button></div>
    </AppContext.Provider>
  );
}

/** The dot of the "i" is the only lime in the layout; its trace runs to the screen that holds the next step. */
function Rail({ current, next, go }: { current: string; next?: string; go: Ctx['go'] }) {
  const rail = useRef<HTMLElement>(null), dot = useRef<SVGCircleElement>(null);
  const [trace, setTrace] = useState<{ d: string; x: number; y: number }>();
  useLayoutEffect(() => {
    const draw = () => {
      const item = rail.current?.querySelector(`[data-key="${next}"]`);
      if (!item || !dot.current || innerWidth <= 860) return setTrace(undefined);
      const r = rail.current!.getBoundingClientRect(), a = dot.current.getBoundingClientRect(), b = item.getBoundingClientRect();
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
      {trace && <svg className="trace" key={trace.d} aria-hidden="true"><path d={trace.d} pathLength={1} /><circle cx={trace.x} cy={trace.y} r={4.5} /></svg>}
      <ul>{NAV.map(([k, label]) => <li key={k}><button data-key={k} className={next === k ? 'is-next' : ''} aria-current={current === k ? 'page' : undefined} onClick={() => go(k)}>{label}</button></li>)}</ul>
    </nav>
  );
}
