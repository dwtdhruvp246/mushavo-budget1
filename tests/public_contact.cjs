'use strict';

const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const publicSite = require('../dist/public-content.js');
const {paymentInstructionsUrl} = require('../dist/plan-comparison.js');
const {randomUUID} = require('node:crypto');

async function run() {
  const markup = publicSite.render('/contact');
  assert.match(markup, /name="email"[^>]*required/);
  assert.doesNotMatch(markup, /name="name"[^>]*required/);
  assert.match(markup, /name="country"[^>]*disabled/);
  assert.match(markup, /<option>Privacy<\/option>/);

  const hint = {}, count = {}, countryLabel = {};
  const fields = {topic:{value:'Support'},message:{value:''},country:{closest:()=>countryLabel}};
  const card = {innerHTML:'',querySelector:()=>({focus(){}})};
  const form = {elements:fields,closest:()=>card};
  const handlers = new Map(), forms = new Map(), requests = [];
  let failure;
  const ctx = vm.createContext({
    URLSearchParams, publicSite, currencies:new Set(['USD']), crypto:{randomUUID}, pageForms:forms, q:path=>'/rest/v1/'+path,
    safe:text=>text, displayText:text=>text,
    api:async (url,options)=>{requests.push({url,options}); if(failure) throw failure;},
    document:{
      querySelector:()=>form, addEventListener:(event,handler)=>handlers.set(event,handler),
      getElementById:id=>id==='topic-hint'?hint:count
    }
  });
  vm.runInContext(fs.readFileSync('dist/public-ui.js','utf8'),ctx);
  ctx.billingParams = new URL(paymentInstructionsUrl('Family','Annual','USD'),'https://example.invalid').searchParams;
  vm.runInContext('initialiseContact(billingParams)',ctx);
  assert.equal(fields.topic.value,'Sales');
  assert.equal(fields.message.value,'Please send me the payment instructions for the Family plan with annual billing in USD.');
  fields.message.value='I have a follow-up about this quote.';
  vm.runInContext('initialiseContact(billingParams)',ctx);
  assert.equal(fields.message.value,'I have a follow-up about this quote.');
  fields.message.value='';
  vm.runInContext("initialiseContact(new URLSearchParams('topic=Privacy'))",ctx);
  assert.equal(fields.topic.value,'Privacy');
  assert.equal(countryLabel.hidden,true);
  assert.equal(fields.country.required,false);
  fields.topic.value='Country availability';
  handlers.get('change')({target:{name:'topic',form,closest:s=>s.includes('contact')}});
  assert.equal(countryLabel.hidden,false);
  assert.equal(fields.country.required,true);
  const send = forms.get('contact'), basic = {email:'person@example.invalid',message:'Question about my upcoming bill.'};
  await assert.rejects(send('contact',{...basic,topic:'Country availability'},form),/country or region/);
  assert.equal(requests.length,0);
  failure=Error('Disconnected');
  await assert.rejects(send('contact',basic,form),/message is still here/);
  failure=null;
  await send('contact',basic,form);
  const initial=requests[0].options, retried=requests[1].options;
  assert.equal(requests[0].url,'/rest/v1/rpc/submit_contact');
  assert.equal(initial.token,null);
  assert.equal(initial.body.p_country,null);
  assert.equal(initial.body.p_name,null);
  assert.equal(initial.body.p_topic,'Support');
  assert.ok(initial.body.p_request_id);
  assert.equal(retried.body.p_request_id,initial.body.p_request_id);
  assert.match(card.innerHTML,/person@example.invalid/);
  assert.match(markup, /aria-labelledby="enquiry-title"/);
  assert.match(card.innerHTML, /<h2[^>]*id="enquiry-title"[^>]*>Enquiry received<\/h2>/,
    'The enquiry region still has a name after the form is replaced with a success message');
  failure=Object.assign(Error('Please retry in 3 minutes.'),{status:429});
  await assert.rejects(send('contact',{...basic,message:'A different follow-up question.'},form),/3 minutes/);
  assert.notEqual(requests[2].options.body.p_request_id,initial.body.p_request_id);
  console.log('Contact requires only the relevant fields, retries one submission and preserves rate-limit feedback.');
}
run().catch(error=>{console.error(error);process.exitCode=1;});
