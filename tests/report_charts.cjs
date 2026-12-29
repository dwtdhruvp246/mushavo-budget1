'use strict';
// Isolated fixtures for controls 10–24, 36, 38–40, 51–52, 58–59, 83–84 and 90–92.
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const listeners={};
const ctx=vm.createContext({Intl,navigator:{language:'en-GB'},session:{user:{id:'owner'}},
  document:{addEventListener:(type,handler)=>{listeners[type]=handler;}},
  reportsTrial:{allowed:scope=>scope===ctx.data&&!scope.expired},
  selectedTab:()=>'Reports',safe:s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')});
const run=src=>vm.runInContext(src,ctx);
for(const file of ['currency-data','currency-core','spending-trends'])
  run(fs.readFileSync(path.join(__dirname,'../dist',file+'.js'),'utf8'));
const trends=run('const money=formattedAmount;spendingTrends');
const plain=html=>html.replaceAll('\xa0',' ');
const paid=(bill_id,amount,extra={})=>({bill_id,amount,paid_date:'2026-12-10',due_date:'2026-10-01',...extra});
const scope=ctx.data={w:{kind:'Personal',id:'home',currency:'USD'},role:'Owner',userId:'owner',
  bills:[{id:'old',currency:'USD',name:'Former rent',category:'Housing',archived_at:'2026-12-20'},
    {id:'snack',currency:'USD',purchase:true,name:'Lunch',category:'<Food>'},
    {id:'bad',currency:'USD',workspace_id:'away',category:'Hidden'},
    {id:'third',currency:'KWD',category:'Other currency'},{id:'yen',currency:'JPY'}],
  payments:[paid('old','39.75'),paid('snack','10.25'),paid('snack','5.01',{paid_date:'2026-11-30'}),
    paid('old','8.00',{paid_date:'2026-01-01'}),paid('snack','600.00',{paid_date:'2025-12-31'}),
    paid('old','11.00',{voided_at:'2026-12-11'}),paid('old','13.00',{reversed_at:'2026-12-11'}),
    paid('snack','2.00',{workspace_id:'away'}),paid('snack','3.00',{bills:{workspace_id:'away'}}),
    paid('old','4.00',{paid_date:'2026-12-30'}),paid('bad','7.00'),paid('missing','9.00'),
    paid('third','1.001'),paid('third','0.005'),paid('yen','1200')]};
const render=(code='USD')=>plain(trends.customer(scope,'2026-12',code,'2026-12-29'));
function controls(html) {
  const id=html.match(/data-report-charts="(\d+)"/)[1];
  const fields=Array.from(html.matchAll(/data-chart-field="(\w+)">([\s\S]*?)<\/select>/g),m=>
    ({dataset:{chartField:m[1]},value:m[2].match(/value="([^"]*)" selected/)[1]}));
  const out={innerHTML:html.split('data-chart-result')[1].split('</section>')[0]};
  const panel={dataset:{reportCharts:id},isConnected:true,querySelectorAll:q=>q==='[data-chart-field]'?fields:[],querySelector:()=>out};
  return (key,value)=>{
    const select=fields.find(f=>f.dataset.chartField===key);
    if(select)select.value=value;
    else assert.ok(['pie','bar','reset'].includes(key));
    const control={dataset:select?select.dataset:{chartKind:key==='reset'?'':key},closest:()=>panel,hasAttribute:()=>key==='reset'};
    const type=select?'change':'click';
    listeners[type]({type,target:{closest:()=>control}});
    return plain(panel.textContent||out.innerHTML);
  };
}
const html=render();
assert.match(html,/data-chart-total>USD 50.00</);
assert.match(html,/79.5%/);
assert.match(html,/&lt;Food&gt;/);
assert.doesNotMatch(html,/Hidden|Other currency|<Food>|data-chart-field="payer"|NaN|Infinity/);
const labels=Array.from(html.matchAll(/<text x="([^"]+)"/g),m=>Number(m[1]));
assert.ok(labels.length===2&&labels[0]*labels[1]<0);
const set=controls(html);
assert.match(set('group','name'),/Former rent/);
assert.match(set('period','3'),/USD 55.01/);
assert.match(set('period','12'),/USD 63.01/);
assert.match(set('bar'),/data-chart-visual="bar"/);
assert.match(set('group','month'),/Jan 2026.*Nov 2026.*Dec 2026/);
assert.match(set('reset'),/USD 50.00.*data-chart-visual="pie"/);
scope.expired=true;
assert.match(set('bar'),/Reopen Reports/);
scope.expired=false;
assert.match(render('KWD'),/data-chart-total>KWD 1.006/);
assert.match(render('JPY'),/data-chart-total>JPY 1,200/);
scope.w.kind='Family';
scope.role=null;
assert.equal(render(),'');
scope.role='Member';
scope.payments=['Sam','Sam','Sam (2)'].map((payer_name,i)=>paid('old','1.00',{payer:'private-id-'+i,payer_name}));
const family=render(),familySet=controls(family);
assert.doesNotMatch(family,/private-id/);
assert.equal((familySet('group','payer').match(/class="sc-key"/g)||[]).length,3);
assert.match(familySet('payer','2'),/data-chart-total>USD 1.00/);
scope.role=null;
assert.match(familySet('pie'),/Reopen Reports/);
scope.role='Owner';
scope.payments=[paid('old','90071992547409.93'),paid('snack','0.01')];
assert.match(render(),/data-chart-total>USD 90,071,992,547,409.94/);
scope.payments=[];
assert.match(render(),/No spending matches/);
scope.w.suspended=true;
assert.equal(render(),'');
ctx.data={w:{id:'shop',kind:'Business',currency:'USD'},role:'Reviewer',businessBook:{read_role:'Reviewer'}};
const rows=Array.from({length:67},(_,i)=>({date:'2026-01-02',amount:'0.10',currency:'USD',key:'payment/'+i,
  status:'Paid',type:'Payment',category:'Category '+i}));
for(const extra of [{key:'income/sale'},{key:'payment/void',raw:{voided_at:'2026-01-05'}},
  {key:'fee/old',raw:{reversed_at:'2026-01-06'}},{key:'payment/held',status:'Pending'},{date:'2025-12-31'}])
  rows.push({...rows[0],amount:'500.00',...extra});
rows.push({...rows[0],key:'fee/current',category:'Transfer fee',amount:'0.30'},
  {...rows[0],currency:'KWD',key:'payment/foreign',amount:'0.123'});
const report=plain(trends.business({rows,filters:{from:'2026-01-01'},asOf:'2026-12-29'})),business=controls(report);
assert.match(report,/data-chart-total>USD 7.00/);
assert.match(report,/Other \(61 groups\)/);
assert.match(business('currency','KWD'),/data-chart-total>KWD 0.123/);
ctx.data.businessBook.read_role='Member';
assert.match(business('pie'),/Reopen Reports/);
console.log('Report chart controls, exact totals, mixed currencies, reversals, historical bills, role changes and expiry passed.');
