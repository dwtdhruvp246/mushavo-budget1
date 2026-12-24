'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {createHash} = require('node:crypto');
const policies = require('../dist/policy-content.js');
const sql = fs.readFileSync('migrations/100_policy_refresh.sql','utf8');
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
const privacy = policies.privacy(false), terms = policies.terms(false);
for (const name of ['terms','privacy']) {
  const doc = policies[name](false);
  for (const match of doc.matchAll(/href="#([^"]+)"/g))
    assert.ok(doc.includes('id="'+match[1]+'"'), 'Missing '+name+' section '+match[1]);
  assert.equal(pair[name],'2026-12-24.1');
  assert.match(doc,/15 days \(360 hours\)/);
  assert.match(doc,/24 December 2026/);
}
assert.ok(require('./policy_versions.json').privacy['2026-12-21.3']);
assert.ok(require('./policy_versions.json').terms['2026-12-21.2']);
assert.match(privacy,/remove your email and phone number from the former member entry/);
assert.match(privacy,/Business records and audit history[\s\S]+Reviewers[\s\S]+CSV/);
assert.match(privacy,/Google Password Manager[\s\S]+does not remove a copy/);
assert.match(privacy,/emails? starts on and Android push starts off/);
assert.match(privacy,/30 days of closure[\s\S]+12 months[\s\S]+24 months[\s\S]+six years from the last entry/);
assert.match(privacy,/JSON download[\s\S]+does not contain the files/);
assert.match(privacy,/Support to review your account does not schedule deletion/);
assert.match(terms,/cannot approve or record payment of your own reimbursement claim/);
assert.match(terms,/seven days to accept[\s\S]*previous Owner becomes a Member/);
assert.match(terms,/separate from a request to cancel a subscription/);
for(const file of ['dist/auth.js','android-credentials/web/account-forms.js']){
  const js=fs.readFileSync(file,'utf8');
  assert.ok(js.includes("signup_agreement:{action:'create_account',terms:'"+pair.terms+"',privacy:'"+pair.privacy+"'}"),file);
}
console.log('Versioned Terms and Privacy notices, tracking entry points and release text verified.');
