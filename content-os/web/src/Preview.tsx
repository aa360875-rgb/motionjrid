import { useRef, useState } from 'react';
import { Cover, coverOf } from './cover.tsx';
import { Icon } from './icons.tsx';

/** How the post will roughly sit inside the app. Zones are approximate: platforms move their buttons. */
export function Phone({ post, body }: { post: any; body: string }) {
  const [zones, setZones] = useState(false);
  const text = ['threads', 'x'].includes(post.platform);
  return <figure className="phone-wrap"><div className={`phone ${text ? 'text' : ''}`} dir="ltr">
    {text ? <div className="text-post"><b>{post.handle}</b><p dir="auto">{body}</p><div><Icon name="heart" /><Icon name="comment" /><Icon name="share" /></div></div> : <>
      <Cover spec={coverOf({ id: post.topic_id, title: post.topic, cover: post.cover })} width={232} />
      <div className="ui"><div className="side"><Icon name="heart" size={22} /><Icon name="comment" size={22} />{post.platform !== 'youtube' && <Icon name="save" size={22} />}<Icon name="share" size={22} /></div>
        <div className="cap"><b>@{post.handle}</b><p dir="auto">{post.title || body}</p></div></div>
      {zones && <div className="zones" aria-hidden="true"><i /><i /><i /></div>}</>}
  </div>{!text && <figcaption><button data-see className="link" aria-pressed={zones} onClick={() => setZones(!zones)}>{zones ? 'أخفِ المناطق المغطاة' : 'شوف المناطق المغطاة'}</button>{zones && <small>مناطق تقريبية</small>}</figcaption>}</figure>;
}

const STEPS = [['in_review', 'مراجعة'], ['approved', 'موافقة'], ['scheduled', 'جدولة'], ['published', 'نشر']];
/** The signal advances one pad when the post does. */
export function Track({ status }: { status: string }) {
  const at = Math.max(0, STEPS.findIndex(([k]) => k === (status === 'publishing' ? 'scheduled' : status)));
  return <ol className="track" style={{ '--at': at / 3 } as React.CSSProperties}>{STEPS.map(([k, l], i) => <li key={k} className={i <= at ? 'on' : ''} aria-current={i === at ? 'step' : undefined}><i />{l}</li>)}</ol>;
}

/** Touch control: drag the pad along its trace to approve. The normal button stays for mouse and keyboard. */
export function SlideApprove({ onDone, disabled }: { onDone: () => void; disabled: boolean }) {
  const box = useRef<HTMLDivElement>(null); const from = useRef<number | null>(null); const [x, setX] = useState(0);
  const max = () => box.current!.clientWidth - 56;
  const end = () => { if (from.current === null) return; from.current = null; if (x > max() * 0.85) onDone(); setX(0); };
  return <div ref={box} className="slide" aria-hidden="true"><span>اسحب للموافقة</span>
    <i style={{ transform: `translateX(${-x}px)`, transition: from.current === null ? 'transform .2s' : 'none' }}
      onPointerDown={(e) => { if (disabled) return; from.current = e.clientX; e.currentTarget.setPointerCapture(e.pointerId); }}
      onPointerMove={(e) => { if (from.current !== null) setX(Math.min(max(), Math.max(0, from.current - e.clientX))); }}
      onPointerUp={end} onPointerCancel={() => { from.current = null; setX(0); }}><Icon name="queue" /></i></div>;
}
