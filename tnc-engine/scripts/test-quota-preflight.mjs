/**
 * Offline verification for FREE_ONLY preflight + concurrent Neuron caps.
 * Run: node ./scripts/test-quota-preflight.mjs
 */
import assert from 'node:assert/strict';

const TNC_CAP = 1500;
const QWEN_RATES = { input: 40909, output: 290909 };

function estimateTokensFromText(text) {
  const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  const other = Math.max(text.length - cjk, 0);
  return Math.max(1, Math.ceil(cjk / 1.5 + other / 4));
}

function estimateWorkersAiNeurons(promptTokens, completionTokens) {
  return (
    (promptTokens / 1_000_000) * QWEN_RATES.input +
    (completionTokens / 1_000_000) * QWEN_RATES.output
  );
}

function estimateWorstCase({ promptText, maxTokens, already }) {
  const promptTokens = estimateTokensFromText(promptText);
  const raw = estimateWorkersAiNeurons(promptTokens, maxTokens);
  const neurons = Math.ceil(raw * 1.1 * 1000) / 1000;
  const wouldIncurPaidSpend = already + neurons > TNC_CAP + 1e-9;
  return { promptTokens, neurons, wouldIncurPaidSpend };
}

function canReserveAtomically(snap, amount) {
  return snap.reserved + snap.committed + amount <= snap.limit + 1e-9;
}

function applyAtomicReserve(snap, amount) {
  if (!canReserveAtomically(snap, amount)) return false;
  snap.reserved += amount;
  return true;
}

const FREE_ALLOW = new Set([
  '@cf/qwen/qwen3.8-27b',
  'llama-3.1-8b-instant',
  'meta-llama/llama-3.2-3b-instruct:free',
  'gemini-2.0-flash',
]);

function isWhitelisted(provider, model) {
  if (provider === 'openrouter' && /:free$/i.test(model)) return true;
  return FREE_ALLOW.has(model);
}

// --- whitelist ---
assert.equal(isWhitelisted('workers_ai', '@cf/qwen/qwen3.8-27b'), true);
assert.equal(isWhitelisted('groq', 'llama-3.1-8b-instant'), true);
assert.equal(isWhitelisted('openrouter', 'openai/gpt-4o'), false);
assert.equal(isWhitelisted('openrouter', 'qwen/qwen3:free'), true);
assert.equal(isWhitelisted('groq', 'openai/gpt-4o'), false);

function isPaidRoute(provider, model) {
  if (provider === 'openrouter') return !/:free$/i.test(model);
  if (provider === 'nvidia') return true;
  return !isWhitelisted(provider, model);
}
assert.equal(isPaidRoute('openrouter', 'openai/gpt-4o'), true);
assert.equal(isPaidRoute('openrouter', 'qwen/qwen3:free'), false);
assert.equal(isPaidRoute('groq', 'llama-3.1-8b-instant'), false);

// Unknown failed usage must conservatively keep the full reserved amount (no truncate/release).
function settleUnknown(reserved) {
  return { committed: reserved, released: 0, mode: 'committed_conservative' };
}
function settleActualNoTruncate(reserved, actual) {
  // Never clamp actual down to reserved — that was the truncation bug.
  return { committed: actual, released: reserved, mode: 'committed' };
}
const unk = settleUnknown(303.93);
assert.equal(unk.mode, 'committed_conservative');
assert.equal(unk.committed, 303.93);
const over = settleActualNoTruncate(200, 250);
assert.equal(over.committed, 250);

// --- worst-case before call ---
const prompt = '請將以下新聞改寫成 TNC 風格：'.repeat(40);
const worst = estimateWorstCase({ promptText: prompt, maxTokens: 900, already: 0 });
assert.ok(worst.neurons > 40, 'worst-case must exceed old fixed 40 reserve');
assert.equal(worst.wouldIncurPaidSpend, false);
const nearCap = estimateWorstCase({
  promptText: prompt,
  maxTokens: 900,
  already: TNC_CAP - 1,
});
assert.equal(nearCap.wouldIncurPaidSpend, true, 'must block before API when worst-case exceeds cap');

// --- concurrent reserves cannot break cap ---
const snap = { reserved: 0, committed: 0, limit: TNC_CAP };
const perCall = worst.neurons;
let accepted = 0;
let rejected = 0;
const concurrent = 32;
for (let i = 0; i < concurrent; i++) {
  if (applyAtomicReserve(snap, perCall)) accepted += 1;
  else rejected += 1;
}
assert.ok(accepted >= 1);
assert.ok(rejected >= 1, 'some concurrent reserves must fail near the cap');
assert.ok(
  snap.reserved + snap.committed <= snap.limit + 1e-9,
  `concurrent reserved ${snap.reserved} exceeded limit ${snap.limit}`,
);
assert.ok(accepted * perCall <= TNC_CAP + 1e-6);

// Commit actual lower than reserved, then ensure another reserve still respects remaining.
snap.committed += Math.min(perCall * 0.5, snap.reserved);
snap.reserved = Math.max(0, snap.reserved - perCall);
while (applyAtomicReserve(snap, perCall)) {
  /* fill remaining */
}
assert.ok(snap.reserved + snap.committed <= snap.limit + 1e-9);

console.log(
  JSON.stringify(
    {
      ok: true,
      worstCaseNeurons: Number(worst.neurons.toFixed(3)),
      concurrentAccepted: accepted,
      concurrentRejected: rejected,
      finalReserved: Number(snap.reserved.toFixed(3)),
      finalCommitted: Number(snap.committed.toFixed(3)),
      limit: snap.limit,
    },
    null,
    2,
  ),
);
