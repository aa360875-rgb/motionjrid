import { z } from 'zod';
import { cleanUrl, type FeedItem } from '../../../server/feeds.ts';
import { ModelError, OUTPUT, type Model } from '../../../server/model.ts';

const WHY: Record<string, string> = {
  not_granted: 'ما سمحت للصفحة تستعمل Claude. حدّث الصفحة ووافق لمن تسألك.', sampling_disabled: 'Claude مو متوفر لهذا الحساب.',
  rate_limited: 'وصلت حد استخدام Claude. انتظر شوية وجرّب.', session_expired: 'انتهت جلستك. سجّل دخولك من جديد.',
  refused: 'Claude ما گدر يجاوب على هذا. غيّر صياغة الموضوع.', invalid_json: 'جواب Claude ما طابق الشكل المطلوب. جرّب مرة ثانية.',
  web_search_unavailable: 'البحث بالويب مو متوفر بهذا الحساب.',
};
const explain = (e: any) => new ModelError(WHY[e?.code] ?? 'صار خطأ عند Claude. جرّب مرة ثانية.', { cause: e });

/** Uses the viewer's own Claude account, so there is no key to keep. */
export const viewerModel = (sample: any): Model => async ({ system, user, key }) => {
  const shape = JSON.stringify(z.toJSONSchema(OUTPUT[key]));
  try {
    const data = await sample.json(`${system}\n\nأرجع JSON واحد فقط، بلا أي كلام قبله أو بعده، يطابق هذا الـ JSON Schema:\n${shape}\n\n${user}`, { cache: false });
    return { data, tokensIn: null, tokensOut: null };
  } catch (e) { throw explain(e); }
};

const Found = z.array(z.object({ title: z.string().min(1), excerpt: z.string(), url: z.string(), published: z.string().nullish() }));
const host = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };

/** Only items on a site that the search itself returned are kept: a link Claude made up would point the creator at nothing. */
export const viewerSearch = (sample: any) => async (about: string): Promise<FeedItem[]> => {
  let r: any;
  try {
    r = await sample(`Today is ${new Date().toISOString().slice(0, 10)}. Search the web for tech news from the last few days about the interests in <data>. Pick up to 10 different, practical stories that a student audience would care about. Skip rumours without a source and "X vs Y" comparisons.
Reply with only a JSON array: [{"title": "...", "excerpt": "one or two factual sentences in your own words", "url": "the exact URL of the article from the search results", "published": "YYYY-MM-DD or null if the page does not say"}]. Write title and excerpt in Arabic, keep product names in English. Never guess a URL, date or number.
<data>${JSON.stringify(about).replaceAll('<', '\\u003c')}</data>`, { webSearch: true, cache: false });
  } catch (e) { throw explain(e); }
  const text = r.text as string;
  let found;
  try { found = Found.parse(JSON.parse(text.slice(text.indexOf('['), text.lastIndexOf(']') + 1))); } catch (e) { throw explain({ code: 'invalid_json' }); }
  const sites = new Set((r.sources ?? []).map((s: any) => host(s.url)));
  return found.flatMap((f): FeedItem[] => {
    if (!/^https?:\/\//.test(f.url) || !sites.has(host(f.url))) return [];
    const date = f.published ? Date.parse(f.published) : NaN;
    return [{ url: cleanUrl(f.url), title: f.title.slice(0, 300), excerpt: f.excerpt.slice(0, 1000), published_at: Number.isNaN(date) ? null : new Date(date).toISOString() }];
  });
};
