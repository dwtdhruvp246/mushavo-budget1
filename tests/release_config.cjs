'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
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
const buildDir = fs.mkdtempSync(path.resolve('.mushavo-config-test-'));
try {
  fs.mkdirSync(path.join(buildDir, 'dist'));
  const configScript = require.resolve('../scripts/pages-config.cjs');
  const output = path.join(buildDir, 'dist/config.js');
  const build = env => {
    execFileSync(process.execPath, [configScript], {cwd:buildDir, env});
    const assignment = fs.readFileSync(output, 'utf8');
    return JSON.parse(assignment.slice('window.MUSHAVO_CONFIG='.length, assignment.lastIndexOf(';')));
  };
  assert.deepEqual(build(preview), isolated);
  assert.deepEqual(build(preview), isolated);
  assert.deepEqual(build({CF_PAGES:'1', CF_PAGES_BRANCH:'main'}), require('../config/production.json'));
} finally {
  fs.rmSync(buildDir, {recursive:true, force:true});
}
const forbidden = [
  /cur_live_[A-Za-z0-9_-]{12,}/,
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

const headerRules = new Map(fs.readFileSync('dist/_headers','utf8').trim().split(/\r?\n\s*\r?\n/).map(block => {
  const [route, ...lines] = block.split(/\r?\n/);
  return [route, new Set(lines.map(line => line.trim()))];
}));
for (const header of ['Referrer-Policy: no-referrer','X-Content-Type-Options: nosniff']) {
  assert.ok(headerRules.get('/*')?.has(header), 'Missing site-wide header '+header);
}
const csp = [...headerRules.get('/*')].find(line => line.startsWith('Content-Security-Policy:')) || '';
const directives = csp.slice('Content-Security-Policy:'.length).split(';').map(part => part.trim());
for (const required of ["base-uri 'none'", "object-src 'none'"]) {
  assert.ok(directives.includes(required), 'Missing site-wide CSP directive '+required);
}
for (const route of ['/workspace*','/v1*','/admin*','/account-link*','/confirm-email*']) {
  const headers = headerRules.get(route);
  assert.ok(headers?.has('X-Robots-Tag: noindex') && headers.has('X-Frame-Options: SAMEORIGIN'),
    'Missing private navigation headers for '+route);
}
for (const callback of ['/account-link*','/confirm-email*']) {
  assert.ok(headerRules.get(callback).has('Cache-Control: no-store'), 'Sensitive callback must not be cached '+callback);
}

const updateScript = '<script src="/release-update.js"></script>';
const guardScript = '<script src="/unsaved-work.js"></script>';
const releaseHeading = fs.readFileSync('README.md','utf8').split(/\r?\n/,1)[0];
const target = buildConfig(require('../config/production.json'),process.env);
for (const route of ['workspace','v1','admin']) {
  const html = fs.readFileSync('dist/'+route+'/index.html','utf8');
  assert.deepEqual([...html.matchAll(/<link rel="preconnect" href="([^"]+)" crossorigin>/g)].map(m=>m[1]),
    target.url?[target.url]:[], 'Only preconnect to the configured backend on /'+route);
  const versions = [...html.matchAll(/<meta name="application-version" content="(\d+\.\d+\.\d+)">/g)];
  assert.equal(versions.length, 1, 'Expected one version on /'+route);
  assert.equal('# Mushavo Budget '+versions[0][1], releaseHeading, 'Release number on /'+route);
}
for (const file of ['index.html','about/index.html','pricing/index.html','contact/index.html','signup.html',
  'app.html',...['sign-in','create-account','forgot-password','resend','workspace','v1','admin'].map(route=>route+'/index.html')]) {
  const page=fs.readFileSync('dist/'+file,'utf8');
  assert.equal(page.split(updateScript).length,2,'Load the updater once on '+file);
  assert.ok(page.includes(guardScript) && page.indexOf(guardScript)<page.indexOf('<script src="/runtime.js">'),
    'Protect edits before installing form handlers on '+file);
}
for (const callback of ['confirm-email','account-link']) {
  const page=fs.readFileSync('dist/'+callback+'/index.html','utf8');
  assert.ok(!page.includes(guardScript) && !page.includes(updateScript),'Keep '+callback+' outside the release notice flow');
}
// Signed-in navigation uses the approved artwork; the compact mark serves as the favicon.
assert.ok(fs.readFileSync('dist/assets/mushavo-budget-wb2.png').equals(fs.readFileSync('MUSHAVO BUDGET WB2.png')),
  'Serve the original WB2 logo in account navigation');
assert.ok(fs.statSync('dist/assets/mushavo-m-budget.png').size < 8192, 'Serve the small browser logo');
console.log('Browser credential and production/preview configuration checks passed.');
