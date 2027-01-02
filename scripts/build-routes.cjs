'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {versions} = require('../dist/policy-content.js');
const { buildConfig } = require('./pages-config.cjs');
const backend = buildConfig(require('../config/production.json'), process.env);
globalThis.MUSHAVO_CONFIG = backend;
const site = require('../dist/public-content.js');

const dist = path.resolve(__dirname, '../dist');
const shell = fs.readFileSync(path.join(__dirname, 'page-shell.html'), 'utf8');
const releaseHeading = fs.readFileSync(path.join(__dirname, '../README.md'), 'utf8').split(/\r?\n/, 1)[0];
const releaseVersion = /^# Mushavo Budget (\d+\.\d+\.\d+)$/.exec(releaseHeading)?.[1];
if (!releaseVersion) throw Error('Expected the release number in the Mushavo Budget README heading.');
const escapeAttribute = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
const currencyCore = ['currency-data','currency-core'];
const currencyInputs = [...currencyCore,'currencies'];

function writePage(file, scripts, styles, {page, route, callback = false, appMenu = false} = {}) {
  const checkout = file === 'checkout/index.html';
  const directory = path.dirname(path.join(dist, file));
  fs.mkdirSync(directory, {recursive:true});
  const review = appMenu || route === '/privacy' || route === '/terms';
  const metadata = page
    ? '<title>' + escapeAttribute(page.title) + '</title><meta name="description" content="' + escapeAttribute(page.description) + '">'
    : checkout ? '<title>Subscription checkout | Mushavo Budget</title><meta name="robots" content="noindex"><meta name="referrer" content="no-referrer">'
      : '<title>Mushavo Budget</title>';
  const html = shell
    .replace('{{metadata}}', () => (callback ? '<meta name="referrer" content="no-referrer">' : '') + metadata
      + (review ? '<meta name="policy-versions" content="'+versions.terms+' '+versions.privacy+'">' : '')
      + (appMenu ? '<meta name="application-version" content="' + releaseVersion + '">' : '')
      + (appMenu && backend.url ? '<link rel="preconnect" href="'+escapeAttribute(backend.url)+'" crossorigin>' : ''))
    .replace('{{surface}}', page ? 'public' : appMenu ? (file === 'admin/index.html' ? 'staff' : 'workspace') : 'auth')
    .replace('{{styles}}', () => (page ? '' : '<script src="/theme.js"></script>') +
      ['style', ...styles, 'mushavo', ...(page ? [] : ['theme']), ...(review ? ['policy-review'] : []), ...(callback ? [] : ['section-headers'])].map(name => '<link rel="stylesheet" href="/' + name + '.css">').join(''))
    .replace('{{scripts}}', () => [
      'config', ...(callback ? [] : ['unsaved-work']), 'runtime', ...scripts, ...(review ? ['policy-review'] : []), checkout ? 'checkout' : 'boot',
      ...(callback ? [] : [...(checkout ? [] : ['release-update']),'section-headers'])
    ].map(name => '<script src="/' + name + '.js"></script>').join(''))
    .replace('{{content}}', () => page ? site.render(route) : '');
  fs.writeFileSync(path.join(dist,file), html);
}

for (const [route, page] of Object.entries(site.pages)) {
  const scripts = [...(['/', '/pricing'].includes(route) ? ['plan-comparison'] : []),
    ...(page.footerOnly ? ['policy-content'] : []), 'public-content',
    ...(['/', '/pricing', '/contact'].includes(route) ? currencyCore : []), 'public-ui', 'public-motion',
    ...(route === '/privacy' ? ['privacy-requests'] : [])];
  writePage(path.join(route.slice(1),'index.html'), scripts, ['public'], {page, route});
}

for (const route of ['app.html','signup.html','sign-in','create-account','forgot-password','resend','account-link','confirm-email']) {
  const signup = route === 'signup.html' || route === 'create-account';
  const scripts = ['public-content', ...(signup ? currencyInputs : []), 'auth', ...(route==='forgot-password'?['recovery']:[]), 'public-motion'];
  writePage(route.endsWith('.html') ? route : route + '/index.html', scripts, ['public'],
    {callback:['account-link','confirm-email'].includes(route)});
}

for (const route of ['workspace','v1']) {
  writePage(route + '/index.html', [...currencyInputs,'workspace-frame','app','exchange','shared','spending-trends','payment-export'],
    ['exchange','workspace-content','workspace-nav','spending-trends','payment-export'], {appMenu:true});
}
// The checkout validates a single owner-bound handoff instead of loading a
// dashboard, selecting a default workspace or handling authentication links.
writePage('checkout/index.html', [...currencyInputs,'auth','shared','plan-comparison','workspace-billing'],
  ['workspace-content','workspace-billing','checkout'], {appMenu:true});
writePage('admin/index.html', [...currencyInputs,'plan-comparison','android-release','staff','plan-editor','staff-finance','shared'], ['staff','staff-finance','plan-editor'], {appMenu:true});

// An invitation is a private entry point. No marketing, tracking, automatic
// login, general boot script or third-party resources run on its landing page.
{
  const directory=path.join(dist,'join-company');
  fs.mkdirSync(directory,{recursive:true});
  const assets=['theme','config','currency-data','currency-core','currencies','runtime','auth','company-session','company-invitation'];
  fs.writeFileSync(path.join(directory,'index.html'),[
    '<!doctype html><html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">',
    '<meta name="referrer" content="no-referrer"><meta name="robots" content="noindex">',
    '<meta name="policy-versions" content="'+versions.terms+' '+versions.privacy+'">',
    '<script defer src="/pwa-install.js"></script>',
    '<title>Business invitation | Mushavo Budget</title><meta name="theme-color" content="#00806B">',
    '<link rel="icon" href="/assets/mushavo-m-budget.png">',
    '<link rel="stylesheet" href="/account-email.css"><link rel="stylesheet" href="/company-invitation.css">',
    '</head><body data-surface="auth"><main><div id="app"><p role="status">Checking invitation…</p></div></main>',
    '<dialog id="dialog" aria-labelledby="dialog-title"></dialog><div id="toast" role="status"></div>',
    assets.map(name=>'<script src="/'+name+'.js"></script>').join(''),'</body></html>'
  ].join(''));
}

// Email actions remain separate from the active website session. Load no
// analytics, saved account, release navigation or third-party assets here.
for (const route of ['confirm','reset']) {
  const directory=path.join(dist,'email',route);
  fs.mkdirSync(directory,{recursive:true});
  fs.writeFileSync(path.join(directory,'index.html'),[
    '<!doctype html><html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">',
    '<meta name="referrer" content="no-referrer"><meta name="robots" content="noindex">',
    '<title>Mushavo Budget</title><meta name="theme-color" content="#00806B">',
    '<script src="/theme.js"></script><script defer src="/pwa-install.js"></script>',
    '<link rel="stylesheet" href="/account-email.css"></head><body>',
    '<main id="app"><noscript>Enable JavaScript to check your account link.</noscript></main>',
    '<script src="/config.js"></script><script src="/account-email.js"></script></body></html>'
  ].join('\n'));
}
