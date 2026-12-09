/** Rough token estimate when provider does not return usage. */
export function estimateTokensFromText(text: string): number {
  // CJK-heavy: ~1.5 chars/token; Latin: ~4 chars/token. Blend.
  const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  const other = Math.max(text.length - cjk, 0);
  return Math.max(1, Math.ceil(cjk / 1.5 + other / 4));
}
