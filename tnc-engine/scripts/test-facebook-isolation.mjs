#!/usr/bin/env node
/**
 * Static isolation checks: Facebook failures must not couple into publish/Threads paths.
 * Scans source for required safety patterns (no network).
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const publish = readFileSync(join(root, 'src/services/publish.ts'), 'utf8');
const facebookJob = readFileSync(join(root, 'src/services/facebook-job.ts'), 'utf8');
const index = readFileSync(join(root, 'src/index.ts'), 'utf8');
const facebook = readFileSync(join(root, 'src/facebook.ts'), 'utf8');
const migration = readFileSync(join(root, 'migrations/0014_facebook_social.sql'), 'utf8');
const newsroom = readFileSync(join(root, 'public/newsroom/newsroom.js'), 'utf8');

const checks = [
  [
    'publish.ts wraps Facebook enqueue in try/catch',
    /isAutoFacebookEnabled[\s\S]*try\s*\{[\s\S]*ensureFacebookJob[\s\S]*\}\s*catch/,
    publish,
  ],
  [
    'publish.ts still returns article even if Facebook enqueue fails',
    /facebook_publish_enqueue', 'failed'[\s\S]*return \{/,
    publish,
  ],
  [
    'facebook-job does not rethrow after markSocialFailed',
    /markSocialFailed[\s\S]*writeJobRun\(env, 'facebook_publish', 'failed'[\s\S]*\}\s*$/m,
    facebookJob,
  ],
  [
    'queue handles facebook_publish independently',
    /job\.type === 'facebook_publish'/,
    index,
  ],
  [
    'auto_facebook_enabled defaults false in migration',
    /'auto_facebook_enabled',\s*'false'/,
    migration,
  ],
  [
    'Facebook token never appears as a hardcoded string literal in facebook.ts',
    !/FACEBOOK_PAGE_ACCESS_TOKEN\s*=\s*['"][^'"]+['"]/.test(facebook) &&
      !/EAA[A-Za-z0-9]+/.test(facebook),
    null,
  ],
  [
    'newsroom has Facebook auto toggle and test button',
    /auto-facebook/.test(newsroom) && /fb-test/.test(newsroom) && /Facebook 發布紀錄/.test(newsroom),
    null,
  ],
  [
    'Graph API uses /{page-id}/feed',
    /\/\$\{encodeURIComponent\(pageId\)\}\/feed/,
    facebook,
  ],
];

let failed = 0;
for (const [name, patternOrBool, source] of checks) {
  const ok =
    typeof patternOrBool === 'boolean'
      ? patternOrBool
      : patternOrBool instanceof RegExp
        ? patternOrBool.test(source)
        : Boolean(patternOrBool);
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}`);
  if (!ok) failed += 1;
}

process.exit(failed ? 1 : 0);
