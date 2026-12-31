import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from './open.ts';
import { buildApp } from './app.ts';
import { applyRules, type Rule } from './lexicon.ts';
import { similarity, verdict } from './similarity.ts';
import { fetchPublic, isPrivate } from './fetch.ts';
import { parseFeed } from './feeds.ts';
import { parseScript } from './script.ts';
import { nextSlot } from './schedule.ts';
import { Database } from './sqlite.ts';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Model } from './model.ts';

const rule = (r: Partial<Rule>): Rule => ({ id: 1, pattern: '', match_mode: 'word', action: 'replace', replacement: null, platform: null, enabled: 1, ...r });
const card = (spoken: string) => ({ spoken, on_screen: '', visuals: [] });
const fake: Model = async ({ key }) => ({ tokensIn: 1, tokensOut: 1, data: {
  hooks: { hooks: ['أ', 'ب', 'ج'].map((s) => ({ type: 'question', ...card(s) })) },
  script: { sections: [{ ...card('قسم أول'), supports_hook: true }, { ...card('قسم ثاني'), supports_hook: false }], cta: card('تابعني'), verify: ['السعر'] },
  refresh: card('هوك محدّث'), caption: { title: '', body: 'نص المنشور' },
  angle: { angles: [] }, rewrite: { title: 'فكرة', angle: 'زاوية', facts: [], verify: [] },
}[key] });

let app: ReturnType<typeof buildApp>;
const start = (model: Model | null = fake, feed = '') => { app = buildApp(openDb(':memory:'), model, { fetchFeed: async () => feed }); };
async function call(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown, want = 200) {
  const r = await app.inject({ method, url: `/api/v1${url}`, headers: { host: 'localhost' }, ...(body ? { payload: body as object } : {}) });
  assert.equal(r.statusCode, want, `${method} ${url}: ${r.body}`);
  return r.json();
}
beforeEach(() => start());

test('lexicon matches Arabic through tashkeel, alef forms and prefixes, and keeps the prefix', () => {
  const r = [rule({ pattern: 'إعلان', replacement: 'دعاية', match_mode: 'word_with_prefixes' })];
  assert.equal(applyRules('هذا الإِعْلان وبالاعلان وللـإعلان', r).text.replace('ـ', ''), 'هذا الدعاية وبالدعاية وللدعاية');
  assert.equal(applyRules('اعلانات', r).text, 'اعلانات', 'does not touch longer words');
  assert.equal(applyRules('الإعلان', [rule({ pattern: 'إعلان', replacement: 'x' })]).text, 'الإعلان', 'prefixes only when asked');
});
test('lexicon blocks, warns, and respects the platform', () => {
  const r = [rule({ pattern: 'free', action: 'block', platform: 'x' }), rule({ id: 2, pattern: 'hack', action: 'warn' })];
  assert.equal(applyRules('FREE hack', r, 'x').passed, false);
  assert.equal(applyRules('FREE hack', r, 'tiktok').passed, true);
});
test('rules that feed each other end and are reported', () => {
  const r = [rule({ pattern: 'aa', replacement: 'bb' }), rule({ id: 2, pattern: 'bb', replacement: 'aa' })];
  assert.equal(applyRules('aa', r).passed, false);
});
test('similarity separates a reworded topic from an unrelated one', () => {
  const a = { title: 'شلون تسرّع الويندوز 11 بخطوة وحدة', angle: 'إيقاف برامج الإقلاع' };
  assert.notEqual(verdict(similarity(a, { title: 'تسريع ويندوز 11 بخطوة', angle: 'برامج الاقلاع' })), 'clear');
  assert.equal(verdict(similarity(a, { title: 'أفضل إعدادات كاميرا الآيفون', angle: 'تصوير ليلي' })), 'clear');
});
test('feeds: RSS and Atom parse, tracking is stripped, unsafe links are dropped', () => {
  const rss = parseFeed(`<rss><channel><item><title>A &amp;amp; B</title><link>https://e.com/a?utm_source=x&amp;id=1#z</link><description>&lt;b&gt;hi&lt;/b&gt;</description></item>
    <item><title>bad</title><link>javascript:alert(1)</link></item></channel></rss>`);
  assert.deepEqual(rss, [{ url: 'https://e.com/a?id=1', title: 'A & B', excerpt: 'hi', published_at: null }]);
  assert.equal(parseFeed('<feed><entry><title>T</title><link rel="self" href="https://e.com/s"/><link href="https://e.com/t"/></entry></feed>')[0]!.url, 'https://e.com/t');
});
test('the fetcher refuses private networks', async () => {
  for (const ip of ['127.0.0.1', '10.1.1.1', '192.168.1.1', '169.254.169.254', '::1', 'fd00::1', '::ffff:127.0.0.1', '64:ff9b::7f00:1']) assert.equal(isPrivate(ip), true, ip);
  assert.equal(isPrivate('1.1.1.1'), false);
  assert.equal(isPrivate('2606:4700::1111'), false);
  await assert.rejects(async () => fetchPublic('http://127.0.0.1:1/'), /private/);
  await assert.rejects(async () => fetchPublic('http://localhost:1/'), /private/);
  await assert.rejects(async () => fetchPublic('file:///etc/passwd'), /http/);
});
test('next slot uses Baghdad time and skips taken slots', () => {
  const from = new Date('2026-01-01T18:30:00Z'); // Thursday 21:30 in Baghdad
  const slots = [{ weekday: 4, local_time: '21:00' }, { weekday: 5, local_time: '01:00' }];
  assert.equal(nextSlot(slots, new Set(), from), '2026-01-01T22:00:00.000Z');
  assert.equal(nextSlot(slots, new Set(['2026-01-01T22:00:00.000Z']), from), '2026-01-08T18:00:00.000Z');
});

