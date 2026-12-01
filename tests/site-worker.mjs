import assert from 'node:assert/strict';
import worker from '../workers/site.mjs';

const env={ASSETS:{fetch: async () => new Response('published asset')}};
const load=(host,path,init={})=>worker.fetch(new Request('https://'+host+path,init),env);
assert.equal(await (await load('mushavobudget.com','/pricing/')).text(),'published asset');
assert.equal(await (await load('mushavobudget.com','/config.js')).text(),'published asset');
assert.equal((await load('mushavobudget.com','/api/exchange-rates?currencies=USD')).status,401);
assert.equal((await load('mushavobudget.com','/api/missing')).status,404);
assert.equal((await load('mushavobudget.com','/api/exchange-rates',{method:'POST'})).status,405);
assert.equal((await load('preview.example','/api/exchange-rates?currencies=USD')).status,503);
assert.equal((await (await load('preview.example','/config.js')).text()).trim(),'window.MUSHAVO_CONFIG={"url":"","key":""};');
console.log('Branded site serves public assets, authenticates exchange-rate requests and disconnects previews.');
