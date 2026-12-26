'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {createHash} = require('node:crypto');
const policies = require('../dist/policy-content.js');
const page = name=>fs.readFileSync('dist/'+name+'/index.html','utf8');
const pair = policies.versions;
assert.deepEqual(pair,{terms:'2026-12-24.1',privacy:'2026-12-26.1'});
const sql = fs.readFileSync('migrations/109_activity_privacy.sql','utf8');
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
  assert.match(doc,/15 days \(360 hours\)/);
  const day=name==='terms'?'24':'26';
  assert.ok(doc.includes('<time datetime="2026-12-'+day+'">'+day+' December 2026</time>'));
}
assert.ok(require('./policy_versions.json').privacy['2026-12-21.3']);
assert.equal(require('./policy_versions.json').privacy['2026-12-24.1'],
  '876f5fd03452371d4c2b211ecc1d14cae6ebdef85f0fcb6c2397a790d937cf6a');
assert.ok(require('./policy_versions.json').terms['2026-12-21.2']);
assert.match(privacy,/most recent visit[\s\S]+acknowledge this Privacy policy[\s\S]+30 calendar days[\s\S]+Zimbabwe time/);
assert.match(privacy,/Only Super Admins[\s\S]+7 and 30 days[\s\S]+individual actions[\s\S]+workspace contents[\s\S]+time spent/);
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
// The signed 1.3.33 app cannot indicate a new acknowledgement on signup.
// The server returns the new pair for explicit review after sign-in.
for(const [file,versions] of [['dist/auth.js',pair],
  ['android-credentials/web/account-forms.js',{terms:'2026-12-24.1',privacy:'2026-12-24.1'}]]){
  const js=fs.readFileSync(file,'utf8');
  assert.ok(js.includes("signup_agreement:{action:'create_account',terms:'"+versions.terms+"',privacy:'"+versions.privacy+"'}"),file);
}
const review=fs.readFileSync('dist/policy-review.js','utf8');
const summary=vm.runInNewContext(review.slice(review.indexOf('  function summary('),review.indexOf('  function canManage('))+'\nsummary');
assert.match(summary(pair.terms,pair.privacy),/active days[\s\S]+Zimbabwe time[\s\S]+Super Admins[\s\S]+7 and 30 days/);
assert.equal(summary(pair.terms,'2026-12-24.1'),'');
assert.equal(summary('2026-12-27.1',pair.privacy),'');
console.log('Versioned Terms and Privacy notices, tracking entry points and release text verified.');
