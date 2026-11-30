'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {setImmediate: settle} = require('node:timers/promises');
const load = file => fs.readFileSync(path.join(__dirname, '../dist', file + '.js'), 'utf8');

function fire(target, type, from = target, canceled = false) {
  const event = new Event(type, {cancelable:true});
  if (from !== target) Object.defineProperty(event, 'target', {value:from});
  if (canceled) event.preventDefault();
  target.dispatchEvent(event);
  return event;
}

function worker(state = 'activated') {
  return Object.assign(new EventTarget(), {
    state, messages:[],
    postMessage(message) { this.messages.push(message.type); }
  });
}

// Each call creates an independent window. Both windows can observe the same worker.
function clientPage({url = 'https://fixture.invalid/workspace?workspace=household&tab=Payments',
  controlled = true, hasActive = controlled, waiting = null, online = true, native, supported = true, registrationFailures = 0, workspaceUI = false} = {}) {
  let now = 300000, updateCount = 0, failCheck = false, timerId = 0;
  const registrations = [], reloads = [], intervals = new Map();
  const elements = [], observers = new Map();
  class Element extends EventTarget {
    constructor(tagName) {
      super();
      this.tagName = tagName.toUpperCase();
      this.children = [];
      this.attributes = new Map();
      this.textContent = '';
      elements.push(this);
    }
    setAttribute(key, value) { this.attributes.set(key,String(value)); }
    getAttribute(key) { return this.attributes.get(key) ?? null; }
    hasAttribute(key) { return this.attributes.has(key); }
    append(...children) {
      for (const child of children) {
        if (child.parentNode) child.parentNode.children=child.parentNode.children.filter(node=>node!==child);
        child.parentNode = child.parentElement = this;
        this.children.push(child);
      }
    }
    focus() { document.activeElement=this; }
  }
  const promotion = new Element('aside');
  promotion.setAttribute('data-install-promotion','');
  const document = Object.assign(new EventTarget(), {
    readyState:'complete', visibilityState:'visible',
    activeElement:new Element('input'),
    body:new Element('body'),
    createElement:tag=>new Element(tag),
    getElementById:id=>elements.find(el=>el.id===id) || null,
    querySelector(selector) {
      return selector==='#workspace-navigation[aria-modal="true"]' && rail?.getAttribute('aria-modal')==='true' ? rail : null;
    },
    querySelectorAll:selector=>selector.includes('[data-install-promotion]') ? [promotion] : []
  });
  let app, rail, dialog;
  if (workspaceUI) {
    app=new Element('div'); app.id='app';
    rail=new Element('aside'); rail.id='workspace-navigation'; app.append(rail);
    dialog=new Element('dialog'); dialog.id='dialog'; dialog.open=false;
    document.body.append(app,dialog);
  }
  const registration = Object.assign(new EventTarget(), {waiting, installing:null, active:hasActive ? worker() : null,
    async update() { updateCount++; if (failCheck) throw Error('Unavailable update check'); return this; }});
  const serviceWorker = Object.assign(new EventTarget(), {controller:controlled ? registration.active : null,
    async register(script, options) {
      registrations.push([script,options]);
      if (registrationFailures-- > 0) throw Error('Registration unavailable');
      return registration;
    }});
  const navigator = {onLine:online};
  if (supported) navigator.serviceWorker = serviceWorker;
  const location = new URL(url);
  location.reload = () => reloads.push(location.href);
  const events = new EventTarget();
  const context = {
    window:null, document, navigator, location, console, URL, URLSearchParams, queueMicrotask,
    HTMLElement:Element, MutationObserver:class {
      constructor(callback) {this.callback=callback;}
      observe(target) {observers.set(target,this.callback);}
    }, Date:class extends Date {static now() {return now;}},
    performance:{now:()=>now},
    setInterval(fn, delay) { intervals.set(++timerId,{fn,delay,next:now+delay}); return timerId; },
    clearInterval(id) { intervals.delete(id); },
    addEventListener:events.addEventListener.bind(events), dispatchEvent:events.dispatchEvent.bind(events),
    ...native
  };
  context.window = context;
  vm.runInNewContext(load('release-update'),context);
  return {
    registrations, reloads, document, promotion, rail, dialog,
    drawer(open) {
      rail.setAttribute('aria-modal',String(open));
      fire(document,'workspace-drawer-change');
    },
    modal(open) {dialog.open=open; observers.get(dialog)?.();},
    replaceWorkspace() {rail=null; app.children=[]; observers.get(app)?.();},
    advance(ms) {
      const end=now+ms;
      for (;;) {
        const next=Math.min(...Array.from(intervals.values(), timer=>timer.next));
        if (next>end) break;
        now=next;
        for (const timer of intervals.values()) if (timer.next===next) { timer.next+=timer.delay; timer.fn(); }
      }
      now=end;
    },
    setFail:value=>{failCheck=value;}, get checks() {return updateCount;},
    network(value) { navigator.onLine=value; fire(events,value?'online':'offline'); },
    visibility(value) { document.visibilityState=value; fire(document,'visibilitychange'); },
    notices:()=>elements.filter(el=>el.id==='release-update-notice' && el.parentElement),
    click() { const button=elements.find(el=>el.tagName==='BUTTON'); assert.ok(button,'Missing Refresh page button'); fire(button,'click'); },
    activate(next) {
      next.state='activated'; registration.waiting=null; registration.active=next;
      serviceWorker.controller=next; fire(serviceWorker,'controllerchange');
    },
    activating(next) { next.state='activating'; registration.waiting=null; fire(next,'statechange'); },
    found(next) { registration.installing=next; fire(registration,'updatefound'); },
    installed(next) { next.state='installed'; registration.waiting=next; registration.installing=null; fire(next,'statechange'); }
  };
}

