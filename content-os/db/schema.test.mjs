import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Database } from '../server/sqlite.ts';
import * as sqliteVec from 'sqlite-vec';

const schema = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
const T = '2026-01-01T00:00:00Z';
let db;
const run = (sql, ...a) => db.prepare(sql).run(...a).lastInsertRowid;
const get = (sql, ...a) => db.prepare(sql).get(...a);

const topic = (title = 'T') =>
  run(`INSERT INTO topics(title,angle,origin,created_at,updated_at) VALUES (?,'a','manual','${T}','${T}')`, title);
const revise = (post) => {
  const r = run(`INSERT INTO post_revisions(post_id,body,author,created_at) VALUES (?,'text','human','${T}')`, post);
  run('UPDATE posts SET current_revision_id=? WHERE id=?', r, post);
  return r;
};
const check = (rev, passed = 1) =>
  run(`INSERT INTO lexicon_checks(post_revision_id,lexicon_version,passed,checked_at)
       SELECT ?,version,?,'${T}' FROM lexicon_state`, rev, passed);
const approve = (rev) => run(`INSERT INTO approvals VALUES (?,'${T}')`, rev);
const schedule = (post, at = '2026-02-01T15:00:00Z') =>
  run(`UPDATE posts SET status='scheduled', scheduled_at=? WHERE id=?`, at, post);
const status = (post) => get('SELECT status FROM posts WHERE id=?', post).status;
let channel;
const newPost = () =>
  run(`INSERT INTO posts(topic_id,channel_id,created_at) VALUES (?,?,'${T}')`, topic(), channel);
const readyPost = () => { const p = newPost(); const r = revise(p); check(r); approve(r); return p; };

beforeEach(() => {
  db = new Database(':memory:', { allowExtension: true });
  db.exec('PRAGMA foreign_keys = ON');
  sqliteVec.load(db.raw);
  db.exec(schema);
  channel = run(`INSERT INTO channels(platform,handle,provider) VALUES ('instagram','test','manual')`);
});

test('a topic cannot enter production without a current, cleared similarity check', () => {
  const t = topic();
  const go = () => run(`UPDATE topics SET status='in_production' WHERE id=?`, t);
  const sim = (title, verdict, why = null) => run(
    `INSERT INTO similarity_checks(topic_id,title,angle,verdict,override_reason,checked_at) VALUES (?,?,'a',?,?,'${T}')`,
    t, title, verdict, why);
  assert.throws(go, /similarity/);
  sim('old title', 'clear');
  assert.throws(go, /similarity/, 'check on an older title is stale');
  sim('T', 'duplicate');
  assert.throws(go, /similarity/);
  sim('T', 'duplicate', 'sequel on purpose');
  go();
});

test('cosine search ranks plain BLOB vectors', () => {
  const vec = (a) => Buffer.from(new Float32Array(a).buffer);
  const [near, far] = [topic('near'), topic('far')];
  for (const [id, v] of [[near, [1, 0.1, 0]], [far, [0, 0, 1]]])
    run(`INSERT INTO topic_embeddings VALUES (?,'m',3,?)`, id, vec(v));
  const top = get(`SELECT topic_id FROM topic_embeddings WHERE model='m'
                   ORDER BY vec_distance_cosine(vector, ?) LIMIT 1`, vec([1, 0, 0]));
  assert.equal(top.topic_id, Number(near));
});

test('scheduling needs both an approval and a passing lexicon check', () => {
  const p = newPost(); const r = revise(p);
  assert.throws(() => schedule(p), /gate/);
  approve(r);
  assert.throws(() => schedule(p), /gate/);
  check(r);
  schedule(p);
  assert.equal(status(p), 'scheduled');
});

test('a failed lexicon check blocks', () => {
  const p = newPost(); const r = revise(p); approve(r); check(r, 0);
  assert.throws(() => schedule(p), /gate/);
});

test('editing a scheduled post revokes its approval', () => {
  const p = readyPost(); schedule(p); revise(p);
  assert.equal(status(p), 'in_review');
  assert.throws(() => schedule(p), /gate/);
});

test('changing a lexicon rule stops a scheduled post from publishing until re-checked', () => {
  const p = readyPost(); schedule(p);
  run(`INSERT INTO lexicon_rules(pattern,action) VALUES ('x','block')`);
  const publish = () => run(`UPDATE posts SET status='publishing' WHERE id=?`, p);
  assert.throws(publish, /gate/);
  check(get('SELECT current_revision_id r FROM posts WHERE id=?', p).r);
  publish();
  assert.throws(() => revise(p), /in flight/);
});

