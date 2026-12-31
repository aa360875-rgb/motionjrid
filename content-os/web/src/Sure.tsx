import { useEffect, useState } from 'react';

/** Deleting takes a second press on the same button, which then says exactly what goes. */
export function Sure({ label = 'احذف', ask, disabled, onYes }: { label?: string; ask: string; disabled?: boolean; onYes: () => void }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => { if (!armed) return; const t = setTimeout(() => setArmed(false), 4000); return () => clearTimeout(t); }, [armed]);
  return <button type="button" className={armed ? 'link sure' : 'link'} disabled={disabled} onBlur={() => setArmed(false)} onClick={() => { if (armed) onYes(); setArmed(!armed); }}>{armed ? ask : label}</button>;
}