async function checksAndRoutes() {
  const p=clientPage();
  await settle();
  assert.equal(p.registrations.length,1);
  const [script,options]=p.registrations[0];
  assert.equal(script,'/sw.js');
  assert.equal(options.scope,'/');
  assert.equal(options.updateViaCache,'none');
  assert.equal(p.checks,1);
  p.advance(14999); p.visibility('visible');
  assert.equal(p.checks,1,'Foreground checks must respect the 15-second interval');
  p.visibility('hidden'); p.advance(45000);
  assert.equal(p.checks,1,'A background tab ran a network check');
  p.visibility('visible'); await settle();
  assert.equal(p.checks,2);
  p.network(false); p.advance(16000); p.visibility('visible');
  assert.equal(p.checks,2,'An offline tab ran a network check');
  p.network(true); await settle();
  assert.equal(p.checks,3);
  p.advance(20); p.network(false); p.network(true); await settle();
  assert.equal(p.checks,4,'Reconnecting must bypass the foreground throttle');
  p.advance(14999); await settle(); assert.equal(p.checks,4);
  p.setFail(true); p.advance(1); await settle();
  assert.equal(p.checks,5);
  p.setFail(false); p.advance(15000); await settle();
  assert.equal(p.checks,6,'A failed check blocked a later update');
  assert.equal(p.notices().length,0);
  const retry=clientPage({registrationFailures:1}); await settle();
  assert.equal(retry.checks,0); retry.advance(15000); await settle(); assert.equal(retry.checks,1);
  const offline=clientPage({online:false}); await settle();
  assert.equal(offline.checks,0); offline.network(true); await settle(); assert.equal(offline.checks,1);

  for (const options of [{supported:false},{url:'file:///workspace/index.html'},
    {native:{cordova:{}}},{native:{Capacitor:{isNativePlatform:()=>true}}},{native:{ReactNativeWebView:{}}},
    ...['/account-link/','/confirm-email/','/sign-in/?code=fixture','/#access_token=fixture&type=recovery']
      .map(path=>({url:'https://fixture.invalid'+path}))]) {
    const excluded=clientPage(options); await settle();
    assert.equal(excluded.registrations.length,0,'Unexpected registration on an excluded surface');
  }
  const requestReset=clientPage({url:'https://fixture.invalid/forgot-password/'}); await settle();
  assert.equal(requestReset.registrations.length,1);
}

