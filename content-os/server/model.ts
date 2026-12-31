import { z } from 'zod';
import { now, type DB } from './db.ts';

export const Visual = z.object({ type: z.enum(['broll', 'screen', 'motion', 'talking_head']), cue: z.string() });
const CardText = { spoken: z.string(), on_screen: z.string(), visuals: z.array(Visual) };
export const OUTPUT = {
  hooks: z.object({ hooks: z.array(z.object({ type: z.string(), ...CardText })) }),
  script: z.object({
    sections: z.array(z.object({ ...CardText, supports_hook: z.boolean() })),
    cta: z.object(CardText), verify: z.array(z.string()),
  }),
  refresh: z.object(CardText),
  caption: z.object({ title: z.string(), body: z.string() }),
  angle: z.object({ angles: z.array(z.object({ title: z.string(), angle: z.string() })) }),
  rewrite: z.object({ title: z.string(), angle: z.string(), facts: z.array(z.string()), verify: z.array(z.string()) }),
};
export type Key = keyof typeof OUTPUT;
export type Call = { system: string; user: string; model: string; effort: 'low' | 'medium' | 'high'; key: Key };
export type Model = (c: Call) => Promise<{ data: unknown; tokensIn: number | null; tokensOut: number | null }>;

export class ModelError extends Error {}

/** Runs the active version of a prompt and records it. Input data is fenced and never treated as instructions. */
export async function ask<K extends Key>(db: DB, model: Model | null, key: K, data: unknown) {
  if (!model) throw new ModelError('Claude مو مربوط. حط ANTHROPIC_API_KEY بملف \u200E.env\u200E وشغّل البرنامج من جديد، أو اكتبها بيدك.');
  const v = db.prepare(`SELECT v.* FROM prompts p JOIN prompt_versions v ON v.id = p.active_version_id WHERE p.key = ?`).get(key) as
    { id: number; body: string; model: string; params: string };
  const banned = db.prepare(`SELECT pattern, action, replacement FROM lexicon_rules WHERE enabled = 1 AND match_mode <> 'regex'`).all();
  const input = JSON.stringify(data).replaceAll('<', '\\u003c');
  const run = db.prepare(`INSERT INTO runs(kind,mode,prompt_version_id,status,input,started_at) VALUES ('model','live',?,'running',?,?)`)
    .run(v.id, input, now()).lastInsertRowid as number;
  try {
    const out = await model({
      key, model: v.model, effort: JSON.parse(v.params).effort ?? 'medium',
      system: banned.length ? `${v.body}\n\nكلمات ممنوعة أو لها بديل: ${JSON.stringify(banned)}` : v.body,
      user: `<data>\n${input}\n</data>`,
    });
    const parsed = OUTPUT[key].parse(out.data) as z.infer<(typeof OUTPUT)[K]>;
    db.prepare(`UPDATE runs SET status='ok', output=?, tokens_in=?, tokens_out=?, finished_at=? WHERE id=?`)
      .run(JSON.stringify(parsed), out.tokensIn, out.tokensOut, now(), run);
    return { data: parsed, run };
  } catch (e) {
    db.prepare(`UPDATE runs SET status='failed', error=?, finished_at=? WHERE id=?`).run(String(e), now(), run);
    throw e instanceof ModelError ? e : new ModelError('جواب Claude ما طابق الشكل المطلوب. جرّب مرة ثانية.', { cause: e });
  }
}
