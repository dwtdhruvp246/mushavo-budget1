'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const context = vm.createContext({Intl,navigator:{},document:{addEventListener(){}}});
const run = js=>vm.runInContext(js,context);
for (const file of ['currency-data.js','currency-core.js','currencies.js']) run(fs.readFileSync('dist/'+file,'utf8'));
const rows=JSON.parse(run('JSON.stringify(currencyCatalogue)'));
const migration=fs.readFileSync('migrations/009_world_currencies.sql','utf8');
const database=new Map();
for(const match of migration.matchAll(/when code in \(([^)]+)\) then (\d+)/g)){
  for(const code of match[1].matchAll(/'([A-Z]{3})'/g)) database.set(code[1],Number(match[2]));
}
assert.equal(database.size,153);
assert.deepEqual([...database.keys()].sort(),rows.map(row=>row[0]).sort());
for(const [code,digits,name,countries] of rows){
  assert.ok(name&&countries&&database.get(code)===digits,code);
  const unit=run(`currencyStep('${code}')`);
  assert.equal(run(`decimalAmount(minorUnits('${unit}','${code}'),'${code}')`),unit);
  assert.equal(run(`minorUnits('${unit}','${code}')`),1n,code);
  assert.throws(()=>run(`minorUnits('0.0001','${code}')`));
}
assert.equal(run("matchingCurrencies('Botswana')[0].code"),'BWP');
assert.equal(run("matchingCurrencies('Mauritian Rupee')[0].code"),'MUR');
assert.equal(run("matchingCurrencies('Japan')[0].code"),'JPY');
assert.equal(run("matchingCurrencies('kwd')[0].code"),'KWD');
assert.equal(run("matchingCurrencies('not-a-currency').length"),0);
context.input={dataset:{preferred:'USD,ZAR'},hasAttribute:name=>name==='data-budget-only'};
assert.equal(run("currencyOptions(input,'').map(row=>row.code).join(',')"),'USD,ZAR');
assert.equal(run("currencyOptions(input,'South Africa')[0].code"),'ZAR');
assert.equal(run("currencyOptions(input,'Japan').length"),0);
assert.equal(run("currencyOptions(input,'JPY').length"),0);
context.input.hasAttribute=()=>false;
assert.equal(run("currencyOptions(input,'').length"),rows.length,'Normal pickers keep the entire catalogue');
assert.equal(run("currencyOptions(input,'Japan')[0].code"),'JPY');
console.log('All 153 currency codes and minor units match the database. Exact inputs and country, code and name searches passed.');
