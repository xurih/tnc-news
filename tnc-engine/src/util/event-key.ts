import { normalizeTitle, sha256Hex } from './fingerprint';

const STOP = new Set([
  '的',
  '了',
  '與',
  '及',
  '和',
  '在',
  '於',
  '是',
  '有',
  '為',
  '將',
  '並',
  '等',
  '就',
  '都',
  '也',
  '對',
  '以',
  '後',
  '前',
  '中',
  '日',
  '年',
  '月',
  'today',
  'the',
  'a',
  'an',
  'of',
  'and',
  'to',
  'in',
  'on',
  'for',
]);

/** Extract semantic tokens for event clustering (not character-count heuristics). */
export function semanticTokens(title: string): string[] {
  const normalized = normalizeTitle(title)
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const parts = normalized.split(' ').filter(Boolean);
  const tokens: string[] = [];

  for (const part of parts) {
    if (STOP.has(part)) continue;
    if (/^\d+$/.test(part) && part.length < 4) continue;
    // Split long CJK strings into overlapping bigrams for fuzzy match.
    if (/[\u4e00-\u9fff]/.test(part) && part.length >= 4) {
      for (let i = 0; i < part.length - 1; i++) {
        tokens.push(part.slice(i, i + 2));
      }
    } else if (part.length >= 2) {
      tokens.push(part);
    }
  }

  return [...new Set(tokens)].slice(0, 24);
}

export function tokenOverlap(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const setB = new Set(b);
  let hit = 0;
  for (const t of a) if (setB.has(t)) hit += 1;
  return hit / Math.min(a.length, b.length);
}

export async function eventKeyFromTitle(title: string, dayHint?: string | null): Promise<string> {
  const tokens = semanticTokens(title).sort();
  const day = (dayHint || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const core = tokens.slice(0, 12).join('|') || normalizeTitle(title).slice(0, 40);
  return sha256Hex(`${day}|${core}`);
}

export function sameEvent(titleA: string, titleB: string, threshold = 0.45): boolean {
  return tokenOverlap(semanticTokens(titleA), semanticTokens(titleB)) >= threshold;
}
