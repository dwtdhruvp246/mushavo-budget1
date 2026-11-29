'use strict';

const fs = require('node:fs');
const path = require('node:path');
const site = require('../dist/public-content.js');

const dist = path.resolve(__dirname, '../dist');
const shell = fs.readFileSync(path.join(dist, 'app.html'), 'utf8');
const escapeAttribute = value => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');

const accountRoutes = ['sign-in', 'create-account', 'forgot-password', 'resend', 'confirm-email', 'account-link', 'workspace', 'v1', 'admin'];
for (const route of accountRoutes) {
  const directory = path.join(dist, route);
  fs.mkdirSync(directory, {recursive: true});
  const page=['confirm-email','account-link'].includes(route)
    ? shell.replace('<head>','<head><meta name="referrer" content="no-referrer">') : shell;
  fs.writeFileSync(path.join(directory, 'index.html'), page);
}
fs.writeFileSync(path.join(dist, 'signup.html'), shell);

for (const [route, page] of Object.entries(site.pages)) {
  const directory = path.join(dist, route.slice(1));
  fs.mkdirSync(directory, {recursive: true});
  const metadata = `<title>${escapeAttribute(page.title)}</title>\n` +
    `<meta name="description" content="${escapeAttribute(page.description)}">`;
  const html = shell.replace('<title>Mushavo Budget</title>', () => metadata)
    .replace('<div id="app"></div>', () => `<div id="app">${site.render(route)}</div>`);
  fs.writeFileSync(path.join(directory, 'index.html'), html);
}
