import { XMLParser } from 'fast-xml-parser';

export function cleanUrl(raw: string): string {
  const u = new URL(raw);
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error('not a web link');
  for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid|ref$)/i.test(k)) u.searchParams.delete(k);
  u.hash = '';
  return u.href;
}

export type FeedItem = { url: string; title: string; excerpt: string; published_at: string | null };
const list = <T>(x: T | T[] | undefined): T[] => (x === undefined ? [] : Array.isArray(x) ? x : [x]);
const str = (x: unknown): string => typeof x === 'object' && x !== null ? str((x as Record<string, unknown>)['#text'] ?? '') : String(x ?? '');
const entities = (s: string) => s.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Math.min(+n, 0x10ffff)))
  .replace(/&(quot|apos|nbsp|lt|gt|amp);/g, (_, k: string) => ({ quot: '"', apos: "'", nbsp: ' ', lt: '<', gt: '>', amp: '&' })[k]!);
const plain = (x: unknown) => entities(entities(str(x)).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

export function parseFeed(xml: string): FeedItem[] {
  const doc = new XMLParser({ ignoreAttributes: false, processEntities: false, parseTagValue: false }).parse(xml);
  const atom = doc.feed;
  const entries: any[] = atom ? list(atom.entry) : list(doc.rss?.channel?.item ?? doc['rdf:RDF']?.item);
  if (!atom && !doc.rss && !doc['rdf:RDF']) throw new Error('not an RSS or Atom feed');
  return entries.flatMap((e) => {
    const link = atom ? (list<any>(e.link).find((l) => !l['@_rel'] || l['@_rel'] === 'alternate') ?? {})['@_href'] : str(e.link);
    const date = Date.parse(str(e.pubDate ?? e.published ?? e.updated ?? e['dc:date']));
    try {
      const title = plain(e.title);
      return title ? [{ url: cleanUrl(entities(link ?? '').trim()), title, excerpt: plain(e.description ?? e.summary ?? '').slice(0, 1000),
        published_at: Number.isNaN(date) ? null : new Date(date).toISOString() }] : [];
    } catch { return []; }
  });
}
