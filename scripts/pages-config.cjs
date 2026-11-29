'use strict';

const fs = require('node:fs');
const productionUrl = 'https://bjmtgskdsuvkkseiarrk.supabase.co';

function checkBackend(url, key) {
  if (!/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(url) || !/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) {
    throw Error('Use a Supabase project URL and a publishable browser key.');
  }
  return { url, key };
}

function buildConfig(production, env) {
  if (production.url !== productionUrl) throw Error('Unexpected production project.');
  const target = checkBackend(production.url, production.key);
  if (env.CF_PAGES !== '1' || env.CF_PAGES_BRANCH === 'main') return target;
  const url = env.MUSHAVO_PREVIEW_SUPABASE_URL;
  const key = env.MUSHAVO_PREVIEW_PUBLISHABLE_KEY;
  if (!url && !key) return { url: '', key: '' };
  if (!url || !key || url === productionUrl || key === production.key) {
    throw Error('Preview builds require a separate test project and its publishable key.');
  }
  return checkBackend(url, key);
}

if (require.main === module) {
  const filename = 'dist/config.js';
  const file = fs.readFileSync(filename, 'utf8');
  const match = /^window\.MUSHAVO_CONFIG\s*=\s*(\{[^\n]+\});\s*$/.exec(file);
  if (!match) throw Error('Invalid browser configuration.');
  const config = buildConfig(JSON.parse(match[1]), process.env);
  fs.writeFileSync(filename, 'window.MUSHAVO_CONFIG=' + JSON.stringify(config) + ';\n');
}
module.exports = { buildConfig, productionUrl };
