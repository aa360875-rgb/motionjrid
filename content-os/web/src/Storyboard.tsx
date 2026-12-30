import { useState } from 'react';
import { Icon, type IconName } from './icons.tsx';

type C = { id: number; kind: string; spoken: string; on_screen: string | null; visuals: { type: string; cue: string }[] };
const NAME: Record<string, string> = { broll: 'B-roll', screen: 'تسجيل شاشة', motion: 'موشن', talking_head: 'علي بالكادر' };

/** The script as a strip of shots, right to left. Widths follow estimated speaking time. */
export function Storyboard({ cards }: { cards: C[] }) {
  const [wpm, setWpm] = useState(() => Number(localStorage.getItem('wpm')) || 150);
  const timed = cards.map((c) => ({ ...c, sec: Math.max(1, (c.spoken.split(/\s+/).length / wpm) * 60) }));
  const total = Math.round(timed.reduce((n, c) => n + c.sec, 0)); let t = 0;
  return <>
    <div className="sb-bar"><p><strong>{total}</strong> ثانية تقريباً{total > 60 && '، أطول من دقيقة'}</p>
      <label>سرعة حچيك (كلمة بالدقيقة)<input type="number" min={60} max={300} value={wpm} onChange={(e) => { const n = Number(e.target.value); setWpm(n || 150); if (n >= 60 && n <= 300) localStorage.setItem('wpm', String(n)); }} /></label></div>
    <ol className="sb" tabIndex={0} aria-label="شريط اللقطات">{timed.map((c) => { const start = t; t += c.sec; const shots = c.visuals.length ? c.visuals : [{ type: 'talking_head', cue: 'بلا لقطة محددة' }];
      return <li key={c.id} style={{ width: Math.max(150 * shots.length, c.sec * 34) }}><div className="shots">{shots.map((v, i) => <div key={i} className={`shot ${v.type}`}><Icon name={v.type as IconName} size={44} />{i === 0 && c.on_screen && <em>{c.on_screen}</em>}<b>{NAME[v.type]}</b><span>{v.cue}</span></div>)}</div>
        <div className="sb-line"><bdi>{Math.floor(start / 60)}:{String(Math.round(start % 60)).padStart(2, '0')}</bdi></div><p>{c.spoken}</p></li>; })}</ol></>;
}
