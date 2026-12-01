'use strict';

const fs = require('node:fs');
const path = require('node:path');
const site = require('../dist/public-content.js');

const dist = path.resolve(__dirname, '../dist');
const shell = fs.readFileSync(path.join(__dirname, 'page-shell.html'), 'utf8');
const escapeAttribute = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
const currencyCore = ['currency-data','currency-core'];
const currencyInputs = [...currencyCore,'currencies'];

function writePage(file, scripts, styles, {page, route, callback = false} = {}) {
  const directory = path.dirname(path.join(dist, file));
  fs.mkdirSync(directory, {recursive:true});
  const metadata = page
    ? '<title>' + escapeAttribute(page.title) + '</title><meta name="description" content="' + escapeAttribute(page.description) + '">'
    : '<title>Mushavo Budget</title>';
  const html = shell
    .replace('{{metadata}}', () => (callback ? '<meta name="referrer" content="no-referrer">' : '') + metadata)
    .replace('{{styles}}', () => ['style', ...styles].map(name => '<link rel="stylesheet" href="/' + name + '.css">').join(''))
    .replace('{{scripts}}', () => [
      'config', ...(callback ? [] : ['unsaved-work']), 'runtime', ...scripts, 'boot',
      ...(callback ? [] : ['release-update'])
    ].map(name => '<script src="/' + name + '.js"></script>').join(''))
    .replace('{{content}}', () => page ? site.render(route) : '');
  fs.writeFileSync(path.join(dist,file), html);
}

for (const [route, page] of Object.entries(site.pages)) {
  const scripts = [...(route === '/pricing' ? ['plan-comparison'] : []),
    ...(page.footerOnly ? ['policy-content'] : []), 'public-content',
    ...(['/', '/pricing', '/contact'].includes(route) ? currencyCore : []), 'public-ui',
    ...(route === '/privacy' ? ['privacy-requests'] : [])];
  writePage(path.join(route.slice(1),'index.html'), scripts, ['public'], {page, route});
}

for (const route of ['app.html','signup.html','sign-in','create-account','forgot-password','resend','account-link','confirm-email']) {
  const signup = route === 'signup.html' || route === 'create-account';
  const scripts = ['public-content', ...(signup ? currencyInputs : []), 'auth'];
  writePage(route.endsWith('.html') ? route : route + '/index.html', scripts, ['public'],
    {callback:['account-link','confirm-email'].includes(route)});
}

for (const route of ['workspace','v1']) {
  writePage(route + '/index.html', [...currencyInputs,'workspace-frame','app','exchange','shared'],
    ['exchange','workspace-content','workspace-nav']);
}
writePage('admin/index.html', [...currencyInputs,'staff','shared'], ['staff']);