test('posts cannot be inserted past the gate', () => {
  assert.throws(() => run(`INSERT INTO posts(topic_id,channel_id,status,scheduled_at,created_at)
    VALUES (?,?,'scheduled','${T}','${T}')`, topic(), channel), /draft/);
});

test('a post cannot jump straight to published or borrow another post\'s approval', () => {
  const [p, ok] = [newPost(), readyPost()]; revise(p);
  assert.throws(() => run(`UPDATE posts SET status='published', published_at='${T}' WHERE id=?`, p), /only by way/);
  const borrowed = get('SELECT current_revision_id r FROM posts WHERE id=?', ok).r;
  assert.throws(() => run('UPDATE posts SET current_revision_id=? WHERE id=?', borrowed, p), /another post/);
});

test('an unanswered live attempt blocks a second; dry runs never do', () => {
  const p = readyPost(); const r = get('SELECT current_revision_id r FROM posts WHERE id=?', p).r;
  const attempt = (mode, state) => run(`INSERT INTO publish_attempts(post_id,post_revision_id,mode,state,request,created_at)
    VALUES (?,?,?,?,'{}','${T}')`, p, r, mode, state);
  attempt('dry_run', 'accepted'); attempt('dry_run', 'accepted');
  attempt('live', 'failed');
  attempt('live', 'unknown');
  assert.throws(() => attempt('live', 'sent'), /UNIQUE/);
});

test('one post per channel and time', () => {
  schedule(readyPost());
  assert.throws(() => schedule(readyPost()), /UNIQUE/);
});

test('editing one card flags only its dependents, and AI cannot touch a locked card', () => {
  const s = run(`INSERT INTO scripts(topic_id,title,created_at) VALUES (?,'s','${T}')`, topic());
  const card = (kind) => run('INSERT INTO cards(script_id,kind,position) VALUES (?,?,1)', s, kind);
  const edit = (c, author) => {
    const r = run(`INSERT INTO card_revisions(card_id,spoken,author,created_at) VALUES (?,'x',?,'${T}')`, c, author);
    run('UPDATE cards SET current_revision_id=? WHERE id=?', r, c);
    return r;
  };
  const [hook, a, b] = [card('hook'), card('section'), card('section')];
  edit(hook, 'ai'); const ra = edit(a, 'ai'); edit(b, 'ai');
  run('INSERT INTO card_dependencies VALUES (?,?,?)', hook, a, ra);
  assert.equal(db.prepare('SELECT * FROM stale_cards').all().length, 0);
  edit(b, 'human');
  assert.equal(db.prepare('SELECT * FROM stale_cards').all().length, 0);
  edit(a, 'human');
  assert.deepEqual(db.prepare('SELECT card_id FROM stale_cards').all(), [{ card_id: Number(hook) }]);
  run('UPDATE cards SET locked=1 WHERE id=?', hook);
  assert.throws(() => edit(hook, 'ai'), /locked/);
  edit(hook, 'human');
  assert.throws(() => card('hook'), /UNIQUE/, 'only one selected hook');
});

test('prompt versions are immutable and rollback is a pointer move', () => {
  const p = run(`INSERT INTO prompts(key) VALUES ('hooks')`);
  const v = (n, prompt = p) => run(`INSERT INTO prompt_versions(prompt_id,version,body,model,created_at) VALUES (?,?,'b','m','${T}')`, prompt, n);
  const [v1, v2] = [v(1), v(2)];
  for (const x of [v2, v1]) run('UPDATE prompts SET active_version_id=? WHERE id=?', x, p);
  assert.throws(() => run(`UPDATE prompt_versions SET body='z' WHERE id=?`, v1), /immutable/);
  const other = v(1, run(`INSERT INTO prompts(key) VALUES ('script')`));
  assert.throws(() => run('UPDATE prompts SET active_version_id=? WHERE id=?', other, p), /another prompt/);
});

test('net growth reports the gap when a day is missing', () => {
  for (const [d, f] of [['2026-01-01', 100], ['2026-01-02', 110], ['2026-01-05', 104]])
    run(`INSERT INTO channel_metrics VALUES (?,?,?,NULL,'manual_csv','${T}')`, channel, d, f);
  assert.deepEqual(db.prepare('SELECT net, days_covered FROM channel_growth ORDER BY day').all(),
    [{ net: null, days_covered: null }, { net: 10, days_covered: 1 }, { net: -6, days_covered: 3 }]);
});
