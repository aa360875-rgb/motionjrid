import { useEffect, useRef, useState } from 'react';
import { DOT, STROKES } from './logo.ts';

const BONE = '#EEEAE0', INK = '#0D1B16', LIME = '#C8F135', FIBER = '#8A978F';
const W = 1080, H = 1920;
export const COVERS = ['المسار', 'النقطة', 'القطع', 'الشريحة'];
export const COVER_FONT = "Poppins, Thmanyah, 'IBM Plex Sans Arabic', sans-serif";
export type CoverSpec = { style: number; text: string };

/** A topic without a chosen cover still gets a stable one, so the shelf varies on its own. */
export function coverOf(t: { id: number; title: string; cover: string | null }): CoverSpec {
  const saved = t.cover ? JSON.parse(t.cover) as CoverSpec : null;
  return { style: saved?.style ?? t.id % 4, text: saved?.text || t.title };
}

function wrap(c: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = [];
  // «الـ» stays on the same line as the word it introduces.
  for (const word of text.trim().replace(/ـ\s+/g, 'ـ\u00A0').split(/[ \t\n]+/)) {
    const joined = lines.length ? `${lines.at(-1)} ${word}` : word;
    if (lines.length && c.measureText(joined).width <= width) lines[lines.length - 1] = joined; else lines.push(word);
  }
  return lines;
}
/** Sets the title as large as its box allows. */
function title(c: CanvasRenderingContext2D, text: string, box: { x: number; y: number; w: number; h: number }, color: string, max: number, bottom = false) {
  c.fillStyle = color; c.direction = 'rtl'; c.textAlign = 'right'; c.textBaseline = 'alphabetic';
  let size = max, lines: string[] = [];
  for (; size > 40; size -= 4) {
    c.font = `700 ${size}px ${COVER_FONT}`;
    lines = wrap(c, text, box.w);
    if (lines.length * size * 1.32 <= box.h && lines.every((l) => c.measureText(l).width <= box.w)) break;
  }
  const lh = size * 1.32, top = bottom ? box.y + box.h - lines.length * lh : box.y;
  lines.forEach((l, i) => c.fillText(l, box.x + box.w, top + lh * i + size));
}
/** Draws the wordmark and returns where its dot landed. */
function mark(c: CanvasRenderingContext2D, right: number, top: number, width: number, ink: string, dot: string) {
  const k = width / 591;
  c.save(); c.translate(right - width, top); c.scale(k, k); c.translate(-344, -268);
  c.strokeStyle = ink; c.lineWidth = 12.6; c.lineCap = c.lineJoin = 'round'; c.stroke(new Path2D(STROKES));
  c.beginPath(); c.arc(DOT.cx, DOT.cy, DOT.r, 0, 7); c.fillStyle = dot; c.fill(); c.lineWidth = DOT.ring; c.stroke();
  c.restore();
  return { x: right - width + (DOT.cx - 344) * k, y: top + (DOT.cy - DOT.r - DOT.ring / 2 - 268) * k };
}
const line = (c: CanvasRenderingContext2D, d: string, color: string, width: number) => {
  c.strokeStyle = color; c.lineWidth = width; c.lineCap = c.lineJoin = 'round'; c.stroke(new Path2D(d));
};

/** Titles stay between y 240 and 1680, which survives the profile grid's crop, and lower ones end by x 900, clear of the app's buttons. */
export function drawCover(c: CanvasRenderingContext2D, spec: CoverSpec, accent: string) {
  if (spec.style === 0) {
    c.fillStyle = INK; c.fillRect(0, 0, W, H);
    const d = mark(c, 990, 390, 640, BONE, accent);
    line(c, `M${d.x} ${d.y}V${d.y - 34}L${d.x - 50} ${d.y - 84}H150L100 ${d.y - 34}V820L170 890H846`, accent, 11);
    c.beginPath(); c.arc(876, 890, 24, 0, 7); c.fillStyle = INK; c.fill(); c.lineWidth = 11; c.stroke();
    title(c, spec.text, { x: 100, y: 970, w: 800, h: 700 }, BONE, 170);
  } else if (spec.style === 1) {
    c.fillStyle = BONE; c.fillRect(0, 0, W, H);
    c.beginPath(); c.arc(170, 1600, 390, 0, 7); c.fillStyle = accent; c.fill(); c.strokeStyle = INK; c.lineWidth = 92; c.stroke();
    title(c, spec.text, { x: 90, y: 260, w: 900, h: 830 }, INK, 190);
    mark(c, 990, 1560, 300, INK, BONE);
  } else if (spec.style === 2) {
    c.fillStyle = BONE; c.fillRect(0, 0, W, H);
    c.fillStyle = INK; c.fill(new Path2D(`M0 1010H400L620 790H${W}V${H}H0Z`));
    mark(c, 990, 390, 780, INK, accent);
    title(c, spec.text, { x: 80, y: 1060, w: 820, h: 610 }, BONE, 165, true);
  } else {
    c.fillStyle = FIBER; c.fillRect(0, 0, W, H);
    for (let y = 520; y <= 1320; y += 100) line(c, `M0 ${y}H60L90 ${y + 30}H150M${W} ${y}H1020L990 ${y + 30}H930`, INK, 15);
    c.fillStyle = INK; c.fill(new Path2D('M190 420H890L950 480V1360L890 1420H190L130 1360V480Z'));
    c.beginPath(); c.arc(222, 512, 30, 0, 7); c.fillStyle = accent; c.fill();
    title(c, spec.text, { x: 200, y: 600, w: 680, h: 750 }, BONE, 150);
    mark(c, 950, 1500, 340, INK, FIBER);
  }
}

/** Each family loads alone: a missing local Thmanyah rejects, and that must not stop the bundled fonts. */
const ready = (text: string) => Promise.allSettled(['Thmanyah', "'IBM Plex Sans Arabic'", 'Poppins'].map((f) => document.fonts.load(`700 40px ${f}`, `${text} Aa`)));

/** On-screen covers keep the dot gray: inside the app, lime belongs to the next step alone. */
export function Cover({ spec, width, live = false }: { spec: CoverSpec; width: number; live?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    let on = true;
    ready(spec.text).then(() => {
      const el = ref.current; if (!on || !el) return;
      const px = Math.round(width * Math.max(2, devicePixelRatio)); el.width = px; el.height = Math.round((px * 16) / 9);
      const c = el.getContext('2d')!; c.scale(px / W, px / W); drawCover(c, spec, live ? LIME : FIBER); setShown(true);
    });
    return () => { on = false; };
  }, [spec.style, spec.text, width, live]);
  return <canvas ref={ref} className="cover" style={{ aspectRatio: '9/16', opacity: shown ? 1 : 0 }} role="img" aria-label={`غلاف: ${spec.text}`} />;
}

export async function downloadCover(spec: CoverSpec) {
  await ready(spec.text);
  const el = document.createElement('canvas'); el.width = W; el.height = H;
  drawCover(el.getContext('2d')!, spec, LIME);
  const blob = await new Promise<Blob | null>((r) => el.toBlob(r, 'image/png'));
  if (!blob) throw new Error('ما گدرت أطلع الصورة.');
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
  a.download = `${spec.text.replace(/[\\/:*?"<>|]/g, '').slice(0, 60)}.png`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
