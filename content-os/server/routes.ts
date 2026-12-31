import { z } from 'zod';
import { now, type DB } from './db.ts';
import { isConstraint } from './sqlite.ts';
import { ask, ModelError, Visual, type Model } from './model.ts';
import { applyRules, compile, scan, type Rule } from './lexicon.ts';
import { isComparison, similarity, verdict } from './similarity.ts';
import { cleanUrl, parseFeed, type FeedItem } from './feeds.ts';
import { parseScript } from './script.ts';
import { localDay, nextSlot, type Slot } from './schedule.ts';
import * as studio from './studio.ts';

class Refused extends Error { code: number; constructor(message: string, code = 409) { super(message); this.code = code; } }

/** Database rules, in words the creator can act on. */
const RULES: [RegExp, string][] = [
  [/similarity check/, 'افحص التكرار أولاً، أو اكتب سبب إذا تريد تكمل رغم التشابه.'],
  [/^gate/, 'المنشور يحتاج موافقتك وفحص القاموس على آخر نسخة.'],
  [/card is locked/, 'الكارت مقفول، ما ينعدّل بالـ AI.'],
  [/in flight or live/, 'المنشور انتشر، ما ينعدّل.'],
  [/UNIQUE.*posts\.channel_id, posts\.scheduled_at/, 'أكو منشور ثاني بنفس الوقت على نفس الحساب.'],
  [/UNIQUE/, 'هذا موجود من قبل.'],
  [/FOREIGN KEY/, 'هذا مرتبط بأشياء ثانية وما ينحذف.'],
];

const Text = z.string().trim().min(1).max(5000);
const Id = z.coerce.number().int().positive();
/** What a content plan says about one video, kept beside the topic: guidance, never spoken words. */
const Plan = z.object({ order: z.number().int().positive(), reserve: z.boolean(), category: z.string().max(60), format: z.string().max(100), points: z.array(z.string().max(500)).max(20),
  question: z.string().max(500), check: z.string().max(1000), priority: z.string().max(60) });
export type Plan = z.infer<typeof Plan>;
const planOf = (t: { plan: string | null }): Plan | null => t.plan ? JSON.parse(t.plan) : null;
/** Main plan in its own order, then ideas without a plan, then reserves. */
const PLAN_ORDER = `coalesce(json_extract(plan,'$.reserve'),0), coalesce(json_extract(plan,'$.order'),1000)`;
const CardBody = z.object({ spoken: Text, on_screen: z.string().max(300).nullish(), visuals: z.array(Visual).max(12).default([]) });
const RuleBody = z.object({
  pattern: Text.max(200), match_mode: z.enum(['word', 'word_with_prefixes', 'phrase', 'regex']),
  action: z.enum(['replace', 'block', 'warn']), replacement: z.string().trim().max(200).nullable(), platform: z.string().nullable().default(null),
}).refine((r) => (r.action === 'replace') === (r.replacement !== null), 'البديل مطلوب فقط مع الاستبدال.')
  .refine((r) => { try { compile(r); return true; } catch { return false; } }, 'صيغة الكلمة غير صحيحة.');

/** The small part of a web framework the routes rely on; Fastify provides it on a computer, a few lines provide it in a browser. */
export type Req = { params: unknown; query: unknown; body: unknown };
type Handler = (req: Req, reply: { header(name: string, value: string): unknown }) => Promise<unknown>;
export type Api = Record<'get' | 'post' | 'patch' | 'delete', (path: string, handler: Handler) => unknown>;
/** What the host can do. `model` and `search` are read on each call, because in a browser they may arrive late. */
export type Host = { model: () => Model | null; feed?: (url: string) => Promise<string>; search?: () => ((about: string) => Promise<FeedItem[]>) | null };

export function failure(err: any): { code: number; error: string } | null {
  if (err instanceof z.ZodError) return { code: 400, error: err.issues.find((i) => i.code === 'custom')?.message ?? 'أكو حقل ناقص أو غير صحيح.' };
  if (err instanceof Refused) return { code: err.code, error: err.message };
  if (err instanceof ModelError) return { code: 503, error: err.message };
  const rule = isConstraint(err) && RULES.find(([r]) => r.test(err.message));
  return rule ? { code: 409, error: rule[1] } : null;
}

