import { writeAudit, writeJobRun } from '../db/audit';
import type { Env } from '../env';
import { nowIso } from '../http';

/** Purge test-lane content so acceptance runs never pollute public site or prod tables. */
export async function cleanupTestLane(env: Env): Promise<Record<string, unknown>> {
  const ts = nowIso();

  const articles = await env.DB.prepare(
    `SELECT id, slug, status FROM articles WHERE is_test = 1`,
  ).all<{ id: string; slug: string; status: string }>();
  const articleIds = (articles.results ?? []).map((a) => a.id);

  let socialCleared = 0;
  for (const id of articleIds) {
    const r = await env.DB.prepare(`DELETE FROM social_posts WHERE article_id = ?`).bind(id).run();
    socialCleared += r.meta.changes || 0;
  }

  await env.DB.prepare(
    `UPDATE articles SET status = 'retracted', pinned = 0, updated_at = ? WHERE is_test = 1 AND status = 'published'`,
  )
    .bind(ts)
    .run();

  const deletedArticles = await env.DB.prepare(`DELETE FROM articles WHERE is_test = 1`).run();
  const deletedItems = await env.DB.prepare(`DELETE FROM source_items WHERE is_test = 1`).run();
  const deletedEvents = await env.DB.prepare(`DELETE FROM events WHERE is_test = 1`).run();
  await env.DB.prepare(
    `DELETE FROM event_sources WHERE event_id NOT IN (SELECT id FROM events)`,
  ).run();

  // Ensure public feed has no leftover test rows (defense in depth).
  const publicTest = await env.DB.prepare(
    `SELECT COUNT(*) AS c FROM articles WHERE status = 'published' AND COALESCE(is_test,0) = 1`,
  ).first<{ c: number }>();

  const result = {
    retractedThenDeletedArticles: deletedArticles.meta.changes || 0,
    deletedSourceItems: deletedItems.meta.changes || 0,
    deletedEvents: deletedEvents.meta.changes || 0,
    socialCleared,
    remainingPublicTestArticles: publicTest?.c || 0,
    clearedAt: ts,
  };

  await writeAudit(env, 'cleanup_test_lane', result, 'admin');
  await writeJobRun(env, 'cleanup_test_lane', 'ok', result);
  return result;
}
