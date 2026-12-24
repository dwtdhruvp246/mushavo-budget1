'use strict';

// Isolated Chrome fixture, controls 10–24, 44–47, 58–59, 65–73 and 101–105.
// Uses the production styles and a new account surface in the same document.
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const os=require('node:os');

async function exercise(){
  const check=(ok,label)=>{if(!ok)throw Error(label)};
  const frame=document.querySelector('iframe');
  const w=frame.contentWindow,d=frame.contentDocument;
  const select=s=>d.querySelector(s);
  const box=s=>select(s).getBoundingClientRect();
  const pins=()=>[...d.querySelectorAll('.mb-section-pin')];
  const title=()=>pins().map(p=>p.textContent).join('|');
  const paint=()=>new Promise(resolve=>w.requestAnimationFrame(()=>w.requestAnimationFrame(()=>w.requestAnimationFrame(resolve))));
  const move=async(y)=>{w.scrollTo({top:y,behavior:'instant'});await paint()};
  const mount=async(html,width,surface)=>{
    await move(0);
    frame.width=width;
    d.body.dataset.surface=surface;
    select('#app').innerHTML=html;
    await paint();
    check(!pins().length,'Title duplicated at page start');
  };
  const content='<div style="height:820px"><button type="button">Open</button><h3 class="item">Individual record</h3></div>';
  const panel=(cls,label,id)=>'<section class="'+cls+'"><header class="'+(cls==='staff-panel'?'staff-panel-head':'settings-card-head')+
    '"><div><h2 id="'+id+'">'+label+'</h2></div><button type="button">Edit</button></header>'+content+'</section>';
  const work=(body,extra='')=>'<div class="workspace-screen '+extra+'"><header class="workspace-topbar">Mushavo</header>'+
    '<div class="workspace-shell shell"><main class="workspace-content">'+body+'</main></div></div>';
  const staff='<div class="staff-app"><header class="staff-header"><div class="staff-header-inner">Admin</div></header>'+
    '<div class="staff-layout"><aside class="staff-sidebar"><h2>Navigation</h2></aside><main class="staff-content">'+
    '<h1>Plans</h1>'+panel('staff-panel','Plan features','first')+panel('staff-panel','Published prices','second')+'</main></div></div>';
  const cases=[
    [staff,1440,'staff','.staff-header','Plan features','Published prices'],
    [staff,320,'staff','.staff-header','Plan features','Published prices'],
    [work(panel('settings-card panel','Account settings','first')+panel('settings-card panel','Bill reminders','second')),390,'workspace','.workspace-topbar','Account settings','Bill reminders'],
    [work('<div class="biz-panel"><div class="biz-panel-head"><div><h2 id="first">Reporting</h2></div></div>'+content+'</div>'+
      '<div class="biz-panel"><h2 id="second">Financial activity</h2>'+content+'</div>','business-frame'),1024,'workspace','.workspace-topbar','Reporting','Financial activity'],
    ['<header class="pub-header" data-menu-ready data-compact><div class="nav">Menu</div></header><main class="wrap public-page"><div class="policy-body">'+
      '<section class="policy-section"><h2 id="first">Data and privacy</h2>'+content+'</section>'+
      '<section class="policy-section"><h2 id="second">Your requests</h2>'+content+'</section></div></main>',375,'public','.pub-header','Data and privacy','Your requests']
  ];
  for(const [html,width,surface,bar,a,b] of cases){
    await mount(html,width,surface);
    const edge=box(bar).bottom,total=d.documentElement.scrollHeight;
    const first=box('#first').top-edge,second=box('#second').top-edge;
    await move(first+210);
    check(title()===a,'Missing pinned '+a+' at '+width+' got '+title());
    const pin=pins()[0], rect=pin.getBoundingClientRect();
    check(Math.abs(rect.top-edge)<1 && rect.left>=box('main').left-1 && rect.right<=box('main').right+1,'Header obstructs navigation '+a);
    check(pin.closest('[aria-hidden=true]')&&!pin.querySelector('button,a,input,[id]')&&d.querySelectorAll('#first').length===1,'Copied controls or semantics');
    check(d.documentElement.scrollHeight===total,'Layout shifted');
    await move(second-rect.height/2);
    const pushed=pins()[0].getBoundingClientRect();
    check(title()===a&&pushed.top<edge-5&&Math.abs(pushed.bottom-box('#second').top)<2,'Next title must push '+a);
    await move(second+90);
    check(title()===b,'Wrong second title '+title());
    await move(first+120);
    check(title()===a,'Reverse scroll lost '+a);
    select('#first').textContent='New <b>label</b>';
    await paint();
    check(title()==='New <b>label</b>'&&!pins()[0].querySelector('b'),'Unsafe or stale text');
    select('#app').innerHTML='<main><h1>Signed out</h1></main>';
    await paint();
    // A browser may retain the scroll position during a route replacement.
    // No label from the previous account can appear, even before scrolling up.
    check(pins().every(p=>p.textContent==='Signed out'),'Stale account title '+title()+' at '+width);
    await move(0);
    check(!pins().length,'Pinned a title at the beginning of a new page');
  }
  await mount(work('<div class="family-hub"><div class="fh-ledgers">'+panel('fh-panel','Members','first')+
    panel('fh-panel','Invitations','second')+'</div></div>'),1540,'workspace');
  await move(250);
  check(title()==='Members|Invitations'&&pins()[0].getBoundingClientRect().right<pins()[1].getBoundingClientRect().left,'Overlapping Family columns');
  frame.width=360;
  await new Promise(resolve=>setTimeout(resolve,80));
  await move(250);
  check(title()==='Members','Mobile Family layout lost its current column');
  select('#first').closest('section').hidden=true;
  await paint();
  check(!title().includes('Members'),'Hidden heading remained pinned');
  await mount('<main class="mobile-login"><section><h1>Sign in</h1><form>'+content+'</form></section></main>',320,'auth');
  await move(150);
  check(title()==='Sign in','Account form title');
}