async function toStudio() {
  const { id } = await call('POST', '/topics', { title: 'موضوع', angle: 'زاوية' });
  await call('POST', `/topics/${id}/move`, { status: 'in_production' });
  await call('POST', `/topics/${id}/hooks`);
  return { id, view: await call('POST', `/topics/${id}/draft`) };
}
test('editing a linked card flags the hook only; accepting the update clears it for good', async () => {
  const { id, view } = await toStudio();
  assert.deepEqual(view.verify, ['السعر']);
  const section = view.cards.find((c: any) => c.spoken === 'قسم أول');
  const stale = (v: any) => v.cards.filter((c: any) => c.stale_because);
  let v = await call('PATCH', `/cards/${section.id}`, card('قسم معدّل'));
  assert.deepEqual(stale(v).map((c: any) => c.kind), ['hook']);
  const hook = stale(v)[0];
  const { suggestion } = await call('POST', `/cards/${hook.id}/suggest`);
  v = await call('PATCH', `/cards/${hook.id}`, { ...suggestion, from_ai: true });
  assert.equal(stale(v).length, 0);
  v = await call('POST', `/cards/${v.cards.find((c: any) => c.spoken === 'ب').id}/select`);
  assert.ok(stale(v).some((c: any) => c.id === section.id), 'a new hook flags the section written for the old one');
  await call('POST', `/topics/${id}/draft`, undefined, 409);
});
test('a duplicate needs a reason before production', async () => {
  await call('POST', '/topics', { title: 'تنظيف كاش المتصفح', angle: 'أ' });
  const { id, verdict: v } = await call('POST', '/topics', { title: 'تنظيف كاش المتصفح', angle: 'ب' });
  assert.equal(v, 'duplicate');
  await call('POST', `/topics/${id}/move`, { status: 'in_production' }, 409);
  await call('POST', `/topics/${id}/move`, { status: 'in_production', reason: 'جزء ثاني' });
});
test('idea to published by hand, and a new banned word pulls a scheduled post back', async () => {
  const { id } = await toStudio();
  const { id: post } = await call('POST', `/topics/${id}/posts`, { channel_id: 1, ai: true });
  const at = new Date(Date.now() + 86400_000).toISOString();
  await call('POST', `/posts/${post}/schedule`, { mode: 'fixed', at }, 409);
  await call('POST', `/posts/${post}/approve`);
  await call('POST', `/posts/${post}/schedule`, { mode: 'fixed', at });
  await call('POST', '/lexicon', { pattern: 'غيرموجود', match_mode: 'word', action: 'block', replacement: null });
  assert.equal((await call('GET', '/posts'))[0].status, 'scheduled', 'an unrelated rule leaves it alone');
  await call('POST', '/lexicon', { pattern: 'المنشور', match_mode: 'word', action: 'replace', replacement: 'البوست' });
  assert.equal((await call('GET', '/posts'))[0].status, 'in_review');
  await call('POST', `/posts/${post}/approve`, undefined, 409);
  const { replaced } = await call('PATCH', `/posts/${post}`, { body: 'نص المنشور' });
  assert.equal(replaced[0].replacement, 'البوست');
  await call('POST', `/posts/${post}/approve`);
  await call('POST', `/posts/${post}/schedule`, { mode: 'now' });
  await call('POST', `/posts/${post}/published`, { permalink: 'https://www.instagram.com/reel/abc/' });
  assert.equal((await call('GET', '/topics'))[0].status, 'published');
  await call('DELETE', `/posts/${post}`, undefined, 409);
});
test('a feed item becomes one idea, once', async () => {
  start(fake, '<rss><channel><item><title>خبر</title><link>https://e.com/n</link></item></channel></rss>');
  const s = await call('POST', '/sources', { name: 'S', url: 'https://e.com/rss' });
  assert.equal(s.added, 1);
  assert.equal((await call('POST', `/sources/${s.id}/fetch`)).added, 0);
  await call('POST', '/items/1/promote', { rewrite: true });
  await call('POST', '/items/1/promote', { rewrite: false }, 409);
  assert.equal((await call('GET', '/radar')).items.length, 0);
});
test('without a key the app still works by hand', async () => {
  start(null);
  const { id } = await call('POST', '/topics', { title: 'م', angle: 'ز' });
  await call('POST', `/topics/${id}/hooks`, undefined, 503);
  await call('POST', `/topics/${id}/cards`, { kind: 'hook', ...card('هوك') });
  await call('POST', `/topics/${id}/posts`, { channel_id: 1, ai: false });
});
test('a cover choice is saved and older databases gain the column', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cos-')); const file = join(dir, 'a.db');
  const old = new Database(file);
  old.exec(readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8')); old.exec('PRAGMA user_version = 1');
  old.exec(`INSERT INTO topics(title,angle,origin,created_at,updated_at) VALUES ('قديم','ز','manual','x','x')`); old.close();
  openDb(file).close();
  const db = openDb(file); app = buildApp(db, null);
  await call('PATCH', '/topics/1/cover', { style: 2, text: 'غلاف' });
  await call('PATCH', '/topics/1/cover', { style: 9, text: '' }, 400);
  const [t] = await call('GET', '/topics');
  assert.deepEqual([t.title, JSON.parse(t.cover)], ['قديم', { style: 2, text: 'غلاف' }]);
  db.close(); rmSync(dir, { recursive: true });
});
test('other sites cannot drive the app', async () => {
  const send = (headers: Record<string, string>) => app.inject({ method: 'POST', url: '/api/v1/topics', headers, payload: { title: 'x', angle: 'y' } });
  assert.equal((await send({ host: 'evil.com' })).statusCode, 403);
  assert.equal((await send({ host: 'localhost', origin: 'https://evil.com' })).statusCode, 403);
  assert.equal((await send({ host: 'localhost:4310', origin: 'http://localhost:4310' })).statusCode, 200);
});