async function lifecycle() {
  const first=clientPage({controlled:false});
  await settle();
  const initial=worker('installing'); first.found(initial); first.installed(initial); first.activate(initial);
  assert.equal(first.notices().length,0,'First installation should open normally');
  const next=worker('installing');
  first.found(next);
  assert.equal(first.notices().length,0,'Notice appeared before installation finished');
  const focused=first.document.activeElement;
  first.installed(next); first.found(next);
  assert.equal(first.notices().length,1);
  assert.equal(first.document.activeElement,focused);
  assert.equal(first.promotion.hidden,true);
  const [notice]=first.notices();
  assert.equal(notice.getAttribute('role'),'status');
  assert.equal(notice.getAttribute('aria-live'),'polite');
  assert.deepEqual(notice.children[0].children.map(node=>node.textContent), [
    'A new version is ready','Refresh the page to use the latest version. This notice will remain until you refresh.'
  ]);
  assert.deepEqual(notice.children.filter(node=>node.tagName==='BUTTON').map(node=>node.textContent), ['Refresh page']);
  first.activate(next);
  assert.equal(first.reloads.length,0);
  first.click();
  assert.deepEqual(first.reloads,['https://fixture.invalid/workspace?workspace=household&tab=Payments']);

  const overlay=clientPage({workspaceUI:true,waiting:worker('installed')}); await settle();
  const [sameNotice]=overlay.notices();
  assert.equal(sameNotice.parentNode,overlay.document.body);
  overlay.drawer(true); assert.equal(sameNotice.parentNode,overlay.rail,'Notice outside the mobile menu keyboard scope');
  overlay.modal(true); assert.equal(sameNotice.parentNode,overlay.dialog,'Open dialog must take priority over the drawer');
  overlay.modal(false); assert.equal(sameNotice.parentNode,overlay.rail);
  overlay.drawer(false); assert.equal(sameNotice.parentNode,overlay.document.body);
  overlay.drawer(true); overlay.replaceWorkspace();
  assert.deepEqual(overlay.notices(),[sameNotice]);
  assert.equal(sameNotice.parentNode,overlay.document.body,'Shell replacement discarded the notice');

  const waiting=worker('installed');
  const firstWithWaitingUpdate=clientPage({controlled:false,hasActive:true,waiting}); await settle();
  assert.equal(firstWithWaitingUpdate.notices().length,1);
  const stillFirstInstall=clientPage({controlled:false,waiting:worker('installed')}); await settle();
  assert.equal(stillFirstInstall.notices().length,0);
  const personal=clientPage({waiting}), business=clientPage({waiting});
  await settle();
  assert.equal(personal.notices().length,1); assert.equal(business.notices().length,1);
  personal.click();
  assert.deepEqual(waiting.messages,['SKIP_WAITING']);
  assert.equal(personal.reloads.length,0,'Activation must precede the requested reload');
  personal.activate(waiting); business.activate(waiting);
  assert.equal(personal.reloads.length,1); assert.equal(business.reloads.length,0);
  assert.equal(business.notices().length,1);
  business.click();
  assert.equal(business.reloads.length,1);

  const inTransition=clientPage(), activating=worker('installing'); await settle();
  inTransition.found(activating); inTransition.installed(activating); inTransition.activating(activating);
  inTransition.click();
  assert.equal(inTransition.reloads.length,0,'An activating worker does not yet control this page');
  inTransition.activate(activating); assert.equal(inTransition.reloads.length,1);

  const twoReleases=clientPage(), newest=worker('installing'); await settle();
  twoReleases.activate(worker()); twoReleases.found(newest); twoReleases.installed(newest);
  twoReleases.click();
  assert.deepEqual(newest.messages,['SKIP_WAITING'],'Refresh should target the newest waiting release');
  assert.equal(twoReleases.reloads.length,0);
  twoReleases.activate(newest); assert.equal(twoReleases.reloads.length,1);

  const abandoned=worker('installed'), superseded=clientPage({waiting:abandoned}); await settle();
  superseded.click(); abandoned.state='redundant'; fire(abandoned,'statechange');
  const replacement=worker('installing');
  superseded.found(replacement); superseded.installed(replacement); superseded.activate(replacement);
  assert.equal(superseded.reloads.length,0,'Consent to an abandoned update leaked into a different release');
  superseded.click(); assert.equal(superseded.reloads.length,1);

  const noHandle=clientPage(); await settle(); noHandle.activate(worker()); noHandle.click();
  assert.equal(noHandle.reloads.length,1);
  // The simulated reload returns without navigating, like canceling beforeunload.
  noHandle.activate(worker());
  assert.equal(noHandle.reloads.length,1,'Canceling a reload must release its per-tab intent');
  noHandle.click(); assert.equal(noHandle.reloads.length,2,'The notice should allow another manual attempt');

  const gone=worker('installed'); gone.postMessage=()=>{throw Error('Worker retired');};
  const failed=clientPage({waiting:gone}); await settle(); failed.click();
  assert.equal(failed.reloads.length,1,'A retired worker must fall back to a current-location reload');
}

