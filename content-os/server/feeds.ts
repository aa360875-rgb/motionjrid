import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import { XMLParser } from 'fast-xml-parser';

const blocked = new net.BlockList();
for (const [ip, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]] as const) blocked.addSubnet(ip, bits, 'ipv4');
/** Only globally routable IPv6 (2000::/3) is accepted; 6to4 and NAT64 forms are not. */
const publicV6 = new net.BlockList(); publicV6.addSubnet('2000::', 3, 'ipv6');
const tunnelV6 = new net.BlockList(); tunnelV6.addSubnet('2002::', 16, 'ipv6'); tunnelV6.addSubnet('2001::', 32, 'ipv6');

export function isPrivate(ip: string): boolean {
  const kind = net.isIP(ip);
  if (kind === 4) return blocked.check(ip, 'ipv4');
  if (kind === 6) return !publicV6.check(ip, 'ipv6') || tunnelV6.check(ip, 'ipv6');
  return true;
}

/** The address check runs inside the connection's own DNS lookup, so a second answer cannot slip past it. */
const lookup: net.LookupFunction = (host, options, cb) =>
  dns.lookup(host, { ...options, all: true }, (err, list) => {
    if (err) return cb(err, '', 0);
    if (!list.length || list.some((a) => isPrivate(a.address))) return cb(new Error('private address refused'), '', 0);
    if (options.all) (cb as unknown as (e: null, l: dns.LookupAddress[]) => void)(null, list);
    else cb(null, list[0]!.address, list[0]!.family);
  });

export function fetchPublic(raw: string, redirects = 3): Promise<string> {
  const url = new URL(raw);
  if (!['http:', 'https:'].includes(url.protocol) || url.username) throw new Error('only plain http(s) links are allowed');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && isPrivate(host)) throw new Error('private address refused');
  return new Promise((resolve, reject) => {
    const req = (url.protocol === 'https:' ? https : http).get(url, {
      lookup, signal: AbortSignal.timeout(15_000),
      headers: { 'user-agent': 'content-os-feed-reader/1.0', accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml' },
    }, (res) => {
      const code = res.statusCode ?? 0;
      if (code >= 300 && code < 400 && res.headers.location) {
        res.resume();
        if (redirects === 0) return reject(new Error('too many redirects'));
        try { return resolve(fetchPublic(new URL(res.headers.location, url).href, redirects - 1)); } catch (e) { return reject(e); }
      }
      if (code !== 200) { res.resume(); return reject(new Error(`HTTP ${code}`)); }
      const parts: Buffer[] = []; let size = 0;
      res.on('data', (c: Buffer) => { size += c.length; if (size > 3_000_000) req.destroy(new Error('feed too large')); else parts.push(c); });
      res.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
      res.on('error', reject);
    });
    req.on('error', reject);
  });
}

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
