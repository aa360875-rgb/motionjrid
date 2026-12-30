import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api.ts';
import { Icon, type IconName } from './icons.tsx';

type Item = { icon: IconName; label: string; hint: string; run: () => void };
const plain = (s: string) => s.toLowerCase().replace(/[\u064B-\u065F\u0670\u0640]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه');

export function Palette({ pages, onClose, go }: { pages: Item[]; onClose: () => void; go: (s: string, t?: number) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [q, setQ] = useState(''), [at, setAt] = useState(0), [topics, setTopics] = useState<any[]>([]);
  useEffect(() => { dialog.current!.showModal(); api('GET', '/topics').then(setTopics, () => {}); }, []);
  const items = useMemo(() => [...pages, ...topics.map((t): Item => ({ icon: 'studio', label: t.title, hint: 'موضوع', run: () => t.status === 'future_idea' ? go('topics') : go('studio', t.id) }))]
    .filter((i) => plain(q).split(/\s+/).every((w) => plain(i.label).includes(w))).slice(0, 12), [q, pages, topics, go]);
  const pick = (i?: Item) => { if (i) { onClose(); i.run(); } };
  return <dialog ref={dialog} className="palette" onClose={onClose} onClick={(e) => e.target === dialog.current && onClose()} aria-label="بحث سريع">
    <div className="palette-box"><label><Icon name="search" /><input autoFocus value={q} placeholder="دوّر على صفحة أو موضوع" aria-label="بحث" role="combobox" aria-expanded aria-controls="found" aria-activedescendant={`f${at}`}
      onChange={(e) => { setQ(e.target.value); setAt(0); }}
      onKeyDown={(e) => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setAt((at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % (items.length || 1)); } if (e.key === 'Enter') { e.preventDefault(); pick(items[at]); } }} /></label>
      <ul id="found" role="listbox">{items.map((i, n) => <li key={i.hint + i.label + n} id={`f${n}`} role="option" aria-selected={n === at} onMouseMove={() => setAt(n)} onClick={() => pick(i)}><Icon name={i.icon} /><span>{i.label}</span><small>{i.hint}</small></li>)}
        {!items.length && <li className="none">ماكو نتيجة بهذا الاسم.</li>}</ul></div></dialog>;
}
