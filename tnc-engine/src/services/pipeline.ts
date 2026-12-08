import { writeAudit, writeJobRun } from '../db/audit';
import { createArticle, findByFingerprint } from '../db/articles';
import { bumpMetric } from '../db/metrics';
import { getSetting, isEmergencyStopped, setSetting } from '../db/settings';
import type { Env } from '../env';
import { newId, nowIso } from '../http';
import { editStoryWithAi } from './ai-edit';
import { runCollection } from './collect';
import { publishArticle } from './publish';

interface SourceItemRow {
  id: string;
  source_id: string;
  title: string;
  summary: string | null;
  url: string | null;
  fingerprint: string;
  raw_json: string | null;
  is_test: number;
}

async function loadSourceMeta(env: Env, sourceId: string) {
  return (
    (await env.DB.prepare('SELECT name, license, category_hint FROM sources WHERE id = ?')
      .bind(sourceId)
      .first<{ name: string; license: string | null; category_hint: string | null }>()) || {
      name: sourceId,
      license: null,
      category_hint: null,
    }
  );
}

export async function runPipeline(
  env: Env,
  mode: 'live' | 'test',
): Promise<Record<string, unknown>> {
  if (await isEmergencyStopped(env)) {
    return { ok: false, reason: 'emergency_stop' };
  }

  const runId = newId('run');
  const startedAt = nowIso();
  await env.DB.prepare(
    `INSERT INTO pipeline_runs (id, mode, status, started_at) VALUES (?, ?, 'running', ?)`,
  )
    .bind(runId, mode, startedAt)
    .run();

  const stats = {
    collected: 0,
    deduped: 0,
    edited: 0,
    published: 0,
    threadsPosted: 0,
    failed: 0,
    reviewHeld: 0,
  };

  try {
    const collect = await runCollection(env, mode);
    stats.collected = collect.inserted;
    stats.deduped = collect.deduped;

    const pending = await env.DB.prepare(
      `SELECT * FROM source_items WHERE status = 'new' ORDER BY fetched_at ASC LIMIT 8`,
    ).all<SourceItemRow>();

    for (const item of pending.results ?? []) {
      try {
        const existing = await findByFingerprint(env, item.fingerprint);
        if (existing) {
          stats.deduped += 1;
          await bumpMetric(env, 'deduped', 1);
          await env.DB.prepare(
            `UPDATE source_items SET status = 'deduped', article_id = ?, updated_at = ? WHERE id = ?`,
          )
            .bind(existing.id, nowIso(), item.id)
            .run();
          continue;
        }

        const meta = await loadSourceMeta(env, item.source_id);
        const edited = await editStoryWithAi(env, {
          title: item.title,
          summary: item.summary || '',
          url: item.url,
          sourceName: meta.name,
          license: meta.license,
          categoryHint: meta.category_hint,
        });
        stats.edited += 1;

        const isTest = mode === 'test' || item.is_test === 1;
        const status = edited.needsReview || edited.riskLevel === 'high' ? 'review' : 'draft';
        const article = await createArticle(env, {
          title: edited.title,
          excerpt: edited.excerpt,
          content: `${edited.content}\n\n【來源】${edited.sourceAttribution}${item.url ? `\n${item.url}` : ''}`,
          category: edited.category,
          tags: edited.tags,
          sourceName: meta.name,
          sourceUrl: item.url,
          author: 'TNC 編輯',
          status,
          sensitive: edited.needsReview,
          isTest,
          riskLevel: edited.riskLevel,
          fingerprint: item.fingerprint,
          pipelineRunId: runId,
        });

        await env.DB.prepare(
          `UPDATE source_items SET status = 'edited', article_id = ?, updated_at = ? WHERE id = ?`,
        )
          .bind(article.id, nowIso(), item.id)
          .run();

        const masterOn = (await getSetting(env, 'auto_publish_master', 'false')) === 'true';
        const allowPublish = mode === 'test' || masterOn;

        if (!allowPublish) {
          continue;
        }

        if (article.status === 'review') {
          stats.reviewHeld += 1;
          continue;
        }

        // Quality gate: require content + source attribution.
        if (!article.content.includes('【來源】') || article.content.length < 80) {
          stats.failed += 1;
          await bumpMetric(env, 'failed', 1);
          continue;
        }

        const published = await publishArticle(env, article.id);
        stats.published += 1;
        await bumpMetric(env, 'published', 1);
        if (published.threadsQueued || published.socialPostId) {
          // actual threads_posted metric increments when job succeeds
        }

        await env.DB.prepare(
          `UPDATE source_items SET status = 'published', updated_at = ? WHERE id = ?`,
        )
          .bind(nowIso(), item.id)
          .run();
      } catch (error) {
        stats.failed += 1;
        await bumpMetric(env, 'failed', 1);
        await env.DB.prepare(
          `UPDATE source_items SET status = 'failed', updated_at = ? WHERE id = ?`,
        )
          .bind(nowIso(), item.id)
          .run();
        await writeJobRun(env, 'pipeline_item_failed', 'failed', {
          itemId: item.id,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }

    await env.DB.prepare(
      `UPDATE pipeline_runs SET status = ?, collected = ?, deduped = ?, edited = ?, published = ?,
       threads_posted = ?, failed = ?, detail_json = ?, finished_at = ? WHERE id = ?`,
    )
      .bind(
        'ok',
        stats.collected,
        stats.deduped,
        stats.edited,
        stats.published,
        stats.threadsPosted,
        stats.failed,
        JSON.stringify({ mode, reviewHeld: stats.reviewHeld }),
        nowIso(),
        runId,
      )
      .run();

    await setSetting(env, 'last_pipeline_run_at', nowIso());
    await setSetting(env, 'last_pipeline_status', 'ok');
    const interval = Number(await getSetting(env, 'collect_interval_minutes', '5')) || 5;
    await setSetting(
      env,
      'next_pipeline_at',
      new Date(Date.now() + interval * 60_000).toISOString(),
    );
    await writeAudit(env, 'pipeline_run', { runId, mode, stats });
    await writeJobRun(env, 'run_pipeline', 'ok', { runId, mode, stats });
    return { ok: true, runId, mode, stats };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await env.DB.prepare(
      `UPDATE pipeline_runs SET status = 'failed', detail_json = ?, finished_at = ? WHERE id = ?`,
    )
      .bind(JSON.stringify({ message }), nowIso(), runId)
      .run();
    await setSetting(env, 'last_pipeline_status', 'failed');
    await writeJobRun(env, 'run_pipeline', 'failed', { runId, message });
    return { ok: false, runId, mode, error: message };
  }
}
