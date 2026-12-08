#!/usr/bin/env node
/**
 * Calls the deployed tnc-engine /v1/threads/test endpoint against the live Threads API.
 * Credentials are read from environment variables only — never from the repo or frontend.
 *
 * Required env:
 *   TNC_ENGINE_URL       e.g. https://tnc-engine.<subdomain>.workers.dev
 *   ENGINE_ADMIN_TOKEN   must match the Worker runtime secret
 */
const baseUrl = (process.env.TNC_ENGINE_URL || '').replace(/\/+$/, '');
const adminToken = process.env.ENGINE_ADMIN_TOKEN || '';

if (!baseUrl) {
  console.error('TNC_ENGINE_URL is required.');
  process.exit(1);
}
if (!adminToken) {
  console.error('ENGINE_ADMIN_TOKEN is required.');
  process.exit(1);
}

const response = await fetch(`${baseUrl}/v1/threads/test`, {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${adminToken}`,
    Accept: 'application/json',
  },
});

const text = await response.text();
let body;
try {
  body = JSON.parse(text);
} catch {
  body = text;
}

console.log(JSON.stringify({ status: response.status, body }, null, 2));
process.exit(response.ok ? 0 : 1);
