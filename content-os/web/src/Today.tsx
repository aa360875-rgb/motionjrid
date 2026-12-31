import { useCallback, useEffect, useState } from 'react';
import { api, DAYS, PLATFORM } from './api.ts';
import { useApp } from './App.tsx';
import { Cover, coverOf } from './cover.tsx';

const day = (d: Date | string) => new Date(new Date(d).getTime() + 3 * 3600_000).toISOString().slice(0, 10);
const clock = (iso: string) => new Date(new Date(iso).getTime() + 3 * 3600_000).toISOString().slice(11, 16);

export function Today() {
  const { next, act, go } = useApp();
  const [data, setData] = useState<{ topics: any[]; posts: any[] }>();
  const load = useCallback(() => act(async () => setData({ topics: await api('GET', '/topics'), posts: await api('GET', '/posts') }), true), [act]);
  useEffect(() => { load(); }, [load]);
  if (!data || !next) return null;
  const topic = data.topics.find((t) => t.id === next.cover);
  const week = Array.from({ length: 7 }, (_, i) => day(new Date(Date.now() + i * 86400_000)));
  const at = (p: any) => p.published_at ?? p.scheduled_at;
  return <div className="today">
    <section className="today-next">
      <div><p className="lead">الخطوة الجاية</p><h1>{next.text}</h1><button className="big" onClick={() => go(next.screen, next.topic)}>ابدأ هسه</button></div>
      {topic && <div className="today-cover"><Cover spec={coverOf(topic)} width={250} /></div>}
    </section>
    <section aria-label="أسبوعك"><ol className="week">{week.map((d, i) => { const posts = data.posts.filter((p) => at(p) && day(at(p)) === d); return <li key={d} className={posts.length ? 'busy' : ''}>
      <span>{i === 0 ? 'اليوم' : DAYS[new Date(d).getUTCDay()]}</span><i aria-hidden="true" />
      {posts.length ? posts.map((p) => <button data-see key={p.id} className="link" onClick={() => go('queue')}>{PLATFORM[p.platform]} <bdi>{clock(at(p))}</bdi>{p.status === 'published' && '، انتشر'}</button>) : <small>فارغ</small>}</li>; })}</ol></section>
  </div>;
}
