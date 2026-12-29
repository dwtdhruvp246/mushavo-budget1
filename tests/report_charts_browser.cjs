'use strict';

// Controls 10–24, 36, 38–40, 51–52, 65–73 and 83–84.
// Exercise the shipped chart controls with fictional local records only.
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {pathToFileURL}=require('node:url');
const {spawnSync}=require('node:child_process');

async function exercise() {
  const check=(ok,message)=>{if(!ok)throw Error(message);};
  const panel=()=>root.querySelector('[data-report-charts]');
  const get=selector=>{
    const node=panel()?.querySelector(selector);
    check(node,'Missing chart element '+selector);
    return node;
  };
  const field=key=>get('[data-chart-field="'+key+'"]');
  const kind=key=>get('[data-chart-kind="'+key+'"]');
  const text=()=>get('[data-chart-result]').textContent;
  const total=(amount,code='USD')=>check(get('[data-chart-total]').textContent.includes(money(amount,code)),
    'Expected '+money(amount,code)+' in '+get('[data-chart-total]').textContent);
  function fits(label) {
    const box=panel();
    check(box && box.clientWidth>0 && box.scrollWidth<=box.clientWidth+1 &&
      document.documentElement.scrollWidth<=innerWidth+1,label+' overflow or hidden panel');
    const {left,right}=box.getBoundingClientRect();
    for(const node of box.querySelectorAll('select,button,[data-chart-visual]')) {
      const bounds=node.getBoundingClientRect();
      check(bounds.width>0 && bounds.left>=left-1 && bounds.right<=right+1,label+' clipped '+node.tagName);
      if(node.matches('select'))check(node.labels.length || node.getAttribute('aria-label') ||
        node.getAttribute('aria-labelledby'),label+' missing select label');
      if(node.matches('button'))check(node.textContent.trim() || node.getAttribute('aria-label'),label+' unnamed button');
    }
  }
  function visual(which) {
    for(const k of ['pie','bar'])check(kind(k).getAttribute('aria-pressed')===String(k===which),'Wrong toggle state for '+k);
    check(get('[data-chart-visual="'+which+'"]').getBoundingClientRect().height>0,'Invisible '+which);
    fits(which);
  }
  function change(key,value) {
    const select=field(key);
    select.focus();
    select.value=value;
    check(select.value===value,'Missing '+key+' option '+value);
    select.dispatchEvent(new Event('change',{bubbles:true}));
    check(document.activeElement===field(key),'Lost focus changing '+key);
    check(field(key).value===value,'Lost '+key+' filter');
  }
  function toggle(which) {
    kind(which).focus();
    kind(which).click();
    check(document.activeElement===kind(which),'Lost focus switching charts');
    visual(which);
  }
  const unsafe='<em data-injected>Food & drink</em>';
  const long='Unbroken'.repeat(12);
  const bill=(id,category,name)=>({id,category,name,currency:'USD',workspace_id:'home'});
  const payment=(bill_id,paid_date,amount,payer_name,method)=>({bill_id,paid_date,amount,payer_name,payer:payer_name,method});
  session={user:{id:'owner'},access_token:'fixture',appAccess:{customer:true}};
  globalThis.reportsTrial={allowed:scope=>scope===data};
  const render=(html,business=false)=>{
    root.innerHTML='<div class="workspace-screen'+(business?' business-frame':'')+'"><div class="shell workspace-shell">'+
      '<main class="workspace-content" id="workspace-content" data-workspace-page="Reports">'+
      (business?'<div class="biz-screen"><div class="biz-report">'+html+'</div></div>':html)+'</main></div></div>';
  };
  for(const workspace of ['Personal','Family']){
    data={userId:'owner',role:'Owner',w:{kind:workspace,id:'home',plan:workspace,owner_id:'owner',currency:'USD',paid_through:'2099-01-01'},
      bills:[bill('food',unsafe,'Lunch'),bill('home',long,'Rent')],
      payments:[payment('food','2026-12-02','10.25','Sam','Cash'),payment('home','2026-12-12','39.75','Kay','Card'),
        payment('food','2026-11-05','5.00','Sam','Cash')]};
    render(spendingTrends.customer(data,'2026-12','USD','2026-12-29'));
    await document.fonts.ready;
    visual('pie');
    total('50.00');
    check(text().includes(unsafe) && text().includes(long) && !root.querySelector('[data-injected]'),'Unsafe category text');
    // Two unequal slices should place their labels on opposite sides of
    // the centre, away from the vertical seam at twelve o'clock.
    const labels=Array.from(get('[data-chart-visual="pie"]').querySelectorAll('svg text'));
    const xs=labels.map(node=>Number(node.getAttribute('x')));
    check(xs.length===2 && xs[0]*xs[1]<0 && Math.abs(xs[0]-xs[1])>20,'Misplaced pie labels');
    toggle('bar');
    change('period','3');
    total('55.00');
    change('group','month');
    check(text().includes('Nov') && text().includes('Dec'),'Missing paid months');
    const food=Array.from(field('category').options).find(o=>o.textContent===unsafe);
    check(food,'Missing category');
    change('category',food.value);
    total('15.25');
    change('group','name');
    check(text().includes('Lunch') && !text().includes('Rent'),'Wrong filtered bill labels');
    toggle('pie');
    total('15.25');
    toggle('bar');
    get('[data-chart-reset]').click();
    visual('pie');
    check(field('period').value==='1' && field('category').selectedIndex===0 &&
      field('group').value==='category','Incomplete chart reset');
    total('50.00');
    change('group','method');
    check(text().includes('Cash') && text().includes('Card'),'Payment methods missing');
    if(workspace==='Family'){
      change('group','payer');
      check(text().includes('Kay') && text().includes('Sam'),'Family payer breakdown missing');
      const kay=Array.from(field('payer').options).find(o=>o.textContent==='Kay');
      check(kay,'Missing payer');
      change('payer',kay.value);
      total('39.75');
      change('category',food.value);
      check(!panel().querySelector('[data-chart-total]') && text().includes('No spending'),'Missing empty state');
      get('[data-chart-reset]').click();
      total('50.00');
    }else check(!field('group').querySelector('[value="payer"]'),'Family payer option leaked into Personal');
    fits(workspace);
  }
  data={userId:'owner',role:'Owner',w:{id:'shop',kind:'Business',plan:'Business',owner_id:'owner',
    paid_through:'2099-01-01',currency:'USD'},businessBook:{read_role:'Owner'}};
  const rows=[
    {key:'payment/1',date:'2026-12-06',currency:'USD',amount:'9.95',status:'Paid',category:'Stock',source:'Card',type:'Bill settlement'},
    {key:'fee/1',date:'2026-12-07',currency:'KWD',amount:'0.125',status:'Paid',category:'Transfer fee',source:'Transfer',type:'Transfer fee'}
  ];
  render(spendingTrends.business({rows,filters:{},asOf:'2026-12-29'}),true);
  for(const {amount,currency,source} of rows){
    change('currency',currency);
    change('group','source');
    total(amount,currency);
    check(text().includes(source),'Wrong currency source');
    toggle('bar');
    toggle('pie');
  }
}

