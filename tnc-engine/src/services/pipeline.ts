import { writeAudit, writeJobRun } from '../db/audit';
import { createArticle, findByFingerprint, requireArticle, updateArticle } from '../db/articles';
import { bumpMetric } from '../db/metrics';
import { getSetting, isEmergencyStopped, setSetting } from '../db/settings';
import type { Env } from '../env';
import { newId, nowIso } from '../http';
import { AiQuotaPausedError, editStoryWithAi, looksTruncated } from './ai-edit';
import { runCollection } from './collect';
import { resolveCoverImage } from './media';
import { publishArticle } from './publish';
import { d1BudgetExceeded, loadRunBudget, trackD1 } from './resource-budget';
import { attachToEvent } from './verify';
import { isStale } from '../util/time';

interface SourceItemRow {
  id: string;
  source_id: string;
  title: string;
  summary: string | null;
  url: string | null;
  fingerprint: string;
  raw_json: string | null;
  is_test: number;
  published_at: string | null;
  event_key: string | null;
  image_url: string | null;
  image_license: string | null;
}

async function loadSourceMeta(env: Env, sourceId: string) {
  return (
    (await env.DB.prepare(
      `SELECT name, license, category_hint, reuse_policy, sector FROM sources WHERE id = ?`,
    )
      .bind(sourceId)
      .first<{
        name: string;
        license: string | null;
        category_hint: string | null;
        reuse_policy: string | null;
        sector: string | null;
      }>()) || {
      name: sourceId,
      license: null,
      category_hint: null,
      reuse_policy: 'headline_only',
      sector: null,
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

  const metricPrefix = mode === 'test' ? 'test_' : '';
  const stats = {
    collected: 0,
    deduped: 0,
    merged: 0,
    edited: 0,
    aiEdited: 0,
    templateEdited: 0,
    published: 0,
    threadsPosted: 0,
    failed: 0,
    reviewHeld: 0,
    staleSkipped: 0,
    unverifiedHeld: 0,
    aiPaused: 0,
  };

  try {
    const budget = await loadRunBudget(env);
    const collect = await runCollection(env, mode, {
      allDue: true,
      sourceLimit: budget.collectSourcesPerTick,
      concurrency: budget.collectConcurrency,
      retryMax: budget.collectRetryMax,
    });
    stats.collected = collect.inserted;
    stats.deduped = collect.deduped;
    stats.merged = collect.merged;
    trackD1(budget, 20 + collect.sources * 3);

    const maxAgeHours = Number(await getSetting(env, 'max_article_age_hours', '36')) || 36;
    const minSources = Number(await getSetting(env, 'min_sources_for_verify', '2')) || 2;

    // Prefer OGDL / attribution primaries over headline_only and HTML chrome leftovers.
    const pending = await env.DB.prepare(
      `SELECT si.* FROM source_items si
       LEFT JOIN sources s ON s.id = si.source_id
       WHERE si.status IN ('new', 'awaiting_ai') AND si.is_test = ?
       ORDER BY CASE si.status WHEN 'awaiting_ai' THEN 0 ELSE 1 END,
                CASE COALESCE(s.reuse_policy, '')
                  WHEN 'ogdl' THEN 0
                  WHEN 'attribution_summary' THEN 1
                  WHEN 'internal' THEN 2
                  ELSE 3
                END,
                COALESCE(si.published_at, si.fetched_at) DESC
       LIMIT ?`,
    )
      .bind(mode === 'test' ? 1 : 0, budget.pipelineItemsPerRun)
      .all<SourceItemRow>();
    trackD1(budget, 1);

    for (const item of pending.results ?? []) {
      try {
        if (d1BudgetExceeded(budget)) {
          await writeJobRun(env, 'pipeline_d1_budget', 'paused', {
            d1Used: budget.d1Used,
            limit: budget.d1StatementsSoftLimit,
          });
          break;
        }
        // Never treat stale source timestamps as breaking news.
        if (item.published_at && isStale(item.published_at, maxAgeHours)) {
          stats.staleSkipped += 1;
          await bumpMetric(env, `${metricPrefix}stale_skipped`, 1);
          await env.DB.prepare(
            `UPDATE source_items SET status = 'stale', updated_at = ? WHERE id = ?`,
          )
            .bind(nowIso(), item.id)
            .run();
          continue;
        }

        const existing = await findByFingerprint(env, item.fingerprint, mode === 'test');
        if (existing) {
          stats.deduped += 1;
          await bumpMetric(env, `${metricPrefix}deduped`, 1);
          await env.DB.prepare(
            `UPDATE source_items SET status = 'deduped', article_id = ?, updated_at = ? WHERE id = ?`,
          )
            .bind(existing.id, nowIso(), item.id)
            .run();
          continue;
        }

        const meta = await loadSourceMeta(env, item.source_id);

        // headline_only sources corroborate events but do not create primary articles.
        if (meta.reuse_policy === 'headline_only') {
          const verifyOnly = await attachToEvent(
            env,
            {
              id: item.id,
              source_id: item.source_id,
              title: item.title,
              published_at: item.published_at,
              is_test: item.is_test,
            },
            { minSources },
          );
          await env.DB.prepare(
            `UPDATE source_items SET status = 'reference', event_key = ?, updated_at = ? WHERE id = ?`,
          )
            .bind(verifyOnly.eventKey, nowIso(), item.id)
            .run();
          continue;
        }

        const verification = await attachToEvent(
          env,
          {
            id: item.id,
            source_id: item.source_id,
            title: item.title,
            published_at: item.published_at,
            is_test: item.is_test,
          },
          { minSources },
        );

        let edited;
        try {
          edited = await editStoryWithAi(env, {
            title: item.title,
            summary: item.summary || '',
            url: item.url,
            sourceName: meta.name,
            license: meta.license,
            categoryHint: meta.category_hint,
          });
        } catch (error) {
          if (error instanceof AiQuotaPausedError) {
            // Keep item queued; do not mark failed and do not incur paid AI spend.
            stats.aiPaused += 1;
            await bumpMetric(env, `${metricPrefix}ai_paused`, 1);
            await env.DB.prepare(
              `UPDATE source_items SET status = 'awaiting_ai', updated_at = ? WHERE id = ?`,
            )
              .bind(nowIso(), item.id)
              .run();
            await writeJobRun(env, 'ai_quota_paused', 'paused', {
              itemId: item.id,
              message: error.message,
            });
            break;
          }
          throw error;
        }
        // Quality gate: refuse nav scrapes / share-button chrome / entity garbage.
        const title = edited.title.trim();
        const body = edited.content.trim();
        const titleOk =
          title.length >= 10 &&
          !/&#\d+;|&#x[0-9a-f]+;/i.test(title) &&
          !/^(本院|公告|新聞|更多|回首頁)/.test(title) &&
          !/分享到|另開新視窗|facebook|twitter|google\+|列印本頁|友善列印/i.test(title) &&
          !/隱私權保護|資通安全政策|全球資訊網提供|網站導覽|無障礙/i.test(title) &&
          !/javascript:/i.test(body) &&
          !/CountCusOD|分享到twitter|分享到Facebook/i.test(body) &&
          body.length >= 60 &&
          !looksTruncated(body) &&
          // Reject items whose "detail URL" is not a real http(s) page.
          (!item.url || /^https?:\/\//i.test(item.url));
        if (!titleOk) {
          stats.failed += 1;
          await bumpMetric(env, `${metricPrefix}failed`, 1);
          await env.DB.prepare(
            `UPDATE source_items SET status = 'rejected_quality', updated_at = ? WHERE id = ?`,
          )
            .bind(nowIso(), item.id)
            .run();
          await writeJobRun(env, 'quality_gate', 'rejected', {
            itemId: item.id,
            title: title.slice(0, 80),
          });
          continue;
        }

        stats.edited += 1;
        if (edited.editorMode === 'ai') stats.aiEdited += 1;
        else stats.templateEdited += 1;

        const isTest = mode === 'test' || item.is_test === 1;
        const needsVerifyHold = !verification.canPublish && mode === 'live';
        const status =
          edited.needsReview || edited.riskLevel === 'high' || needsVerifyHold ? 'review' : 'draft';

        const article = await createArticle(env, {
          title: edited.title,
          excerpt: edited.excerpt,
          content: `${edited.content}\n\n【來源】 ${edited.sourceAttribution}${
            item.url && !edited.sourceAttribution.includes(item.url) ? ` ${item.url}` : ''
          }\n【查證】 ${verification.reason}（${verification.sourceCount} 來源）`,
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
          sourcePublishedAt: item.published_at,
          eventId: verification.eventId,
          verificationStatus: verification.status,
        });

        const cover = await resolveCoverImage(env, {
          title: article.title,
          category: article.category,
          sourceImageUrl: item.image_url,
          sourceImageLicense: item.image_license,
          reusePolicy: meta.reuse_policy,
          articleId: article.id,
        });
        await updateArticle(env, article.id, {
          coverUrl: cover.coverUrl,
          ogImage: cover.coverUrl,
          coverLicense: cover.coverLicense,
        });

        await env.DB.prepare(
          `UPDATE source_items SET status = 'edited', article_id = ?, updated_at = ? WHERE id = ?`,
        )
          .bind(article.id, nowIso(), item.id)
          .run();

        await env.DB.prepare(`UPDATE events SET article_id = ?, updated_at = ? WHERE id = ?`)
          .bind(article.id, nowIso(), verification.eventId)
          .run();

        const masterOn = (await getSetting(env, 'auto_publish_master', 'false')) === 'true';
        // Test mode may publish as is_test (isolated from public feed). Live needs master + verification.
        const allowPublish = mode === 'test' || (masterOn && verification.canPublish);

        if (!allowPublish) {
          if (!verification.canPublish) {
            stats.unverifiedHeld += 1;
            await bumpMetric(env, `${metricPrefix}unverified_held`, 1);
          }
          continue;
        }

        if (article.status === 'review') {
          stats.reviewHeld += 1;
          continue;
        }

        if (!article.content.includes('【來源】') || article.content.length < 80) {
          stats.failed += 1;
          await bumpMetric(env, `${metricPrefix}failed`, 1);
          continue;
        }

        const published = await publishArticle(env, article.id);
        stats.published += 1;
        await bumpMetric(env, `${metricPrefix}published`, 1);
        if (published.threadsQueued || published.socialPostId) {
          // threads_posted increments when job succeeds
        }

        await env.DB.prepare(
          `UPDATE source_items SET status = 'published', updated_at = ? WHERE id = ?`,
        )
          .bind(nowIso(), item.id)
          .run();
      } catch (error) {
        stats.failed += 1;
        await bumpMetric(env, `${metricPrefix}failed`, 1);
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

    // After new corroborating sources attach, publish drafts that were held earlier.
    const released = await publishHeldDrafts(env, mode, minSources);
    stats.published += released;
    if (released) await bumpMetric(env, `${metricPrefix}published`, released);

    await env.DB.prepare(
      `UPDATE pipeline_runs SET status = ?, collected = ?, deduped = ?, edited = ?, published = ?,
       threads_posted = ?, failed = ?, detail_json = ?, finished_at = ? WHERE id = ?`,
    )
      .bind(
        'ok',
        stats.collected,
        stats.deduped + stats.merged,
        stats.edited,
        stats.published,
        stats.threadsPosted,
        stats.failed,
        JSON.stringify({
          mode,
          reviewHeld: stats.reviewHeld,
          staleSkipped: stats.staleSkipped,
          unverifiedHeld: stats.unverifiedHeld,
          aiPaused: stats.aiPaused,
          aiEdited: stats.aiEdited,
          templateEdited: stats.templateEdited,
          merged: stats.merged,
          heldReleased: released,
          collectErrors: collect.errors,
        }),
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
    return { ok: true, runId, mode, stats, collectErrors: collect.errors };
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

/** Publish drafts that gained enough corroboration after later source ticks. */
async function publishHeldDrafts(env: Env, mode: 'live' | 'test', minSources: number): Promise<number> {
  if (mode === 'live') {
    const masterOn = (await getSetting(env, 'auto_publish_master', 'false')) === 'true';
    if (!masterOn) return 0;
  }

  const held = await env.DB.prepare(
    `SELECT a.id AS article_id, e.id AS event_id, e.source_count, e.verification_status
     FROM articles a
     JOIN events e ON e.article_id = a.id
     WHERE a.status IN ('draft', 'review')
       AND a.is_test = ?
       AND a.sensitive = 0
     ORDER BY a.updated_at ASC
     LIMIT 12`,
  )
    .bind(mode === 'test' ? 1 : 0)
    .all<{
      article_id: string;
      event_id: string;
      source_count: number;
      verification_status: string;
    }>();

  let released = 0;
  for (const row of held.results || []) {
    const linked = await env.DB.prepare(
      `SELECT DISTINCT es.source_id, s.reuse_policy
       FROM event_sources es
       JOIN sources s ON s.id = es.source_id
       WHERE es.event_id = ?`,
    )
      .bind(row.event_id)
      .all<{ source_id: string; reuse_policy: string | null }>();
    const sources = linked.results || [];
    const independent = [...new Set(sources.map((s) => s.source_id))];
    const hasOgdl = sources.some((s) => s.reuse_policy === 'ogdl');
    const primaryCount = sources.filter(
      (s) =>
        s.reuse_policy === 'ogdl' ||
        s.reuse_policy === 'attribution_summary' ||
        s.reuse_policy === 'internal',
    ).length;
    const canPublish =
      hasOgdl || (independent.length >= minSources && primaryCount >= 1);
    if (!canPublish) continue;

    try {
      const article = await requireArticle(env, row.article_id);
      if (!article.content.includes('【來源】') || article.content.length < 80) continue;
      await publishArticle(env, row.article_id);
      await env.DB.prepare(
        `UPDATE source_items SET status = 'published', updated_at = ? WHERE article_id = ? AND status = 'edited'`,
      )
        .bind(nowIso(), row.article_id)
        .run();
      await env.DB.prepare(
        `UPDATE events SET verification_status = ?, source_count = ?, updated_at = ? WHERE id = ?`,
      )
        .bind(
          independent.length >= minSources ? 'verified' : 'partial',
          independent.length,
          nowIso(),
          row.event_id,
        )
        .run();
      released += 1;
      await writeJobRun(env, 'held_draft_released', 'published', {
        articleId: row.article_id,
        eventId: row.event_id,
        sources: independent.length,
      });
    } catch (error) {
      await writeJobRun(env, 'held_draft_release_failed', 'failed', {
        articleId: row.article_id,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return released;
}
