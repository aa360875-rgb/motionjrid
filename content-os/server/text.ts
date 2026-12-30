/** Normalised Arabic text plus, for each kept character, its index in the original. */
export function normalize(text: string): { norm: string; map: number[] } {
  let norm = '';
  const map: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (/[\u0640\u064B-\u065F\u0670]/.test(c)) continue; // tatweel and tashkeel
    const low = c.toLowerCase();
    norm += /[أإآٱ]/.test(c) ? 'ا' : low.length === 1 ? low : c;
    map.push(i);
  }
  return { norm, map };
}
