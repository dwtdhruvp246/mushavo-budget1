'use strict';

// Headers and cards have different containing blocks (including frosted
// panels, clipped overflow and nested grids). Use one visual strip across
// them. Keep the real headings, links and keyboard controls in their panel.
(() => {
  const strip=document.createElement('div');
  strip.className='mb-section-pins';
  strip.setAttribute('aria-hidden','true');
  document.body.append(strip);

  const selector=[
    'main h1','main h2','main section > h3','main .staff-panel-head h3','main .bl-plan h3',
    'main .sf-chart h3','main [data-finance-breakdown] h3','main .exchange-calculator h3','main .trend-series h3',
    '.auth .pagehead h1','[data-section-title]'
  ].join(',');
  const ignore='nav,dialog,[role="dialog"],[hidden],[inert],[aria-hidden="true"],[data-no-section-pin],'+
    '[data-statement-row],li,.sg-card,.receipt-top';
  const pins=new Map();
  let sources,bar,frame;

  function remove(title,pin){
    title.removeAttribute('data-section-pinned');
    pin.remove();
    pins.delete(title);
  }
  function scan(){
    bar=document.querySelector('.workspace-topbar,.staff-header,.pub-header');
    sources=[];
    for(const title of document.querySelectorAll(selector)){
      if(title.closest(ignore)||title.querySelector('a,button,input,select,textarea'))continue;
      const page=title.closest('main,.auth,.policy-body')||title.parentElement;
      const panel=title.closest('section,article,.panel,.biz-panel,.staff-panel,.sf-chart,[data-finance-breakdown],.exchange-calculator,.trend-series,main')||page;
      sources.push({title,page,panel});
    }
  }
  function draw(){
    frame=0;
    if(!sources)scan();
    const top=Math.max(0,bar?.getBoundingClientRect().bottom||0);
    const height=strip.offsetHeight;
    const rows=[];
    // Measure before writing styles. A single pass handles every column,
    // including the uneven Family lists and desktop plan comparison.
    if(window.scrollY>0 && height && top+height<innerHeight){
      for(const {title,page,panel} of sources){
        const r=title.getBoundingClientRect();
        if(!r.width || !r.height || r.top>top+4*height || title.checkVisibility?.({visibilityProperty:true})===false)continue;
        const area=panel.getBoundingClientRect();
        const bounds=page.getBoundingClientRect();
        const left=Math.max(0,area.left,bounds.left);
        const right=Math.min(document.documentElement.clientWidth,area.right,bounds.right);
        if(right<=left)continue;
        const end=area.width<bounds.width*.8?area.bottom:bounds.bottom;
        rows.push({title,left,right,end,y:r.top});
      }
    }
    rows.sort((a,b)=>a.y-b.y);
    const active=new Set();
    strip.style.top=top+'px';
    for(let i=0;i<rows.length;i++){
      const {title,left,right,end,y}=rows[i];
      if(y>top)break;
      let stop=end;
      for(let j=i+1;j<rows.length;j++){
        const next=rows[j];
        if(next.left<right && next.right>left){
          // Bridge the gap between cards, but retire a short column
          // instead of floating its title over a long neighbouring list.
          if(next.y<=end+3*height)stop=next.y;
          break;
        }
      }
      if(stop<=top)continue;
      const label=(title.innerText??title.textContent).trim();
      if(!label)continue;
      active.add(title);
      let pin=pins.get(title);
      if(!pin){
        pin=document.createElement('div');
        pin.className='mb-section-pin';
        const text=document.createElement('span');
        text.dir='auto';
        pin.append(text);
        strip.append(pin);
        pins.set(title,pin);
        title.setAttribute('data-section-pinned','');
      }
      if(pin.firstChild.textContent!==label)pin.firstChild.textContent=label;
      const offset=Math.min(0,stop-top-height);
      pin.style.left=left+'px';
      pin.style.width=(right-left)+'px';
      pin.style.transform='translateY('+offset+'px)';
      pin.toggleAttribute('data-leaving',offset<0);
    }
    for(const [title,pin] of pins)if(!active.has(title))remove(title,pin);
  }
  function schedule(){
    if(!frame)frame=requestAnimationFrame(draw);
  }
  // The same document is reused on workspace, role and account switches.
  // Drop departed labels immediately, before the next frame can be shown.
  new MutationObserver(records=>{
    if(records.every(r=>strip.contains(r.target)))return;
    for(const [title,pin] of pins)if(!title.isConnected || title.closest(ignore))remove(title,pin);
    sources=null;
    schedule();
  }).observe(document.body,{subtree:true,childList:true,characterData:true,
    attributes:true,attributeFilter:['class','hidden','inert','aria-hidden','open','data-compact','data-section-title','data-no-section-pin']});
  // Keyboard navigation can land just beneath a pinned label without a
  // native scroll. Leave intentional scrolling and open dialogs alone.
  document.addEventListener('focusin',event=>{
    const el=event.target;
    if(!pins.size || !el.matches(':focus-visible') || !el.closest('main') || el.closest('dialog'))return;
    requestAnimationFrame(()=>{
      if(document.activeElement!==el)return;
      const r=el.getBoundingClientRect();
      for(const pin of pins.values()){
        const p=pin.getBoundingClientRect();
        if(r.left<p.right && r.right>p.left && r.top<p.bottom && r.bottom>p.top){
          window.scrollBy({top:r.top-p.bottom-8,behavior:'instant'});
          break;
        }
      }
    });
  });
  window.addEventListener('scroll',schedule,{passive:true});
  window.addEventListener('resize',schedule);
  window.addEventListener('pageshow',schedule);
  document.addEventListener('transitionend',schedule);
  if(typeof ResizeObserver!=='undefined')new ResizeObserver(schedule).observe(document.body);
  document.fonts?.ready.then(schedule);
  schedule();
})();
