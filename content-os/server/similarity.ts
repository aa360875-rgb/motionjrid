import { normalize } from './text.ts';

/** Not calibrated yet: tune against pairs of real topics. */
export const LIMITS = { duplicate: 0.6, overlap: 0.35 };

const STOP = new Set('في من على الى عن هذا هاي هذه شلون شنو ليش كيف ما لا او مع كل اللي التي الذي هو هي بدون قبل بعد the a an of to in for and or how your is with'.split(' '));
const words = (s: string) => new Set((normalize(s).norm.match(/[\p{L}\p{N}]+/gu) ?? [])
  .filter((w) => !STOP.has(w))
  .map((w) => w.replace(/^(?:[وف]?(?:ال|بال|لل))(?=\p{L}{3})/u, '')).filter((w) => w.length > 1));
const grams = (ws: Set<string>) => new Set([...ws].flatMap((w) => {
  const p = ` ${w} `; return Array.from({ length: p.length - 2 }, (_, i) => p.slice(i, i + 3));
}));
const dice = (a: Set<string>, b: Set<string>) =>
  a.size + b.size === 0 ? 0 : (2 * [...a].filter((x) => b.has(x)).length) / (a.size + b.size);

type Topic = { title: string; angle: string };
export function similarity(a: Topic, b: Topic): number {
  const [ta, tb] = [words(a.title), words(b.title)];
  const [fa, fb] = [words(`${a.title} ${a.angle}`), words(`${b.title} ${b.angle}`)];
  const score = (x: Set<string>, y: Set<string>) => (dice(x, y) + dice(grams(x), grams(y))) / 2;
  return Math.max(score(ta, tb), score(fa, fb));
}
export const verdict = (s: number) => (s >= LIMITS.duplicate ? 'duplicate' : s >= LIMITS.overlap ? 'overlap' : 'clear');

/** "X vs Y" videos are a format this channel avoids. */
export const isComparison = (title: string) => /(?:^|\s)(?:vs\.?|versus|ضد|مقابل|مقارنة)(?:\s|$)/iu.test(title);
