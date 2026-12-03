'use strict';

const {url, siteOrigin} = require('../config/production.json');
const alias = 'https://mushavo-budget1.pages.dev';
const brand = 'https://mushavobudget.com';

async function returnsTo(target, type) {
  const endpoint = new URL('/auth/v1/verify', url);
  endpoint.search = new URLSearchParams({
    type, token: 'mushavo-release-check-invalid', redirect_to: target.href
  });
  const response = await fetch(endpoint, {redirect: 'manual', signal: AbortSignal.timeout(10000)});
  if (![302, 303].includes(response.status)) throw new Error('Unexpected response');
  const actual = new URL(response.headers.get('location'));
  if (actual.origin !== target.origin || actual.pathname !== target.pathname) return false;
  for (const [key, value] of target.searchParams) {
    if (actual.searchParams.getAll(key).length !== 1 || actual.searchParams.get(key) !== value) return false;
  }
  return true;
}

async function verify() {
  // Already issued email links continue to use the hosting alias after a branded cutover.
  const routes = [
    [alias, '/confirm-email/', 'signup', 'Existing domain · confirmation and resend'],
    [alias, '/account-link/', 'recovery', 'Existing domain · password recovery'],
    [alias, '/account-link', 'recovery', 'Existing domain · older account link'],
    [alias, '/account-link/?intent=invitation', 'magiclink', 'Existing domain · invitation with purpose'],
    [brand, '/confirm-email/', 'signup', 'Branded domain · confirmation and resend'],
    [brand, '/account-link/', 'recovery', 'Branded domain · password recovery'],
    [brand, '/account-link/', 'magiclink', 'Branded domain · direct invitation']
  ];
  for (const [origin, path, type, label] of routes) {
    const required = origin === alias || origin === siteOrigin;
    try {
      const matches = await returnsTo(new URL(path, origin), type);
      console.log(label, matches ? 'PASS' : required ? 'FAIL' : 'UNAVAILABLE (optional)');
      if (!matches && required) process.exitCode = 1;
    } catch {
      console.log(label, 'CHECK ERROR');
      process.exitCode = 1;
    }
  }
}

verify();
