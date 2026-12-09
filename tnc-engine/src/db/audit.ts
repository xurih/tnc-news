import type { Env } from '../env';
import { newId, nowIso } from '../http';

export async function writeAudit(
  env: Env,
  action: string,
  detail: unknown,
  actor = 'system',
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO audit_logs (id, action, actor, detail_json, created_at) VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(newId('aud'), action, actor, JSON.stringify(detail ?? {}), nowIso())
    .run();
}

export async function writeJobRun(
  env: Env,
  jobType: string,
  status: string,
  detail: unknown,
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO job_runs (id, job_type, status, detail_json, created_at) VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(newId('job'), jobType, status, JSON.stringify(detail ?? {}), nowIso())
    .run();
}
