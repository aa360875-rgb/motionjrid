export type Part = { kind: 'hook' | 'section' | 'cta'; spoken: string; on_screen: string | null; visuals: { type: 'broll' | 'screen' | 'motion' | 'talking_head'; cue: string }[] };

const END = '(?![\\p{L}\\p{M}])';
const HOOK = new RegExp(`^(?:ال)?(?:هوك|خطاف|افتتاحية|مقدمة)${END}|^(?:hook|intro|opening)${END}`, 'iu');
const CTA = new RegExp(`^(?:ال)?(?:خاتمة|ختام|نهاية|دعوة)${END}|^(?:cta|call to action|outro|ending)${END}`, 'iu');
const SECTION = new RegExp(`^(?:ال)?(?:مشهد|قسم|جزء|نقطة|خطوة|جسم|سكربت|محتوى|فائدة|مشكلة|حل|شرح)${END}|^(?:scene|section|part|step|body|main|problem|solution|point)${END}`, 'iu');
const SCREEN = new RegExp(`^(?:ال)?(?:نص|كتابة)? ?(?:على |ع)?(?:ال)?شاشة${END}|^(?:on[- ]?screen|text overlay|overlay|text)${END}`, 'iu');
const VISUAL = new RegExp(`^(?:ال)?(?:لقطة|لقطات|مشهد البصري|بصري|بصريات|صورة|تصوير|موشن|كاميرا|تسجيل شاشة)${END}|^(?:visuals?|b[- ]?roll|shot|camera|motion|screen recording)${END}`, 'iu');
const SPOKEN = new RegExp(`^(?:ال)?(?:كلام|صوت|تعليق|حچي|نص|سكربت|علي)${END}|^(?:يقول|تقول|voice ?over|vo|audio|spoken|script|say)${END}`, 'iu');