async function draftProtection() {
  const document=Object.assign(new EventTarget(),{forms:[]});
  const window=new EventTarget();
  const ctx={document,window,queueMicrotask,getComputedStyle:el=>({visibility:el.visibility})};
  vm.runInNewContext(load('unsaved-work'),ctx);
  const guard=ctx.unsavedWork;
  function form() {
    const record={isConnected:true,visibility:'visible',hidden:false,filtered:false,closedDialog:false,hasBox:true,
      closest(selector) {
        if (this.hidden && selector.includes('[hidden]') || this.filtered && selector.includes('[data-filter-form]') ||
            this.closedDialog && selector.includes('dialog:not([open])')) return this;
        return null;
      },
      getClientRects() { return this.hasBox ? [{}] : []; }};
    document.forms.push(record);
    return record;
  }
  const edit=(f,type='input')=>fire(document,type,{form:f});
  function warning() {
    const event=new Event('beforeunload',{cancelable:true});
    // A BeforeUnloadEvent supports assigning returnValue in addition to preventDefault().
    Object.defineProperty(event,'returnValue',{writable:true,value:undefined});
    window.dispatchEvent(event);
    return event.defaultPrevented;
  }
  assert.equal(warning(),false);
  const f=form();
  edit(f,'change'); assert.equal(warning(),true);
  for (const [key,value] of [['hidden',true],['closedDialog',true],['visibility','hidden'],
    ['hasBox',false],['isConnected',false],['filtered',true]]) {
    const previous=f[key];
    f[key]=value; assert.equal(warning(),false,'Inactive form blocked navigation: '+key);
    f[key]=previous; assert.equal(warning(),true,'Returning to visible draft lost protection: '+key);
  }
  fire(document,'reset',f,true); await settle();
  assert.equal(warning(),true,'A canceled reset discarded unsaved edits');
  fire(document,'reset',f);
  edit(f); await settle();
  assert.equal(warning(),true,'A new edit after reset was discarded');
  fire(document,'reset',f); await settle(); assert.equal(warning(),false);

  for (const key of ['hidden','closedDialog','filtered']) {
    const inactive=form(); inactive[key]=true; edit(inactive); inactive[key]=false;
    assert.equal(warning(),false,'Edits on an inactive form were tracked: '+key);
  }
  fire(document,'input',{form:null});
  assert.equal(warning(),false);

  edit(f); const save=guard.begin(f), exporting=guard.begin();
  assert.equal(warning(),true);
  save(true); save(true);
  assert.equal(warning(),true,'Finishing one save cleared a different operation');
  exporting(); assert.equal(warning(),false,'A successful save retained its draft');
  edit(f); const aborted=guard.begin(f); aborted(false);
  assert.equal(warning(),true,'A canceled or unsuccessful save cleared its form');
  const saving=guard.begin(f); edit(f); saving(true);
  assert.equal(warning(),true,'A successful earlier save cleared an edit made during the save');
  const second=form(); edit(second);
  guard.begin(f)(true); assert.equal(warning(),true,'Saving one draft cleared another form');
  second.isConnected=false; document.forms.splice(document.forms.indexOf(second),1);
  assert.equal(warning(),false,'A removed form blocked navigation');
}

(async () => {
  await checksAndRoutes();
  await lifecycle();
  await draftProtection();
  console.log('Release detection, per-tab refresh, offline recovery and unsaved-work guards passed.');
})().catch(error=>{console.error(error);process.exitCode=1;});