test('a plan keeps its order and details, and can be sent twice', async () => {
  start(null);
  const idea = (title: string, order: number, reserve = false) => ({ title, angle: 'فائدة', hook: reserve ? '' : 'افتتاح', plan: { order, reserve, category: 'برامج', format: 'شورت', points: reserve ? [] : ['أول', 'ثاني'], question: reserve ? '' : 'شنو رأيك؟', check: '', priority: '' } });
  const plan = [idea('احتياط', 1, true), idea('الثاني بالخطة', 2), idea('الأول بالخطة', 1)];
  assert.deepEqual(await call('POST', '/plan', plan), { added: 3, skipped: 0 });
  assert.deepEqual(await call('POST', '/plan', plan), { added: 0, skipped: 3 });
  assert.match((await call('GET', '/next')).text, /الأول بالخطة/);
  const v = await call('POST', '/topics/3/outline');
  assert.deepEqual(v.cards.map((c: any) => [c.kind, c.spoken]), [['hook', 'افتتاح'], ['section', 'أول'], ['section', 'ثاني'], ['cta', 'شنو رأيك؟']]);
  await call('POST', '/topics/3/outline', undefined, 409);
});

test('a pasted script becomes cards without losing or changing its words', async () => {
  const short = (t: string) => parseScript(t).map((p) => [p.kind, p.spoken, p.on_screen, p.visuals.map((v) => `${v.type}:${v.cue}`).join()]);
  assert.deepEqual(short('# سكربت: تنظيف الويندوز\n\n**الهوك (0-3 ثواني):**\n"لابتوبك بطيء؟"\n\n[تسجيل شاشة لمدير المهام]\n\n**المشهد 1:**\nافتح الإعدادات\nنص على الشاشة: Storage\n\n### الخطوة 2: فعّلها\nاللقطة: علي بالكادر\n\n---\n**CTA:**\nتابعني'), [
    ['hook', 'لابتوبك بطيء؟', null, 'screen:تسجيل شاشة لمدير المهام'], ['section', 'افتح الإعدادات', 'Storage', ''],
    ['section', 'فعّلها', null, 'talking_head:علي بالكادر'], ['cta', 'تابعني', null, '']]);
  assert.deepEqual(short('لابتوبك بطيء؟\n\nالمشكلة مو من الرام: المشكلة من الـ startup.\n\nالحل بسيط\n\nتابعني'), [
    ['hook', 'لابتوبك بطيء؟', null, ''], ['section', 'المشكلة مو من الرام: المشكلة من الـ startup.', null, ''], ['section', 'الحل بسيط', null, ''], ['cta', 'تابعني', null, '']]);
  assert.deepEqual(short('| الوقت | المشهد | الكلام | نص الشاشة |\n|---|---|---|---|\n| 0-3 | علي للكاميرا | لابتوبك بطيء؟ | بطيء؟ |\n| 3-10 | تسجيل شاشة | افتح الإعدادات | |\n| CTA | علي | تابعني | |').map((x) => x.slice(0, 3)), [
    ['hook', 'لابتوبك بطيء؟', 'بطيء؟'], ['section', 'افتح الإعدادات', null], ['cta', 'تابعني', null]]);
  start(null);
  const r = await call('POST', '/scripts', { title: 'تسريع الويندوز', text: 'الهوك: لابتوبك بطيء؟\n\nالقسم الأول: افتح الإعدادات\n\nالخاتمة: تابعني' });
  assert.equal(r.cards, 3); assert.equal(r.verdict, 'clear');
  const v = await call('GET', `/topics/${r.id}/studio`);
  assert.equal(v.topic.status, 'in_production');
  assert.deepEqual(v.cards.map((c: any) => [c.kind, c.linked]), [['hook', true], ['section', true], ['cta', false]]);
  assert.equal((await call('POST', '/scripts', { title: 'تسريع الويندوز', text: 'لابتوبك بطيء؟' })).verdict, 'duplicate');
});
