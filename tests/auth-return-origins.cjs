'use strict';

const assert=require('node:assert/strict');
const {url,siteOrigin}=require('../config/production.json');

async function returnedLocation(target) {
  const endpoint=new URL('/auth/v1/verify',url);
  endpoint.search=new URLSearchParams({type:'signup',token:'mushavo-release-check-invalid',redirect_to:target});
  const result=await fetch(endpoint,{redirect:'manual',signal:AbortSignal.timeout(10000)});
  assert.ok([302,303].includes(result.status));
  const actual=new URL(result.headers.get('location'));
  const expected=new URL(target);
  return actual.origin===expected.origin && actual.pathname===expected.pathname &&
    [...expected.searchParams].every(([key,value])=>actual.searchParams.get(key)===value);
}
(async()=>{
  const alias='https://mushavo-budget1.pages.dev';
  const fallback=await returnedLocation(alias+'/account-link/?intent=invitation');
  console.log('Hosted Auth retains invitation return purpose on the existing email domain:',fallback);
  assert.ok(fallback,'The existing email verification return path must retain its invitation purpose');
  for(const path of ['/account-link/','/confirm-email/']) {
    const brand='https://mushavobudget.com';
    const enabled=await returnedLocation(brand+path);
    console.log('Hosted Auth accepts',brand+path,enabled);
    if(siteOrigin===brand) assert.ok(enabled,'The branded callback must be enabled before it becomes the default');
  }
})().catch(error=>{console.error(error.message);process.exitCode=1;});
