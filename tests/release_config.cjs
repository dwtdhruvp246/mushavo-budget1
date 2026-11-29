'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { buildConfig, productionUrl } = require('../scripts/pages-config.cjs');
const production = { url: productionUrl, key: 'sb_publishable_prod_fixture' };
const isolated = { url: 'https://abcdefghijklmnopqrst.supabase.co', key: 'sb_publishable_test_fixture' };
const preview = { CF_PAGES: '1', CF_PAGES_BRANCH: 'feature',
  MUSHAVO_PREVIEW_SUPABASE_URL: isolated.url, MUSHAVO_PREVIEW_PUBLISHABLE_KEY: isolated.key };

assert.deepEqual(buildConfig(production, { ...preview, CF_PAGES_BRANCH: 'main' }), production);
assert.deepEqual(buildConfig(production, preview), isolated);
assert.deepEqual(buildConfig(production, { CF_PAGES: '1' }), { url: '', key: '' });
assert.deepEqual(buildConfig(production, { CF_PAGES: '1', CF_PAGES_BRANCH: 'feature' }), { url: '', key: '' });
for (const override of [
  { MUSHAVO_PREVIEW_SUPABASE_URL: production.url },
  { MUSHAVO_PREVIEW_PUBLISHABLE_KEY: production.key },
  { MUSHAVO_PREVIEW_PUBLISHABLE_KEY: 'sb_secret_fixture' },
  { MUSHAVO_PREVIEW_SUPABASE_URL: '' }
]) {
  assert.throws(() => buildConfig(production, { ...preview, ...override }));
}
const forbidden = [
  /sb_secret_[A-Za-z0-9_-]{12,}/, /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/,
  /postgres(?:ql)?:\/\/[^:/\s]+:[^@\s]+@/i
];
function auditDirectory(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const filename = path.join(directory, entry.name);
    if (entry.isDirectory()) { auditDirectory(filename); continue; }
    const content = fs.readFileSync(filename).toString('latin1');
    assert.ok(!forbidden.some(pattern => pattern.test(content)), 'Unexpected credential in ' + filename);
    for (const token of content.matchAll(/\beyJ[\w-]+\.(eyJ[\w-]+)\.[\w-]+/g)) {
      const claims = JSON.parse(Buffer.from(token[1], 'base64url').toString());
      assert.ok(claims.role === 'anon' && !claims.sub, 'Unexpected bearer credential in ' + filename);
    }
  }
}
auditDirectory('dist');
console.log('Browser credential and production/preview configuration checks passed.');