const chrome=[process.env.CHROME_BIN,'/usr/bin/google-chrome','/usr/bin/chromium'].find(p=>p&&fs.existsSync(p));
assert.ok(chrome,'Set CHROME_BIN to Chrome or Chromium.');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'report-charts-'));
try {
  const asset=name=>pathToFileURL(path.join(__dirname,'../dist',name)).href;
  const css=['style','workspace-content','workspace-nav','spending-trends','mushavo','theme','business-ledger'];
  const js=['currency-data','currency-core','runtime','spending-trends'];
  fs.writeFileSync(path.join(dir,'view.html'),'<!doctype html><meta charset="utf-8">'+
    '<meta http-equiv="Content-Security-Policy" content="connect-src \'none\'; form-action \'none\'">'+
    css.map(name=>'<link rel="stylesheet" href="'+asset(name+'.css')+'">').join('')+
    '<body data-surface="workspace"><div id="app"></div><dialog id="dialog"></dialog>'+
    '<script>const tab=()=>"Reports",selectedTab=tab,month="2026-12",currency="USD";</script>'+
    js.map(name=>'<script src="'+asset(name+'.js')+'"></script>').join('')+
    '<script>const done=s=>parent.postMessage(s,"*");('+exercise.toString()+')().then(()=>done("passed"),e=>done(e.stack||String(e)))</script>');
  // A fixed-width frame avoids the platform-specific minimum Chrome window width.
  for(const width of [320,1200]){
    const file=path.join(dir,'index.html');
    fs.writeFileSync(file,'<!doctype html><output id="result">pending</output>'+
      '<script>onmessage=e=>document.getElementById("result").textContent=e.data;</script>'+
      '<iframe width="'+width+'" height="960" src="view.html?tab=Reports"></iframe>');
    const run=spawnSync(chrome,['--headless=new','--no-sandbox','--disable-dev-shm-usage','--disable-gpu',
      '--disable-background-networking','--allow-file-access-from-files','--user-data-dir='+path.join(dir,'profile'+width),
      '--window-size=1360,1050','--virtual-time-budget=5000','--dump-dom',pathToFileURL(file).href],
      {encoding:'utf8',timeout:30000,maxBuffer:1024*1024});
    assert.equal(run.status,0,run.error?.message || 'Could not run Chrome');
    const result=run.stdout.match(/<output id="result">([^<]*)<\/output>/)?.[1];
    assert.equal(result,'passed','Report charts at '+width+'px, '+result);
  }
  console.log('Chrome verified report chart filters, totals, focus, safe labels and layout across all workspaces.');
}finally{fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
