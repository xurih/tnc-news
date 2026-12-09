/**
 * Sync GROQ/GEMINI/OPENROUTER from the Cloud Agent environment into tnc-engine Worker secrets.
 * Values are never printed. Run after Cloud Agent runtime secrets are injected.
 *
 *   node ./scripts/sync-ai-secrets-to-worker.mjs
 */
import { spawnSync } from 'node:child_process';

const NAMES = ['GROQ_API_KEY', 'GEMINI_API_KEY', 'OPENROUTER_API_KEY'];

const present = [];
const missing = [];
for (const name of NAMES) {
  const value = process.env[name];
  if (value && value.trim()) present.push(name);
  else missing.push(name);
}

if (missing.length) {
  console.log(
    JSON.stringify(
      {
        ok: false,
        error: 'missing_runtime_secrets',
        present,
        missing,
        hint: 'Add these as Cloud Agent runtime secrets (not only Cursor app-publish secrets), then re-run.',
      },
      null,
      2,
    ),
  );
  process.exit(2);
}

const payload = {};
for (const name of present) {
  payload[name] = process.env[name];
}

const result = spawnSync(
  'npx',
  ['wrangler', 'secret', 'bulk', '--name', 'tnc-engine'],
  {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    cwd: new URL('..', import.meta.url).pathname,
    env: process.env,
  },
);

if (result.status !== 0) {
  console.log(
    JSON.stringify(
      {
        ok: false,
        error: 'wrangler_secret_bulk_failed',
        status: result.status,
        stderr: (result.stderr || '').slice(0, 500),
      },
      null,
      2,
    ),
  );
  process.exit(result.status || 1);
}

console.log(
  JSON.stringify(
    {
      ok: true,
      synced: present,
      note: 'Secrets written to tnc-engine Worker. Values not logged.',
    },
    null,
    2,
  ),
);