const bare = (s: string) => s.replace(/^[\s#>*_\-–—•\d.)(\[\]:،\p{Extended_Pictographic}\uFE0F]+/u, '').replace(/[\s*_\])]+$/u, '');
const clean = (s: string) => s.replace(/\*\*|__|^#+\s*|^>\s*/g, '').replace(/^\s*[-•*]\s+/, '').trim();
const quoted = (s: string) => clean(s).replace(/^[«"“](.*)[»"”]$/s, '$1').trim();
const shot = (cue: string): Part['visuals'][number] => ({
  type: /تسجيل شاشة|screen rec|سكرين/i.test(cue) ? 'screen' : /موشن|motion|انيميشن|أنيميشن/i.test(cue) ? 'motion' : /كادر|talking head|وجه|للكاميرا/i.test(cue) ? 'talking_head' : 'broll', cue });

const TITLE = new RegExp(`^(?:ال)?(?:سكربت|عنوان|موضوع|فيديو)${END}|^(?:title|script|video|topic)${END}`, 'iu');
/** What may follow the word in a label: a number, an order, a time or a bracketed note. */
const ORDER = /^(?:[\s\d٠-٩:.,،\-–—/]|\([^)]*\)?|(?:ال)?(?:أول|اول|أولى|اولى|ثاني|ثانية|ثالث|ثالثة|رابع|رابعة|خامس|خامسة|سادس|سادسة|سابع|أخير|اخير|أخيرة|اخيرة|رئيسي|رئيسية|قوي|البصري|البصرية|للتفاعل|التفاعل|للكاميرا|الشاشة)(?!\p{L})|(?:second|sec|s|one|two|three|text|over|to action)\b|ثواني|ثانية|ث\b)*$/iu;

/** A line such as "**الهوك (0-3 ثواني):** النص" names a field; an ordinary sentence that starts with the same word does not. */
function label(line: string): { name: string; rest: string } | null {
  const heading = /^\s*(#{1,6}\s|\*\*[^*]+\*\*\s*:?\s*$|\[[^\]]+\]\s*$|【)/.test(line);
  const text = bare(line.replace(/\*\*|__/g, ''));
  const colon = text.search(/[:：]/);
  const name = (colon > 0 ? text.slice(0, colon) : text).trim(), rest = colon > 0 ? text.slice(colon + 1).trim() : '';
  const word = [VISUAL, SCREEN, HOOK, CTA, SECTION, SPOKEN].map((r) => r.exec(name)?.[0]).find(Boolean);
  return word && (heading || ORDER.test(name.slice(word.length))) ? { name, rest } : null;
}

/** Splits a script into cards without rewriting it. Labels are used when there are any, blank lines otherwise. */
export function parseScript(raw: string): Part[] {
  const lines = raw.replace(/\r/g, '').replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '').split('\n');
  const parts = lines.some((l) => /^\s*\|.*\|\s*$/.test(l)) ? fromTable(lines) : [];
  const list = parts.length ? parts : fromLabels(lines) ?? fromParagraphs(lines);
  const said = list.filter((p) => p.spoken);
  // A shot with no words belongs to the card before it, so nothing pasted is lost.
  for (const [i, p] of list.entries()) if (!p.spoken) {
    const home = list.slice(0, i).findLast((x) => x.spoken) ?? said[0];
    if (!home) continue;
    home.visuals.push(...p.visuals);
    if (p.on_screen) home.on_screen = [home.on_screen, p.on_screen].filter(Boolean).join(' / ');
  }
  if (!said.length) return [{ kind: 'hook', spoken: raw.trim(), on_screen: null, visuals: [] }];
  if (!said.some((p) => p.kind === 'hook')) said[0]!.kind = 'hook';
  for (const p of said) {
    if ((p.on_screen?.length ?? 0) > 300) { p.visuals.push({ type: 'motion', cue: p.on_screen! }); p.on_screen = null; }
    if (p.visuals.length > 12) p.visuals = [...p.visuals.slice(0, 11), { type: 'broll', cue: p.visuals.slice(11).map((v) => v.cue).join('، ') }];
  }
  return said;
}

type Field = 'spoken' | 'on_screen' | 'visual';
const part = (kind: Part['kind'] = 'section'): Part => ({ kind, spoken: '', on_screen: null, visuals: [] });
const add = (a: string | null, b: string, join = '\n') => (a ? `${a}${join}${b}` : b);

function fromLabels(lines: string[]): Part[] | null {
  const out: Part[] = []; let now: Part | undefined; let field: Field = 'spoken'; let labelled = false, titled = false;
  const put = (text: string) => {
    if (!text) return;
    now ?? out.push(now = part());
    if (field === 'visual') now.visuals.push(shot(text)); else if (field === 'on_screen') now.on_screen = add(now.on_screen, text, ' / '); else now.spoken = add(now.spoken, text);
  };
  for (const line of lines) {
    if (!line.trim()) { if (field !== 'spoken') field = 'spoken'; continue; }
    if (/^[\s\-_*=—]+$/.test(line)) continue;
    if (!now && !titled && TITLE.test(bare(line)) && (/^\s*#/.test(line) || /[:：]/.test(line)) && !(SPOKEN.test(bare(line)) && /[:：]\s*[*_]*\s*$/.test(line))) { titled = true; continue; }
    const aside = /^\s*[*_]*[([]([^)\]]+)[)\]][*_]*\s*$/.exec(line);
    const l = label(line);
    if (aside && !(l && !VISUAL.test(l.name) && !SCREEN.test(l.name))) { const before: Field = field; field = 'visual'; put(aside[1]!.trim()); field = before; continue; }
    if (l) {
      const inner = VISUAL.test(l.name) ? 'visual' as const : SCREEN.test(l.name) ? 'on_screen' as const : null;
      const kind = inner ? null : HOOK.test(l.name) ? 'hook' as const : CTA.test(l.name) ? 'cta' as const : SECTION.test(l.name) ? 'section' as const : null;
      if (kind && !(kind === 'section' && /^(?:ال)?سكربت/.test(l.name) && now && !now.spoken)) { labelled = true; out.push(now = part(kind)); field = 'spoken'; put(quoted(l.rest)); continue; }
      if (inner) { labelled = true; field = inner; put(quoted(l.rest)); continue; }
      if (SPOKEN.test(l.name) && /[:：]/.test(line)) { labelled = true; field = 'spoken'; put(quoted(l.rest)); continue; }
    }
    put(quoted(line));
  }
  return labelled ? out : null;
}

function fromParagraphs(lines: string[]): Part[] {
  let blocks = lines.join('\n').split(/\n\s*\n/).map((b) => b.split('\n').filter((l) => !/^[\s\-_*=—]+$/.test(l)).map(clean).join('\n').trim()).filter(Boolean);
  if (blocks.length === 1) blocks = blocks[0]!.split('\n');
  return blocks.map((spoken, i) => ({ ...part(i === 0 ? 'hook' : i === blocks.length - 1 && i > 1 ? 'cta' : 'section'), spoken }));
}

function fromTable(lines: string[]): Part[] {
  const rows = lines.filter((l) => /^\s*\|.*\|\s*$/.test(l)).map((l) => l.trim().slice(1, -1).split('|').map((c) => clean(c.replace(/<br\s*\/?>/gi, '\n'))));
  const head = rows[0]!; const at = (r: RegExp) => head.findIndex((h) => r.test(bare(h)));
  const screen = head.findIndex((h) => /شاشة|on[- ]?screen|overlay/i.test(h)); const visual = at(/^(?:ال)?(?:مشهد|لقط|بصر|صور|تصوير)|visual|shot|scene|b-?roll/iu);
  const spoken = head.findIndex((h, i) => i !== screen && i !== visual && /كلام|صوت|نص|حچي|تعليق|سكربت|voice|audio|script|spoken|say/i.test(h));
  if (spoken < 0) return [];
  const data = rows.slice(1).filter((r) => !r.every((c) => /^[:\-\s]*$/.test(c)));
  const outside = lines.filter((l) => !/^\s*\|.*\|\s*$/.test(l) && l.trim() && !/^[\s\-_*=—#]+$/.test(l)).map(clean);
  const out = data.map((r) => {
    const names = r.filter((_, i) => ![spoken, screen, visual].includes(i)).map(bare);
    return { ...part(names.some((n) => HOOK.test(n)) ? 'hook' : names.some((n) => CTA.test(n)) ? 'cta' : 'section'), spoken: quoted(r[spoken] ?? ''),
      on_screen: screen >= 0 && quoted(r[screen] ?? '') || null, visuals: visual >= 0 && r[visual] ? [shot(r[visual]!)] : [] };
  });
  if (outside.length && out[0]) out[0].visuals.push({ type: 'broll', cue: `ملاحظات السكربت: ${outside.join(' / ')}`.slice(0, 1500) });
  return out;
}
