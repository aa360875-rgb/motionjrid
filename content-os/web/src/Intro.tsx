import { useEffect, useState } from 'react';
import { BOX, DOT, STROKES } from './logo.ts';

const KEY = 'intro-day';
/** Once a day: the wordmark routes itself like a board trace, then the dot lights. Any click or key skips it. */
export function Intro() {
  const [on, setOn] = useState(() => localStorage.getItem(KEY) !== new Date().toDateString() && !matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    if (!on) return;
    localStorage.setItem(KEY, new Date().toDateString());
    const end = () => setOn(false); const t = setTimeout(end, 1450);
    addEventListener('keydown', end); return () => { clearTimeout(t); removeEventListener('keydown', end); };
  }, [on]);
  if (!on) return null;
  return <div className="intro" onClick={() => setOn(false)} aria-hidden="true"><svg viewBox={BOX}>
    {STROKES.split(/(?=M)/).map((d, i) => <path key={i} d={d} pathLength={1} style={{ animationDelay: `${i * 55}ms` }} />)}
    <circle cx={DOT.cx} cy={DOT.cy} r={DOT.r} strokeWidth={DOT.ring} /></svg></div>;
}
