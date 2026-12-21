'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {createHash} = require('node:crypto');
const policies = require('../dist/policy-content.js');
const sql = fs.readFileSync('migrations/076_zimbabwe_policy_versions.sql','utf8');
const page = name=>fs.readFileSync('dist/'+name+'/index.html','utf8');
const pair = policies.versions;
for (const name of ['terms','privacy']) {
  const version = pair[name];
  const html = page(name);
  assert.ok(html.includes('data-policy-version="'+version+'"'),name+' must show its current version');
  assert.ok(html.includes(policies[name](false)));
  assert.match(html,/Zimbabwe/);
  assert.match(html,/<section id="operator"/);
  assert.ok(sql.includes(name+" constant text:='"+version+"'"),'Unrecognised '+name+' version');
  const archived = require('./policy_versions.json')[name][version];
  assert.equal(createHash('sha256').update(policies[name](false)).digest('hex'),archived,
    'Published wording changed. Assign a new document version and preserve earlier records.');
}
for (const route of ['privacy','terms','workspace','admin','v1']) {
  const html = page(route);
  assert.ok(html.includes('<meta name="policy-versions" content="'+pair.terms+' '+pair.privacy+'">'),route);
  assert.equal(html.split('src="/policy-review.js"').length,2,route);
}
for (const route of ['account-link','confirm-email','email/reset','email/confirm','sign-in']) {
  assert.ok(!page(route).includes('policy-review.js'),'Account callbacks and sign-in never record acceptance.');
}
assert.match(page('terms'),/seven days[\s\S]*14 days/);
assert.match(page('privacy'),/object[\s\S]*direct marketing[\s\S]*POTRAZ/);
assert.match(page('privacy'),/Viewers[\s\S]*export[\s\S]*App Lock[\s\S]*Zoho Mail[\s\S]*Firebase/);
assert.match(page('terms'),/annual subscription only[\s\S]*refunds[\s\S]*required update[\s\S]*closed ticket/);
console.log('Versioned Terms and Privacy notices, tracking entry points and release text verified.');
