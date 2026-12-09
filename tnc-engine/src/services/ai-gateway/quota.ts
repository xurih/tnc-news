import { getSetting, setSetting } from '../../db/settings';
import type { Env } from '../../env';
import { newId, nowIso } from '../../http';
import { TNC_WORKERS_AI_NEURON_CAP } from './pricing';
import { AiQuotaPausedError } from './types';

export function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Parse numeric settings; empty → fallback. Explicit 0 is preserved (not overwritten). */
export function parseNumberSetting(raw: string | null | undefined, fallback: number): number {
  if (raw === null || raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

async function ensureQuotaRow(env: Env, day: string): Promise<void> {
  // Never allow TNC to reserve above the isolation cap (default 1500), even if misconfigured higher.
  const configuredNeurons = parseNumberSetting(
    await getSetting(env, 'workers_ai_daily_neuron_limit', String(TNC_WORKERS_AI_NEURON_CAP)),
    TNC_WORKERS_AI_NEURON_CAP,
  );
  const neuronLimit = Math.min(Math.max(0, configuredNeurons), TNC_WORKERS_AI_NEURON_CAP);
  const callsLimit = parseNumberSetting(await getSetting(env, 'ai_daily_limit', '200'), 200);
  // Critical: cost limit 0 must mean $0 (no paid spend), not fall back to 5.
  const costLimit = parseNumberSetting(await getSetting(env, 'ai_daily_cost_limit_usd', '0'), 0);
  const ts = nowIso();

  await env.DB.prepare(
    `INSERT INTO ai_quota_day (
      day, neurons_reserved, neurons_committed, neurons_limit,
      calls_reserved, calls_committed, calls_limit,
      cost_reserved_usd, cost_committed_usd, cost_limit_usd, updated_at
    ) VALUES (?, 0, 0, ?, 0, 0, ?, 0, 0, ?, ?)
    ON CONFLICT(day) DO UPDATE SET
      neurons_limit = excluded.neurons_limit,
      calls_limit = excluded.calls_limit,
      cost_limit_usd = excluded.cost_limit_usd,
      updated_at = excluded.updated_at`,
  )
    .bind(day, neuronLimit, callsLimit, costLimit, ts)
    .run();
}

export interface QuotaSnapshot {
  day: string;
  neuronsReserved: number;
  neuronsCommitted: number;
  neuronsLimit: number;
  callsReserved: number;
  callsCommitted: number;
  callsLimit: number;
  costReservedUsd: number;
  costCommittedUsd: number;
  costLimitUsd: number;
}

export async function getQuotaSnapshot(env: Env): Promise<QuotaSnapshot> {
  const day = todayUtc();
  await ensureQuotaRow(env, day);
  const row = await env.DB.prepare('SELECT * FROM ai_quota_day WHERE day = ?')
    .bind(day)
    .first<{
      day: string;
      neurons_reserved: number;
      neurons_committed: number;
      neurons_limit: number;
      calls_reserved: number;
      calls_committed: number;
      calls_limit: number;
      cost_reserved_usd: number;
      cost_committed_usd: number;
      cost_limit_usd: number;
    }>();
  if (!row) {
    throw new Error('ai_quota_day missing after ensure');
  }
  return {
    day: row.day,
    neuronsReserved: row.neurons_reserved,
    neuronsCommitted: row.neurons_committed,
    neuronsLimit: row.neurons_limit,
    callsReserved: row.calls_reserved,
    callsCommitted: row.calls_committed,
    callsLimit: row.calls_limit,
    costReservedUsd: row.cost_reserved_usd,
    costCommittedUsd: row.cost_committed_usd,
    costLimitUsd: row.cost_limit_usd,
  };
}

export interface Reservation {
  id: string;
  day: string;
  neurons: number;
  calls: number;
  costUsd: number;
}

/**
 * Atomically reserve quota. Fails if concurrent callers would exceed limits.
 * FREE_ONLY_MODE: cost reservation must stay at 0 billable.
 */
export async function reserveQuota(
  env: Env,
  estimate: { neurons: number; calls?: number; costUsd?: number },
): Promise<Reservation> {
  const day = todayUtc();
  await ensureQuotaRow(env, day);
  const freeOnly = (await getSetting(env, 'free_only_mode', 'true')) !== 'false';
  const neurons = Math.max(0, estimate.neurons);
  const calls = Math.max(1, estimate.calls ?? 1);
  const costUsd = freeOnly ? 0 : Math.max(0, estimate.costUsd ?? 0);
  const id = newId('aqr');
  const ts = nowIso();

  // Conditional UPDATE = atomic CAS under D1 single-statement semantics.
  const result = await env.DB.prepare(
    `UPDATE ai_quota_day SET
       neurons_reserved = neurons_reserved + ?,
       calls_reserved = calls_reserved + ?,
       cost_reserved_usd = cost_reserved_usd + ?,
       updated_at = ?
     WHERE day = ?
       AND neurons_reserved + neurons_committed + ? <= neurons_limit
       AND calls_reserved + calls_committed + ? <= calls_limit
       AND cost_reserved_usd + cost_committed_usd + ? <= cost_limit_usd + 1e-9`,
  )
    .bind(neurons, calls, costUsd, ts, day, neurons, calls, costUsd)
    .run();

  if (!result.meta.changes) {
    const snap = await getQuotaSnapshot(env);
    throw new AiQuotaPausedError(
      `AI free quota exhausted or concurrent reserve failed ` +
        `(neurons ${snap.neuronsReserved + snap.neuronsCommitted}/${snap.neuronsLimit}, ` +
        `calls ${snap.callsReserved + snap.callsCommitted}/${snap.callsLimit}, ` +
        `cost $${snap.costReservedUsd + snap.costCommittedUsd}/$${snap.costLimitUsd}). ` +
        `Editing paused; items remain queued. No paid spend.`,
    );
  }

  await setSetting(env, 'ai_last_reservation_id', id);
  return { id, day, neurons, calls, costUsd };
}

/** Commit reservation with actual usage (may be lower than reserved). */
export async function commitReservation(
  env: Env,
  reservation: Reservation,
  actual: { neurons: number; calls?: number; costUsd?: number },
): Promise<void> {
  const freeOnly = (await getSetting(env, 'free_only_mode', 'true')) !== 'false';
  const actualNeurons = Math.max(0, actual.neurons);
  const actualCalls = Math.max(1, actual.calls ?? 1);
  const actualCost = freeOnly ? 0 : Math.max(0, actual.costUsd ?? 0);
  const ts = nowIso();

  // Release reserved amounts, then add committed actuals.
  await env.DB.prepare(
    `UPDATE ai_quota_day SET
       neurons_reserved = CASE WHEN neurons_reserved > ? THEN neurons_reserved - ? ELSE 0 END,
       calls_reserved = CASE WHEN calls_reserved > ? THEN calls_reserved - ? ELSE 0 END,
       cost_reserved_usd = CASE WHEN cost_reserved_usd > ? THEN cost_reserved_usd - ? ELSE 0 END,
       neurons_committed = neurons_committed + ?,
       calls_committed = calls_committed + ?,
       cost_committed_usd = cost_committed_usd + ?,
       updated_at = ?
     WHERE day = ?`,
  )
    .bind(
      reservation.neurons,
      reservation.neurons,
      reservation.calls,
      reservation.calls,
      reservation.costUsd,
      reservation.costUsd,
      actualNeurons,
      actualCalls,
      actualCost,
      ts,
      reservation.day,
    )
    .run();

  // Keep legacy settings in sync for Newsroom cards.
  const snap = await getQuotaSnapshot(env);
  await setSetting(env, 'ai_calls_day', snap.day);
  await setSetting(env, 'ai_calls_today', String(snap.callsCommitted));
  await setSetting(env, 'ai_cost_day', snap.day);
  await setSetting(env, 'ai_cost_usd_today', String(Number(snap.costCommittedUsd.toFixed(6))));
}

/** Release reservation on failure without committing usage. */
export async function releaseReservation(env: Env, reservation: Reservation): Promise<void> {
  const ts = nowIso();
  await env.DB.prepare(
    `UPDATE ai_quota_day SET
       neurons_reserved = CASE WHEN neurons_reserved > ? THEN neurons_reserved - ? ELSE 0 END,
       calls_reserved = CASE WHEN calls_reserved > ? THEN calls_reserved - ? ELSE 0 END,
       cost_reserved_usd = CASE WHEN cost_reserved_usd > ? THEN cost_reserved_usd - ? ELSE 0 END,
       updated_at = ?
     WHERE day = ?`,
  )
    .bind(
      reservation.neurons,
      reservation.neurons,
      reservation.calls,
      reservation.calls,
      reservation.costUsd,
      reservation.costUsd,
      ts,
      reservation.day,
    )
    .run();
}

export type SettleOutcome = 'committed' | 'committed_conservative' | 'released';

/**
 * Settle a reservation after a provider call.
 * - known usage → commit full actual (never truncate; under-reserve is corrected by committing more)
 * - unknown usage after a call was attempted → conservatively commit the full reserved worst-case
 * - no call / cancelled before invoke → release
 */
export async function settleReservation(
  env: Env,
  reservation: Reservation,
  actual: { neurons: number; calls?: number; costUsd?: number } | null,
  opts?: { unknownAfterCall?: boolean },
): Promise<SettleOutcome> {
  const freeOnly = (await getSetting(env, 'free_only_mode', 'true')) !== 'false';

  if (opts?.unknownAfterCall) {
    await commitReservation(env, reservation, {
      neurons: reservation.neurons,
      calls: reservation.calls,
      costUsd: freeOnly ? 0 : reservation.costUsd,
    });
    return 'committed_conservative';
  }

  if (!actual) {
    await releaseReservation(env, reservation);
    return 'released';
  }

  // Do NOT clamp actual below/above reserved — truncation under-counts real spend.
  await commitReservation(env, reservation, {
    neurons: Math.max(0, actual.neurons),
    calls: Math.max(1, actual.calls ?? 1),
    costUsd: freeOnly ? 0 : Math.max(0, actual.costUsd ?? 0),
  });
  return 'committed';
}

/**
 * Pure concurrency helper used by tests: simulates the D1 CAS reserve condition.
 * Returns false when a concurrent reserve would break the limit.
 */
export function canReserveAtomically(
  snap: { reserved: number; committed: number; limit: number },
  amount: number,
): boolean {
  if (amount < 0) return false;
  return snap.reserved + snap.committed + amount <= snap.limit + 1e-9;
}

export function applyAtomicReserve(
  snap: { reserved: number; committed: number; limit: number },
  amount: number,
): boolean {
  if (!canReserveAtomically(snap, amount)) return false;
  snap.reserved += amount;
  return true;
}