async function run(){
  const chrome=[process.env.CHROME_BIN,'/usr/bin/google-chrome','/usr/bin/google-chrome-stable','/usr/bin/chromium'].find(p=>p&&fs.existsSync(p));
  assert.ok(chrome,'Missing test Chrome');
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'mb-sections-'));
  const css=['style','workspace-nav','workspace-content','family-hub','business-ledger','staff','public','mushavo','theme','section-headers'];
  const fixture='<!doctype html><meta charset="utf-8">'+css.map(n=>'<link rel="stylesheet" href="/'+n+'.css">').join('')+
    '<body><div id="app"></div><script src="/section-headers.js"></script>';
  let done,fail,child,timer;
  const result=new Promise((ok,bad)=>{done=ok;fail=bad});
  const server=http.createServer((req,res)=>{
    if(req.url==='/'){
      res.setHeader('Content-Type','text/html');
      return res.end('<!doctype html><iframe src="/surface" height="680"></iframe><script>'+
        'onload=()=>('+exercise.toString()+')().then(()=>fetch("/pass")).catch(e=>fetch("/fail?"+encodeURIComponent(e.message)))</script>');
    }
    if(req.url==='/surface'){res.setHeader('Content-Type','text/html');return res.end(fixture)}
    if(req.url==='/pass'){done();return res.end()}
    if(req.url.startsWith('/fail?')){fail(Error(decodeURIComponent(req.url.slice(6))));return res.end()}
    if([...css.map(n=>'/'+n+'.css'),'/section-headers.js','/assets/inter-latin.woff2'].includes(req.url)){
      const file=path.join(__dirname,'../dist',req.url);
      if(fs.existsSync(file)){
        res.setHeader('Content-Type',req.url.endsWith('.js')?'text/javascript':req.url.endsWith('.css')?'text/css':'font/woff2');
        return res.end(fs.readFileSync(file));
      }
    }
    res.writeHead(404).end();
  });
  try{
    await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
    child=spawn(chrome,['--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage','--disable-background-networking',
      '--no-first-run','--window-size=1700,900','--user-data-dir='+profile,'http://127.0.0.1:'+server.address().port+'/'],{stdio:'ignore'});
    child.on('error',fail).on('exit',()=>fail(Error('Chrome exited before checks completed')));
    timer=setTimeout(()=>fail(Error('Chrome timed out on sticky section checks')),26000);
    await result;
    console.log('Chrome verified section handoffs, navigation offsets, account switches, desktop columns and narrow screens.');
  }finally{
    clearTimeout(timer);
    if(child?.pid&&child.exitCode===null){const closed=new Promise(ok=>child.once('close',ok));child.kill();await closed}
    server.closeAllConnections();await new Promise(ok=>server.close(ok));
    await fs.promises.rm(profile,{recursive:true,force:true,maxRetries:8,retryDelay:180});
  }
}
run().catch(error=>{console.error(error);process.exitCode=1});