export function routes(api: Api, db: DB, host: Host) {
  const id = (req: { params: unknown }) => Id.parse((req.params as { id: string }).id);
  const one = <T = any>(sql: string, ...a: unknown[]) => db.prepare(sql).get(...a) as T;
  const all = <T = any>(sql: string, ...a: unknown[]) => db.prepare(sql).all(...a) as T[];
  const run = (sql: string, ...a: unknown[]) => db.prepare(sql).run(...a);
  const must = <T = any>(table: 'topics' | 'posts' | 'cards' | 'source_items' | 'sources' | 'lexicon_rules' | 'channels' | 'prompts', rowId: number) => {
    const row = one<T | undefined>(`SELECT * FROM ${table} WHERE id=?`, rowId);
    if (!row) throw new Refused('هذا العنصر ما موجود.', 404);
    return row as T;
  };
  const rules = () => all<Rule>('SELECT * FROM lexicon_rules');

  // ── Next step: the single thing the interface points at
  api.get('/next', async () => {
    const post = (s: string) => one<{ id: number; title: string } | undefined>(`SELECT t.id, t.title FROM posts p JOIN topics t ON t.id=p.topic_id WHERE ${s} LIMIT 1`);
    const top = (s: string) => one<{ id: number; title: string } | undefined>(`SELECT id, title FROM topics WHERE archived_at IS NULL AND ${s} ORDER BY ${PLAN_ORDER}, updated_at LIMIT 1`);
    let x;
    if ((x = post(`p.status='scheduled' AND p.scheduled_at <= '${now()}'`))) return { screen: 'queue', cover: x.id, text: `حان وقت نشر «${x.title}»` };
    if ((x = post(`p.status='in_review'`))) return { screen: 'queue', cover: x.id, text: `راجع منشور «${x.title}»` };
    if ((x = top(`status='filmed' AND NOT EXISTS (SELECT 1 FROM posts WHERE topic_id=topics.id)`))) return { screen: 'studio', topic: x.id, cover: x.id, text: `جهّز منشورات «${x.title}»` };
    if ((x = top(`status='in_production'`))) return { screen: 'studio', topic: x.id, cover: x.id, text: `كمّل سكربت «${x.title}»` };
    if ((x = top(`status='future_idea'`))) return { screen: 'topics', cover: x.id, text: `قرّر بفكرة «${x.title}»` };
    return { screen: 'topics', text: 'ضيف أول فكرة أو الصق سكربت جاهز' };
  });
  api.get('/status', async () => ({ ai: host.model() !== null, feeds: !!host.feed, search: !!host.search?.(), channels: all('SELECT id, platform, handle, provider FROM channels WHERE enabled=1 ORDER BY id') }));

  // ── Radar
  api.get('/radar', async () => ({
    sources: all('SELECT id, name, kind, url, last_ok_at, fail_count FROM sources ORDER BY name'),
    items: all(`SELECT i.id, i.title, i.excerpt, i.canonical_url url, i.published_at, s.name source FROM source_items i JOIN sources s ON s.id=i.source_id
      LEFT JOIN trend_clusters c ON c.id=i.cluster_id WHERE coalesce(c.state,'new')='new' ORDER BY coalesce(i.published_at,i.fetched_at) DESC LIMIT 100`),
  }));
  const store = (source: number, items: FeedItem[]) => {
    const add = db.prepare(`INSERT OR IGNORE INTO source_items(source_id,canonical_url,title,excerpt,published_at,fetched_at) VALUES (?,?,?,?,?,?)`);
    const added = db.transaction(() => items.reduce((n, i) => n + Number(add.run(source, i.url, i.title, i.excerpt, i.published_at, now()).changes), 0))();
    run('UPDATE sources SET last_ok_at=?, fail_count=0 WHERE id=?', now(), source);
    return { added };
  };
  const pull = async (s: { id: number; url: string }) => {
    if (!host.feed) throw new Refused('قراءة RSS تشتغل بنسخة الكمبيوتر فقط.');
    try { return store(s.id, parseFeed(await host.feed(s.url))); } catch (e) {
      run('UPDATE sources SET fail_count=fail_count+1 WHERE id=?', s.id);
      throw new Refused(`ما گدرت أقرأ المصدر: ${(e as Error).message}`, 502);
    }
  };
  api.post('/radar/search', async (req) => {
    const search = host.search?.();
    if (!search) throw new Refused('البحث مو متوفر هنا.');
    const items = await search(z.object({ about: Text.max(200) }).parse(req.body).about);
    if (!items.length) throw new Refused('ما لگيت أخبار جديدة بمصدر واضح. غيّر كلمات البحث.', 502);
    const name = 'بحث Claude';
    const found = one<{ id: number } | undefined>(`SELECT id FROM sources WHERE kind='manual' AND name=?`, name);
    return store(found?.id ?? Number(run(`INSERT INTO sources(name,kind) VALUES (?,'manual')`, name).lastInsertRowid), items);
  });
  api.post('/sources', async (req) => {
    const b = z.object({ name: Text.max(80), url: z.url({ protocol: /^https?$/ }) }).parse(req.body);
    const newId = Number(run(`INSERT INTO sources(name,kind,url,poll_minutes) VALUES (?,'rss',?,60)`, b.name, b.url).lastInsertRowid);
    return { id: newId, ...(await pull({ id: newId, url: b.url })) };
  });
  api.post('/sources/:id/fetch', async (req) => pull(must('sources', id(req))));
  api.delete('/sources/:id', async (req) => {
    const s = id(req);
    db.transaction(() => { run('DELETE FROM source_items WHERE source_id=?', s); run('DELETE FROM sources WHERE id=?', s); })();
    return {};
  });
  const cluster = (item: { id: number; title: string }, state: 'promoted' | 'dismissed') => {
    const c = run('INSERT INTO trend_clusters(label,first_seen_at,state) VALUES (?,?,?)', item.title, now(), state).lastInsertRowid;
    run('UPDATE source_items SET cluster_id=? WHERE id=?', c, item.id);
    return c;
  };
  api.post('/items/:id/dismiss', async (req) => { cluster(must('source_items', id(req)), 'dismissed'); return {}; });
  api.post('/items/:id/promote', async (req) => {
    const { rewrite } = z.object({ rewrite: z.boolean() }).parse(req.body);
    const item = must('source_items', id(req));
    if (item.cluster_id) throw new Refused('هذا الخبر تحوّل لفكرة من قبل.');
    const idea = rewrite ? (await ask(db, host.model(), 'rewrite', { title: item.title, excerpt: item.excerpt, url: item.canonical_url })).data
      : { title: item.title, angle: 'حدد الزاوية: شنو يستفيد المشاهد؟', facts: [] as string[], verify: [] as string[] };
    return db.transaction(() => {
      if (must('source_items', item.id).cluster_id) throw new Refused('هذا الخبر تحوّل لفكرة من قبل.');
      const t = run(`INSERT INTO topics(title,angle,origin,cluster_id,created_at,updated_at) VALUES (?,?,'trend',?,?,?)`,
        idea.title, idea.angle, cluster(item, 'promoted'), now(), now()).lastInsertRowid;
      return { topic: Number(t), facts: idea.facts, verify: idea.verify };
    })();
  });

  // ── Topic bank
  const checkTopic = (t: any) => {
    let best: { id: number; title: string; score: number } | null = null;
    for (const o of all('SELECT id, title, angle FROM topics WHERE id<>? AND archived_at IS NULL', t.id)) {
      const score = similarity(t, o);
      if (!best || score > best.score) best = { id: o.id, title: o.title, score };
    }
    const v = verdict(best?.score ?? 0);
    run(`INSERT INTO similarity_checks(topic_id,title,angle,nearest_topic_id,similarity,verdict,checked_at) VALUES (?,?,?,?,?,?,?)`,
      t.id, t.title, t.angle, best?.id ?? null, best?.score ?? null, v, now());
    return { verdict: v, nearest: v === 'clear' ? null : best, comparison: isComparison(t.title) };
  };
  api.get('/topics', async () => all(`SELECT t.*, (SELECT url FROM (SELECT canonical_url url FROM source_items WHERE cluster_id=t.cluster_id LIMIT 1)) source_url
    FROM topics t WHERE archived_at IS NULL ORDER BY updated_at DESC`));
  const TopicBody = z.object({ title: Text.max(200), angle: Text.max(1000) });
  api.post('/topics', async (req) => {
    const b = TopicBody.parse(req.body);
    const t = Number(run(`INSERT INTO topics(title,angle,origin,created_at,updated_at) VALUES (?,?,'manual',?,?)`, b.title, b.angle, now(), now()).lastInsertRowid);
    return { id: t, ...checkTopic({ id: t, ...b }) };
  });
  /** Adds a whole plan at once. A title that is already in the bank is skipped, so sending the plan twice is safe. */
  api.post('/plan', async (req) => {
    const ideas = z.array(z.object({ title: Text.max(200), angle: Text.max(1000), hook: z.string().trim().max(1000), plan: Plan })).min(1).max(200).parse(req.body);
    return db.transaction(() => {
      let added = 0;
      for (const i of ideas) {
        if (one('SELECT 1 FROM topics WHERE title=? AND archived_at IS NULL', i.title)) continue;
        const t = Number(run(`INSERT INTO topics(title,angle,origin,plan,created_at,updated_at) VALUES (?,?,'manual',?,?,?)`, i.title, i.angle, JSON.stringify(i.plan), now(), now()).lastInsertRowid);
        if (i.hook) studio.addCard(db, studio.scriptFor(db, t), 'hook', { spoken: i.hook }, 'human');
        added++;
      }
      return { added, skipped: ideas.length - added };
    })();
  });
  /** Turns the plan's points into cards to write over: one per point, then the question as the closing call. */
  api.post('/topics/:id/outline', async (req) => {
    const t = must('topics', id(req)), p = planOf(t); const s = studio.scriptFor(db, t.id);
    if (!p?.points.length) throw new Refused('ماكو نقاط بخطة هذا الموضوع.');
    freshBody(studio.cards(db, s));
    db.transaction(() => {
      p.points.forEach((spoken, i) => studio.addCard(db, s, 'section', { spoken }, 'human', { link: i === 0 }));
      if (p.question) studio.addCard(db, s, 'cta', { spoken: p.question }, 'human');
    })();
    return view(t.id);
  });
  /** A finished script pasted whole: one topic, its words split into cards exactly as written. */
  api.post('/scripts', async (req) => {
    const b = z.object({ title: Text.max(200), text: Text.max(20000) }).parse(req.body);
    const parts = parseScript(b.text);
    if (parts.some((p) => p.spoken.length > 5000)) throw new Refused('أكو قسم طويل جداً. افصل الأقسام بسطر فارغ.', 400);
    return db.transaction(() => {
      const angle = parts[0]!.spoken.slice(0, 300);
      const t = Number(run(`INSERT INTO topics(title,angle,origin,created_at,updated_at) VALUES (?,?,'manual',?,?)`, b.title, angle, now(), now()).lastInsertRowid);
      const s = studio.scriptFor(db, t); let linked = false;
      for (const { kind, ...c } of parts) { studio.addCard(db, s, kind, c, 'human', { link: kind === 'section' && !linked }); linked ||= kind === 'section'; }
      const check = checkTopic({ id: t, title: b.title, angle });
      if (check.verdict === 'clear') run(`UPDATE topics SET status='in_production' WHERE id=?`, t);
      return { id: t, cards: parts.length, ...check };
    })();
  });
  api.patch('/topics/:id', async (req) => {
    const b = TopicBody.parse(req.body); const t = must('topics', id(req));
    run('UPDATE topics SET title=?, angle=?, updated_at=? WHERE id=?', b.title, b.angle, now(), t.id);
    return checkTopic({ id: t.id, ...b });
  });
  api.patch('/topics/:id/cover', async (req) => {
    const b = z.object({ style: z.number().int().min(0).max(3), text: z.string().trim().max(120) }).parse(req.body);
    run('UPDATE topics SET cover=? WHERE id=?', JSON.stringify(b), must('topics', id(req)).id); return {};
  });
  api.post('/topics/:id/check', async (req) => checkTopic(must('topics', id(req))));
  api.post('/topics/:id/angles', async (req) => {
    const t = must('topics', id(req));
    const near = all('SELECT id, title, angle FROM topics WHERE id<>? AND archived_at IS NULL', t.id).map((o) => ({ ...o, s: similarity(t, o) }))
      .sort((a, b) => b.s - a.s).slice(0, 5).map(({ title, angle }) => ({ title, angle }));
    return (await ask(db, host.model(), 'angle', { topic: { title: t.title, angle: t.angle }, previous: near })).data;
  });
  api.post('/topics/:id/move', async (req) => {
    const b = z.object({ status: z.enum(['future_idea', 'in_production', 'filmed']), reason: z.string().trim().max(500).optional() }).parse(req.body);
    const t = must('topics', id(req));
    if (t.status === 'published') throw new Refused('الموضوع منشور.');
    db.transaction(() => {
      if (b.reason) run('UPDATE similarity_checks SET override_reason=? WHERE id=(SELECT max(id) FROM similarity_checks WHERE topic_id=?)', b.reason, t.id);
      run('UPDATE topics SET status=?, updated_at=? WHERE id=?', b.status, now(), t.id);
    })();
    return {};
  });
  api.post('/topics/:id/archive', async (req) => { run('UPDATE topics SET archived_at=? WHERE id=?', now(), must('topics', id(req)).id); return {}; });

  // ── Studio
  const view = (topicId: number) => {
    const topic = must('topics', topicId);
    const script = studio.scriptFor(db, topicId);
    const rs = rules();
    const cards = studio.cards(db, script).map((c) => ({ ...c, hits: scan(`${c.spoken}\n${c.on_screen ?? ''}`, rs) }));
    return { topic, cards };
  };
  const topicOf = (cardId: number) => one<{ topic_id: number }>('SELECT s.topic_id FROM cards c JOIN scripts s ON s.id=c.script_id WHERE c.id=?', cardId).topic_id;
  const clean = <T extends studio.CardInput>(c: T): T => ({ ...c, spoken: applyRules(c.spoken, rules()).text, on_screen: c.on_screen ? applyRules(c.on_screen, rules()).text : null });
  api.get('/topics/:id/studio', async (req) => view(id(req)));
  api.post('/topics/:id/hooks', async (req) => {
    const t = must('topics', id(req));
    const { data, run: r } = await ask(db, host.model(), 'hooks', { title: t.title, angle: t.angle, points: planOf(t)?.points });
    db.transaction(() => { const s = studio.scriptFor(db, t.id); for (const h of data.hooks.slice(0, 5)) studio.addCard(db, s, 'hook', clean(h), 'ai', { run: r }); })();
    return view(t.id);
  });
  const freshBody = (cards: studio.Card[]) => { if (cards.some((c) => c.kind !== 'hook')) throw new Refused('السكربت بيه كارتات. عدّلها وحدة وحدة حتى ما يضيع شغلك.'); };
  api.post('/topics/:id/draft', async (req) => {
    const t = must('topics', id(req)); const s = studio.scriptFor(db, t.id); const before = studio.cards(db, s);
    freshBody(before);
    const hook = before.find((c) => c.kind === 'hook' && c.selected);
    if (!hook) throw new Refused('اختار هوك أولاً.');
    const { data, run: r } = await ask(db, host.model(), 'script', { title: t.title, angle: t.angle, hook: hook.spoken, points: planOf(t)?.points, question: planOf(t)?.question, check: planOf(t)?.check, format: planOf(t)?.format });
    db.transaction(() => {
      freshBody(studio.cards(db, s));
      for (const c of data.sections) studio.addCard(db, s, 'section', clean(c), 'ai', { run: r, link: c.supports_hook });
      studio.addCard(db, s, 'cta', clean(data.cta), 'ai', { run: r });
    })();
    return { ...view(t.id), verify: data.verify };
  });
  api.post('/topics/:id/cards', async (req) => {
    const t = must('topics', id(req)); const b = CardBody.extend({ kind: z.enum(['hook', 'section', 'cta']) }).parse(req.body);
    db.transaction(() => {
      const s = studio.scriptFor(db, t.id);
      const first = !studio.cards(db, s).some((c) => c.kind === 'section');
      studio.addCard(db, s, b.kind, b, 'human', { link: b.kind === 'section' && first });
    })();
    return view(t.id);
  });
  api.patch('/cards/:id', async (req) => {
    const c = must('cards', id(req)); const b = CardBody.extend({ from_ai: z.boolean().default(false) }).parse(req.body);
    db.transaction(() => {
      const settles = studio.cards(db, c.script_id).find((x) => x.id === c.id)!.stale_because;
      studio.revise(db, c.id, b, b.from_ai ? 'ai' : 'human');
      if (settles) studio.settle(db, c.id);
    })();
    return view(topicOf(c.id));
  });
  api.post('/cards/:id/:action', async (req) => {
    const c = must('cards', id(req)); const topic = topicOf(c.id);
    const action = z.enum(['select', 'lock', 'unlock', 'link', 'unlink', 'keep', 'suggest', 'delete']).parse((req.params as any).action);
    if (action === 'suggest') {
      const list = studio.cards(db, c.script_id); const me = list.find((x) => x.id === c.id)!;
      const { data } = await ask(db, host.model(), 'refresh', { changed: list.find((x) => x.id === me.stale_because)?.spoken ?? null,
        script: list.filter((x) => x.selected).map((x) => ({ kind: x.kind, spoken: x.spoken })), update: { spoken: me.spoken, on_screen: me.on_screen ?? '', visuals: me.visuals } });
      return { suggestion: clean(data) };
    }
    db.transaction(() => {
      const hook = one<{ id: number } | undefined>(`SELECT id FROM cards WHERE script_id=? AND kind='hook' AND selected=1`, c.script_id);
      if (action === 'select') { if (c.kind === 'hook') studio.selectHook(db, c.id); }
      else if (action === 'lock' || action === 'unlock') run('UPDATE cards SET locked=? WHERE id=?', action === 'lock' ? 1 : 0, c.id);
      else if (action === 'keep') studio.settle(db, c.id);
      else if (action === 'delete') run('DELETE FROM cards WHERE id=?', c.id);
      else if (hook && hook.id !== c.id) (action === 'link' ? studio.link : studio.unlink)(db, c.id, hook.id);
    })();
    return view(topic);
  });
  api.get('/topics/:id/brief', async (req, reply) => {
    const v = view(id(req));
    reply.header('content-disposition', `attachment; filename="brief-${v.topic.id}.json"`);
    return { version: 1, topic: { id: v.topic.id, title: v.topic.title, angle: v.topic.angle, plan: planOf(v.topic) }, note: 'Guide for filming. Recorded words always win.',
      cards: v.cards.filter((c) => c.selected).map((c) => ({ kind: c.kind, spoken: c.spoken, on_screen: c.on_screen, visuals: c.visuals })) };
  });

  // ── Posts
  const TABS: Record<string, string> = {
    all: `p.status<>''`, in_review: `p.status IN ('draft','in_review','approved','failed','needs_check')`,
    scheduled: `p.status IN ('scheduled','publishing')`, published: `p.status='published'`,
  };
  const savePost = (postId: number, body: string, title: string | null, author: 'human' | 'ai', r: number | null, sources?: string) => {
    const p = one('SELECT p.*, c.platform, v.source_revisions FROM posts p JOIN channels c ON c.id=p.channel_id LEFT JOIN post_revisions v ON v.id=p.current_revision_id WHERE p.id=?', postId);
    const rs = rules(); const b = applyRules(body, rs, p.platform); const t = title ? applyRules(title, rs, p.platform) : null;
    const replaced = [...(t?.replaced ?? []), ...b.replaced];
    const rev = run('INSERT INTO post_revisions(post_id,title,body,source_revisions,author,run_id,created_at) VALUES (?,?,?,?,?,?,?)',
      postId, t?.text ?? null, b.text, sources ?? p.source_revisions ?? '[]', author, r, now()).lastInsertRowid;
    run('UPDATE posts SET current_revision_id=? WHERE id=?', rev, postId);
    recheck(postId);
    return replaced;
  };
  const recheck = (postId: number) => {
    const p = one('SELECT v.id rev, v.title, v.body, c.platform FROM posts p JOIN post_revisions v ON v.id=p.current_revision_id JOIN channels c ON c.id=p.channel_id WHERE p.id=?', postId);
    const hits = scan(`${p.title ?? ''}\n${p.body}`, rules(), p.platform);
    run('INSERT OR REPLACE INTO lexicon_checks(post_revision_id,lexicon_version,passed,hits,checked_at) SELECT ?,version,?,?,? FROM lexicon_state',
      p.rev, hits.every((h) => h.action === 'warn') ? 1 : 0, JSON.stringify(hits), now());
  };
  /** Rule changes reach every unpublished post at once; scheduled posts that now fail go back to review. */
  const recheckAll = () => {
    for (const p of all(`SELECT id, status FROM posts WHERE status NOT IN ('published','publishing') AND current_revision_id IS NOT NULL`)) {
      recheck(p.id);
      const passed = one('SELECT k.passed FROM lexicon_checks k JOIN lexicon_state s ON s.version=k.lexicon_version JOIN posts p ON p.current_revision_id=k.post_revision_id WHERE p.id=?', p.id).passed;
      if (!passed && ['approved', 'scheduled'].includes(p.status)) run(`UPDATE posts SET status='in_review', scheduled_at=NULL WHERE id=?`, p.id);
    }
  };
  api.get('/posts', async (req) => {
    const { tab } = z.object({ tab: z.enum(['all', 'in_review', 'scheduled', 'published']).default('all') }).parse(req.query);
    return all(`SELECT p.id, p.topic_id, p.status, p.scheduled_at, p.published_at, p.permalink, t.title topic, t.cover, c.platform, c.handle, v.id revision, v.title, v.body, k.passed, k.hits,
        EXISTS (SELECT 1 FROM json_each(v.source_revisions) j WHERE NOT EXISTS (SELECT 1 FROM cards x WHERE x.current_revision_id=j.value AND x.selected=1)) stale
      FROM posts p JOIN topics t ON t.id=p.topic_id JOIN channels c ON c.id=p.channel_id JOIN post_revisions v ON v.id=p.current_revision_id
      LEFT JOIN lexicon_checks k ON k.post_revision_id=v.id AND k.lexicon_version=(SELECT version FROM lexicon_state)
      WHERE ${TABS[tab]} ORDER BY coalesce(p.scheduled_at, p.published_at, p.created_at)`).map((p) => ({ ...p, hits: JSON.parse(p.hits ?? '[]') }));
  });
  api.post('/topics/:id/posts', async (req) => {
    const t = must('topics', id(req)); const { channel_id, ai } = z.object({ channel_id: Id, ai: z.boolean() }).parse(req.body);
    const ch = must('channels', channel_id);
    const cards = studio.cards(db, studio.scriptFor(db, t.id)).filter((c) => c.selected);
    const hook = cards.find((c) => c.kind === 'hook');
    if (!hook) throw new Refused('اختار هوك بالاستوديو أولاً.');
    const made = ai ? await ask(db, host.model(), 'caption', { platform: ch.platform, title: t.title, script: cards.map((c) => c.spoken) }) : null;
    const body = made?.data.body ?? [hook, ...cards.filter((c) => c.kind === 'cta')].map((c) => c.spoken).join('\n\n');
    return db.transaction(() => {
      const p = Number(run('INSERT INTO posts(topic_id,script_id,channel_id,created_at) VALUES (?,?,?,?)', t.id, hook.script_id, ch.id, now()).lastInsertRowid);
      const replaced = savePost(p, body, made?.data.title || null, ai ? 'ai' : 'human', made?.run ?? null, JSON.stringify(cards.map((c) => c.current_revision_id)));
      run(`UPDATE posts SET status='in_review' WHERE id=?`, p);
      return { id: p, replaced };
    })();
  });
  api.patch('/posts/:id', async (req) => {
    const p = must('posts', id(req)); const b = z.object({ body: Text, title: z.string().trim().max(200).nullable().default(null) }).parse(req.body);
    return db.transaction(() => ({ replaced: savePost(p.id, b.body, b.title, 'human', null) }))();
  });
  api.post('/posts/:id/approve', async (req) => {
    const p = must('posts', id(req));
    if (p.status !== 'in_review') throw new Refused('المنشور مو بالمراجعة.');
    db.transaction(() => {
      run('INSERT OR IGNORE INTO approvals VALUES (?,?)', p.current_revision_id, now());
      run(`UPDATE posts SET status='approved' WHERE id=?`, p.id);
    })();
    return {};
  });
  api.post('/posts/:id/schedule', async (req) => {
    const p = must('posts', id(req));
    const b = z.discriminatedUnion('mode', [z.object({ mode: z.literal('now') }), z.object({ mode: z.literal('next_slot') }),
      z.object({ mode: z.literal('fixed'), at: z.iso.datetime() })]).parse(req.body);
    if (!['approved', 'scheduled'].includes(p.status)) throw new Refused('وافق على المنشور أولاً.');
    let at: string | null = now();
    if (b.mode === 'fixed') { at = new Date(b.at).toISOString(); if (at < now()) throw new Refused('هذا الوقت فات.'); }
    if (b.mode === 'next_slot') {
      const slots = all<Slot>('SELECT weekday, local_time FROM posting_slots WHERE channel_id=?', p.channel_id);
      if (!slots.length) throw new Refused('ما عندك مواعيد نشر لهذا الحساب. ضيفها من الإعدادات.');
      at = nextSlot(slots, new Set(all(`SELECT scheduled_at s FROM posts WHERE channel_id=? AND status IN ('scheduled','publishing') AND id<>?`, p.channel_id, p.id).map((x) => x.s)));
      if (!at) throw new Refused('كل المواعيد الجاية محجوزة.');
    }
    run(`UPDATE posts SET status='scheduled', schedule_mode=?, scheduled_at=? WHERE id=?`, b.mode, at, p.id);
    return { scheduled_at: at };
  });
  api.post('/posts/:id/unschedule', async (req) => {
    const p = must('posts', id(req));
    if (p.status !== 'scheduled') throw new Refused('المنشور مو مجدول.');
    run(`UPDATE posts SET status='approved', scheduled_at=NULL WHERE id=?`, p.id); return {};
  });
  /** Manual mode: the creator posted it by hand and confirms with the link. */
  api.post('/posts/:id/published', async (req) => {
    const p = must('posts', id(req)); const { permalink } = z.object({ permalink: z.url({ protocol: /^https?$/ }) }).parse(req.body);
    if (p.status !== 'scheduled') throw new Refused('جدول المنشور أولاً.');
    const link = cleanUrl(permalink);
    db.transaction(() => {
      run(`UPDATE posts SET status='publishing' WHERE id=?`, p.id);
      run(`INSERT INTO publish_attempts(post_id,post_revision_id,mode,state,request,response,created_at) VALUES (?,?,'live','published','{"provider":"manual"}',?,?)`,
        p.id, p.current_revision_id, JSON.stringify({ permalink: link }), now());
      run(`UPDATE posts SET status='published', published_at=?, permalink=?, external_id=? WHERE id=?`, now(), link, link, p.id);
      run(`UPDATE topics SET status='published', updated_at=? WHERE id=?`, now(), p.topic_id);
    })();
    return {};
  });
  api.delete('/posts/:id', async (req) => {
    const p = must('posts', id(req));
    if (['publishing', 'published', 'needs_check'].includes(p.status)) throw new Refused('المنشور انتشر، ما ينحذف.');
    run('DELETE FROM posts WHERE id=?', p.id); return {};
  });

  // ── Lexicon
  api.get('/lexicon', async () => all('SELECT * FROM lexicon_rules ORDER BY id DESC'));
  api.post('/lexicon', async (req) => {
    const b = RuleBody.parse(req.body);
    db.transaction(() => {
      run('INSERT INTO lexicon_rules(pattern,match_mode,action,replacement,platform) VALUES (?,?,?,?,?)', b.pattern, b.match_mode, b.action, b.replacement, b.platform);
      recheckAll();
    })();
    return {};
  });
  api.delete('/lexicon/:id', async (req) => { db.transaction(() => { run('DELETE FROM lexicon_rules WHERE id=?', id(req)); recheckAll(); })(); return {}; });
  api.post('/lexicon/test', async (req) => applyRules(z.object({ text: z.string().max(5000) }).parse(req.body).text, rules()));

  // ── Growth
  api.get('/growth', async () => all(`SELECT g.*, c.platform, c.handle FROM channel_growth g JOIN channels c ON c.id=g.channel_id ORDER BY g.day DESC`));
  api.post('/growth', async (req) => {
    const b = z.object({ channel_id: Id, followers: z.number().int().min(0), day: z.iso.date().optional() }).parse(req.body);
    const day = b.day ?? localDay();
    if (day > localDay()) throw new Refused('هذا التاريخ بعده ما جاي.');
    run(`INSERT INTO channel_metrics(channel_id,day,followers,origin,captured_at) VALUES (?,?,?,'manual_csv',?)
      ON CONFLICT DO UPDATE SET followers=excluded.followers, captured_at=excluded.captured_at`, b.channel_id, day, b.followers, now());
    return {};
  });

  // ── Settings
  api.post('/channels', async (req) => {
    const b = z.object({ platform: z.enum(['instagram', 'threads', 'tiktok', 'x', 'pinterest', 'youtube']), handle: Text.max(80) }).parse(req.body);
    run(`INSERT INTO channels(platform,handle,provider) VALUES (?,?,'manual')`, b.platform, b.handle.replace(/^@/, '')); return {};
  });
  api.get('/slots', async () => all('SELECT * FROM posting_slots ORDER BY channel_id, weekday, local_time'));
  api.post('/slots', async (req) => {
    const b = z.object({ channel_id: Id, weekday: z.number().int().min(0).max(6), local_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/) }).parse(req.body);
    run('INSERT INTO posting_slots(channel_id,weekday,local_time) VALUES (?,?,?)', b.channel_id, b.weekday, b.local_time); return {};
  });
  api.delete('/slots/:id', async (req) => { run('DELETE FROM posting_slots WHERE id=?', id(req)); return {}; });
  api.get('/prompts', async () => all('SELECT * FROM prompts ORDER BY id').map((p) => ({ ...p, versions: all('SELECT id, version, body, model, note, created_at FROM prompt_versions WHERE prompt_id=? ORDER BY version DESC', p.id) })));
  api.post('/prompts/:id/versions', async (req) => {
    const p = must('prompts', id(req)); const b = z.object({ body: Text.max(20000), note: z.string().trim().max(200).default('') }).parse(req.body);
    db.transaction(() => {
      const v = run(`INSERT INTO prompt_versions(prompt_id,version,body,output_schema,model,params,note,created_at)
        SELECT prompt_id,(SELECT max(version)+1 FROM prompt_versions WHERE prompt_id=?),?,output_schema,model,params,?,? FROM prompt_versions WHERE id=?`,
        p.id, b.body, b.note, now(), p.active_version_id).lastInsertRowid;
      run('UPDATE prompts SET active_version_id=? WHERE id=?', v, p.id);
    })();
    return {};
  });
  api.post('/prompts/:id/activate', async (req) => {
    run('UPDATE prompts SET active_version_id=? WHERE id=?', z.object({ version_id: Id }).parse(req.body).version_id, must('prompts', id(req)).id); return {};
  });
}
