import { normalize } from './text.ts';

export type Rule = {
  id: number; pattern: string; match_mode: 'word' | 'word_with_prefixes' | 'phrase' | 'regex';
  action: 'replace' | 'block' | 'warn'; replacement: string | null; platform: string | null; enabled: number;
};
export type Hit = { rule_id: number; action: Rule['action']; found: string; replacement: string | null; index: number };

const PREFIX = '(?:[وف]?(?:لل|[بكل]?(?:ال)?))';
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function compile(rule: Pick<Rule, 'pattern' | 'match_mode'>): RegExp {
  if (rule.match_mode === 'regex') return new RegExp(rule.pattern, 'gu');
  const body = escape(normalize(rule.pattern.trim()).norm).replace(/\s+/g, '\\s+');
  if (!body) throw new Error('empty pattern');
  const prefix = rule.match_mode === 'word_with_prefixes' ? `(?<prefix>${PREFIX})` : '';
  return new RegExp(`(?<![\\p{L}\\p{N}])${prefix}${body}(?![\\p{L}\\p{N}])`, 'gu');
}

function find(text: string, rule: Rule): (Hit & { end: number })[] {
  const { norm, map } = normalize(text);
  return [...norm.matchAll(compile(rule))].filter((m) => m[0]).map((m) => {
    const start = map[m.index]!;
    const end = map[m.index + m[0].length] ?? text.length;
    const replacement = rule.replacement === null ? null : (m.groups?.prefix ?? '') + rule.replacement;
    return { rule_id: rule.id, action: rule.action, found: text.slice(start, end), replacement, index: start, end };
  });
}

const relevant = (rules: Rule[], platform: string | null) =>
  rules.filter((r) => r.enabled && (r.platform === null || r.platform === platform))
    .sort((a, b) => b.pattern.length - a.pattern.length || a.id - b.id);

export function scan(text: string, rules: Rule[], platform: string | null = null): Hit[] {
  return relevant(rules, platform).flatMap((r) => find(text, r).map(({ end: _, ...h }) => h));
}

/** One pass per rule. If a replacement triggers another rule, the follow-up scan reports it instead of looping. */
export function applyRules(text: string, rules: Rule[], platform: string | null = null) {
  const replaced: Hit[] = [];
  for (const rule of relevant(rules, platform)) {
    if (rule.action !== 'replace') continue;
    for (const { end, ...hit } of find(text, rule).reverse()) {
      text = text.slice(0, hit.index) + hit.replacement + text.slice(end);
      replaced.push(hit);
    }
  }
  const remaining = scan(text, rules, platform);
  return { text, replaced, remaining, passed: remaining.every((h) => h.action === 'warn') };
}
