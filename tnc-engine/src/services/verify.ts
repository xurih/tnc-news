import type { Env } from '../env';
import { newId, nowIso } from '../http';
import { eventKeyFromTitle, sameEvent, semanticTokens, tokenOverlap } from '../util/event-key';

export type VerificationStatus = 'unverified' | 'partial' | 'verified' | 'rejected';

export interface SourceMeta {
  id: string;
  name: string;
  reuse_policy: string | null;
  license: string | null;
  sector: string | null;
}

export interface VerifyResult {
  eventId: string;
  eventKey: string;
  status: VerificationStatus;
  sourceCount: number;
  independentSources: string[];
  canPublish: boolean;
  reason: string;
}

async function loadSourceMeta(env: Env, sourceId: string): Promise<SourceMeta> {
  const row = await env.DB.prepare(
    `SELECT id, name, reuse_policy, license, sector FROM sources WHERE id = ?`,
  )
    .bind(sourceId)
    .first<SourceMeta>();
  return (
    row || {
      id: sourceId,
      name: sourceId,
      reuse_policy: 'headline_only',
      license: null,
      sector: null,
    }
  );
}

function isPrimaryPublishable(policy: string | null | undefined): boolean {
  return policy === 'ogdl' || policy === 'attribution_summary' || policy === 'internal';
}

/** Merge item into events table; return verification decision based on multi-source evidence. */
export async function attachToEvent(
  env: Env,
  item: {
    id: string;
    source_id: string;
    title: string;
    published_at: string | null;
    is_test: number;
  },
  opts: { minSources: number },
): Promise<VerifyResult> {
  const dayHint = (item.published_at || nowIso()).slice(0, 10);
  const eventKey = await eventKeyFromTitle(item.title, dayHint);
  const ts = nowIso();
  const meta = await loadSourceMeta(env, item.source_id);

  let event = await env.DB.prepare('SELECT * FROM events WHERE event_key = ?')
    .bind(eventKey)
    .first<{
      id: string;
      source_count: number;
      verification_status: string;
      is_test: number;
      title_canonical: string;
    }>();

  // Fuzzy attach: find recent events with high token overlap (same test/prod lane).
  if (!event) {
    const recent = await env.DB.prepare(
      `SELECT id, event_key, title_canonical, source_count, verification_status, is_test
       FROM events WHERE is_test = ? AND updated_at > datetime('now', '-2 days')
       ORDER BY updated_at DESC LIMIT 40`,
    )
      .bind(item.is_test ? 1 : 0)
      .all<{
        id: string;
        event_key: string;
        title_canonical: string;
        source_count: number;
        verification_status: string;
        is_test: number;
      }>();

    for (const cand of recent.results ?? []) {
      if (sameEvent(item.title, cand.title_canonical)) {
        event = cand;
        break;
      }
    }
  }

  if (!event) {
    const id = newId('evt');
    await env.DB.prepare(
      `INSERT INTO events (
        id, event_key, title_canonical, first_seen_at, source_count,
        verification_status, article_id, is_test, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 1, 'unverified', NULL, ?, ?, ?)`,
    )
      .bind(id, eventKey, item.title, ts, item.is_test ? 1 : 0, ts, ts)
      .run();
    event = {
      id,
      source_count: 1,
      verification_status: 'unverified',
      is_test: item.is_test ? 1 : 0,
      title_canonical: item.title,
    };
  }

  await env.DB.prepare(
    `INSERT OR IGNORE INTO event_sources (event_id, source_item_id, source_id) VALUES (?, ?, ?)`,
  )
    .bind(event.id, item.id, item.source_id)
    .run();

  const linked = await env.DB.prepare(
    `SELECT DISTINCT es.source_id, s.reuse_policy, s.name
     FROM event_sources es
     LEFT JOIN sources s ON s.id = es.source_id
     WHERE es.event_id = ?`,
  )
    .bind(event.id)
    .all<{ source_id: string; reuse_policy: string | null; name: string | null }>();

  const sources = linked.results ?? [];
  const independent = [...new Set(sources.map((s) => s.source_id))];
  const primaryCount = sources.filter((s) => isPrimaryPublishable(s.reuse_policy)).length;
  const hasOgdl = sources.some((s) => s.reuse_policy === 'ogdl');
  const multiIndependent = independent.length >= opts.minSources;

  let status: VerificationStatus = 'unverified';
  let canPublish = false;
  let reason = 'single_source_unverified';

  // Real verification rules (not word-count / attribution heuristics):
  // 1) Government OGDL primary source alone may publish (official bulletin).
  // 2) Otherwise require >= minSources independent sources agreeing on the event.
  // 3) headline_only sources never authorize primary publish by themselves.
  if (hasOgdl && isPrimaryPublishable(meta.reuse_policy)) {
    status = independent.length >= 2 ? 'verified' : 'partial';
    canPublish = true;
    reason = independent.length >= 2 ? 'ogdl_plus_corroboration' : 'ogdl_official_bulletin';
  } else if (multiIndependent && primaryCount >= 1) {
    status = 'verified';
    canPublish = true;
    reason = `multi_source_${independent.length}`;
  } else if (multiIndependent) {
    status = 'partial';
    canPublish = false;
    reason = 'multi_source_but_no_publishable_primary';
  } else if (!isPrimaryPublishable(meta.reuse_policy)) {
    status = 'unverified';
    canPublish = false;
    reason = 'headline_only_reference';
  } else {
    status = 'partial';
    canPublish = false;
    reason = 'awaiting_corroboration';
  }

  await env.DB.prepare(
    `UPDATE events SET source_count = ?, verification_status = ?, updated_at = ? WHERE id = ?`,
  )
    .bind(independent.length, status, ts, event.id)
    .run();

  await env.DB.prepare(`UPDATE source_items SET event_key = ?, updated_at = ? WHERE id = ?`)
    .bind(eventKey, ts, item.id)
    .run();

  return {
    eventId: event.id,
    eventKey,
    status,
    sourceCount: independent.length,
    independentSources: independent,
    canPublish,
    reason,
  };
}

export function explainSimilarity(a: string, b: string): { overlap: number; tokensA: string[]; tokensB: string[] } {
  const tokensA = semanticTokens(a);
  const tokensB = semanticTokens(b);
  return { overlap: tokenOverlap(tokensA, tokensB), tokensA, tokensB };
}
