'use strict';

const fs = require('node:fs');
const published = require('../config/production.json');
const productionUrl = published.url;

function checkBackend(url, key) {
  if (!/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(url) || !/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) {
    throw Error('Use a Supabase project URL and a publishable browser key.');
  }
  return { url, key };
}

function buildConfig(production, env) {
  if (production.url !== productionUrl) throw Error('Unexpected production project.');
  const target = checkBackend(production.url, production.key);
  if (env.CF_PAGES !== '1' || env.CF_PAGES_BRANCH === 'main') {
    // Account switching and separate registration go live together on the web.
    if (production.dualAccounts === true && production.businessOnboarding === true) {
      target.dualAccounts = true;
      target.businessOnboarding = true;
    }
    return production.siteOrigin ? {...target, siteOrigin:production.siteOrigin} : target;
  }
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
  const config = buildConfig(published, process.env);
  fs.writeFileSync(filename, 'window.MUSHAVO_CONFIG=' + JSON.stringify(config) + ';\n');
}
module.exports = { buildConfig, productionUrl };
