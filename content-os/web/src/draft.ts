import { useState } from 'react';

/** Unsaved writing. It outlives a screen change, and in the hosted version also an update of the page. */
export const drafts: Record<string, unknown> = {};
export function useDraft<T>(key: string): [T | undefined, (v: T | undefined) => void] {
  const [, redraw] = useState(0);
  return [drafts[key] as T | undefined, (v) => { if (v === undefined) delete drafts[key]; else drafts[key] = v; redraw((n) => n + 1); }];
}
