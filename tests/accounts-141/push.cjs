'use strict';
// Offline only. Exercise the published Android bridge's four-field tap shape.
// No account, device identifier, token, email or web request leaves this fixture.
const assert=require('node:assert/strict'),{test}=require('node:test');
const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const js=fs.readFileSync(path.resolve(process.env.ANDROID_ASSETS,'push.js'),'utf8');
const uid=n=>'55555555-0000-4000-8000-'+String(n).padStart(12,'0');
const me=uid(1),other=uid(2),device=uid(3),w=uid(4),id=uid(5);
const prefs={enabled:true,bills:true,payments:true,subscription:true,grants:false,support:true,
  invitations:true,updates:true,admin:true,announcements:false};
const notice={id,kind:'payments',route:'business_notice',reference:w};
const settle=async()=>{for(let i=0;i<3;i++)await new Promise(resolve=>setImmediate(resolve));};
function fixture({type='business',tap=notice,staff=false,entry=false,missing=false}={}){
 const trace=[],display=[],listeners={},store=new Map(),active={enabled:true,bound:true,permission:'granted',device,saved:prefs,asked:true};
 const access={customer:true,staff_role:staff?'Finance':null,staff_mfa_required:false};
 const world={tap,rows:[{id:w,kind:type==='personal'?'Personal':'Business',owner_id:me,suspended:false}],grant:{...access},context:{account_type:type,user_id:me},role:'Owner',registration:{registered:true,prefs:{...prefs}}};
 const phone={
  addListener(n,cb){listeners[n]=cb;},
  async status({userId}){trace.push(['status',userId]);return {...active};},
  async enable({userId}){trace.push(['enable',userId]);return {device:active.device,token:'synthetic'};},
  async disable(){trace.push(['disable']);const old=active.device;Object.assign(active,{enabled:false,bound:false,device:uid(9)});return {device:old};},
  async remember({userId}){trace.push(['remember',userId]);},
  async takeTap({userId}){trace.push(['takeTap',userId]);let v=world.tap;world.tap=null;return v||{};}
 };
 const panel={setAttribute(){},addEventListener(){},replaceChildren(){},close(){this.open=false},open:false};
 const ctx={
   addEventListener(){},Capacitor:{Plugins:missing?{}:{MushavoPush:phone},isNativePlatform:()=>true},
   document:{hidden:false,createElement:()=>panel,body:{append(){}},querySelector:s=>s.includes('.company-entry')&&entry,addEventListener(){}},
   sessionStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)},
   navigator:{onLine:true},leaving:false,phoneLock:{blocked:()=>!!world.locked},
   mobileTransport:{requireNativeBuild:async()=>{}},staffDocument:staff,
   session:{user:{id:me},accountType:type,appAccess:access,access_token:'old-token'},
   adminData:staff?{userId:me,role:'Finance'}:null,
   data:entry?null:{w:world.rows[0],spaces:world.rows,userId:me},
   setTimeout,clearTimeout,AbortSignal,location:{assign:url=>display.push(['url',url])},
   appVersion:()=> '1.3.41',backendUrl:p=>p,config:{key:'fictional'},
   fetch:async (url,opts)=>{trace.push(['remove',opts.headers.Authorization,JSON.parse(opts.body).p_device]);return {ok:true,json:async()=>({registered:false})};},
   notify:msg=>display.push(['notify',msg]),switchToWorkspaceScreen:async (wid,screen)=>display.push(['view',wid,screen]),
   openWorkspaceNotifications:async wid=>display.push(['notices',wid]),
   androidInbox:{open:({id})=>display.push(['inbox',id]),clear(){}},
   androidUpdates:{check:()=>display.push(['update'])},permittedStaffTabs:()=>['Finance'],staffOpenAlert:target=>display.push(['staff',target]),staffAlertHref:s=>s.kind,staffHref:s=>s,
   q:p=>p,api:async()=>world.rows,
   rpc:async (n,b)=>{
     trace.push([n,b.p_action,b.p_device]);
     switch(n){
     case 'account_context':return world.context;
     case 'app_access':return world.grant;
     case 'member_role':return world.role;
     case 'android_push_device': return b.p_action==='get'?world.registration:{registered:true,prefs};
     default:throw Error('Unexpected call');
     }
   }
 };
 ctx.window=ctx;vm.runInNewContext(js,ctx,{filename:'push.js'});
 return {ctx,phone,active,trace,display,world,p:ctx.androidPush,listeners,store,
  async run(){ctx.androidPush.ready();await settle();}};
}
test('cold restore keeps current binding and verifies a native business notice',async()=>{
 const f=fixture();await f.run();
 assert.deepEqual(f.display,[['view',w,'Overview'],['notices',w]]);
 assert.equal(f.trace.some(t=>t[0]==='disable'),false);assert.ok(f.trace.find(t=>t[1]==='sync'&&t[2]===device));
 f.world.tap=notice;f.listeners.pushTap();await settle();assert.equal(f.display.length,2);
 f.listeners.pushToken();await settle();assert.equal(f.trace.filter(t=>t[1]==='sync').length,2);
});
for(const [reason,mutate] of Object.entries({
 'invalid dispatch':f=>f.world.tap={...notice,id:'bogus'},
 'different device':f=>f.world.tap={...notice,device:other},
 'different account':f=>f.world.context.user_id=other,
 'new staff grant':f=>f.world.grant.staff_role='Finance',
 'new MFA challenge':f=>f.world.grant.staff_mfa_required=true,
 'unknown route':f=>f.world.tap={...notice,route:'../../'},
 'invalid type and route':f=>f.world.tap={...notice,kind:'announcements'},
 'inactive binding':f=>f.world.registration.registered=false,
 'opted out':f=>f.world.registration.prefs.payments=false,
 'no company':f=>f.world.rows=[],
 'household in company account':f=>f.world.rows[0].kind='Family',
 'removed permissions':f=>f.world.role=null,
 'suspended company':f=>f.world.rows[0].suspended=true,
 'employee in 2 companies':f=>{f.world.rows.push({...f.world.rows[0],id:uid(103),owner_id:other})},
 'locked':f=>f.world.locked=true,
 'unlocked then backgrounded':f=>{const rpc=f.ctx.rpc;f.ctx.rpc=async(n,b)=>{if(n==='account_context')f.p.pause();return rpc(n,b)};},
 'changed native id between reads':f=>{const rpc=f.ctx.rpc;f.ctx.rpc=async(n,b)=>{if(n==='member_role')f.active.device=uid(300);return rpc(n,b)};}
})) test('reject '+reason,async()=>{const f=fixture();mutate(f);await f.run();assert.deepEqual(f.display,[]);});
test('employee opens own assigned company only',async()=>{const f=fixture();f.world.rows[0].owner_id=other;f.world.role='Member';await f.run();assert.deepEqual(f.display,[['view',w,'Overview'],['notices',w]]);});
test('employee cannot open owner subscription',async()=>{const f=fixture({tap:{...notice,kind:'subscription',route:'expired'}});f.world.rows[0].owner_id=other;f.world.role='Viewer';await f.run();assert.deepEqual(f.display,[]);});
test('business invitation works before first workspace',async()=>{const f=fixture({entry:true,tap:{...notice,kind:'invitations',route:'invitation',reference:''}});f.world.rows=[];await f.run();assert.deepEqual(f.display,[['url','/app.html?business=join']]);});
test('standalone staff keeps approved routes',async()=>{const f=fixture({staff:true,type:'staff',tap:{...notice,kind:'admin',route:'staff_review'}});await f.run();assert.deepEqual(f.display,[['staff','invoice']]);});
test('legacy Personal and Business login supports company notices',async()=>{const f=fixture({type:'legacy'});f.world.rows.push({...f.world.rows[0],id:uid(9),kind:'Personal'});await f.run();assert.deepEqual(f.display,[['view',w,'Overview'],['notices',w]]);});
test('personal bill opens Payments',async()=>{const f=fixture({type:'personal',tap:{...notice,kind:'bills',route:'bill_due'}});await f.run();assert.deepEqual(f.display,[['view',w,'Payments']]);});
test('subscription changed requires the grants opt-in',async()=>{const f=fixture({tap:{...notice,kind:'subscription',route:'subscription_changed'}});await f.run();assert.deepEqual(f.display,[]);});
test('mismatched native user disabled, never accepts their tap',async()=>{const f=fixture();f.active.enabled=false;f.active.saved=null;await f.run();assert.ok(f.trace.some(t=>t[0]==='disable'));assert.deepEqual(f.display,[]);assert.ok(!f.trace.find(t=>t[0]==='enable'));});
test('unlink always disables before clearing old registration',async()=>{const f=fixture({tap:null});await f.run();assert.equal(await f.p.unlink('old-token'),true);assert.deepEqual(f.trace.slice(-2),[['disable'],['remove','Bearer old-token',device]]);assert.equal(await f.p.settled(),true);});
test('offline local disable reports unconfirmed remote removal',async()=>{const f=fixture({tap:null});await f.run();f.ctx.navigator.onLine=false;assert.equal(await f.p.unlink('old-token'),false);assert.equal(f.active.bound,false);});
test('broken local cleanup fails closed',async()=>{const f=fixture({tap:null});await f.run();f.phone.disable=async()=>{throw Error('Storage unavailable')};await assert.rejects(f.p.unlink('old-token'));});
test('unavailable plugin keeps account switching available',async()=>{const f=fixture({missing:true});assert.equal(f.p,undefined);});
test('late native enable is fenced by unlink and cannot register',async()=>{let resolve;const f=fixture({tap:null});f.phone.enable=()=>new Promise(r=>{resolve=r;});await f.run();const pending=f.p.unlink('old-token');resolve({device,token:'synthetic'});assert.equal(await pending,true);await settle();assert.equal(f.active.bound,false);assert.ok(!f.trace.find(t=>t[1]==='sync'||t[1]==='save'));});
test('stale in-flight notification discarded after sign-out',async()=>{const f=fixture();let complete;const fn=f.ctx.rpc;f.ctx.rpc=async(n,b)=>n==='account_context'?new Promise(r=>{complete=r;}):fn(n,b);await f.run();await f.p.unlink('old-token');complete(f.world.context);await settle();assert.deepEqual(f.display,[]);});
test('late refresh does not rearm the departing account',async()=>{
 const f=fixture({tap:null});await f.run();await f.p.unlink('old-token');
 const mark=f.trace.length;f.p.ready();f.p.resume();f.listeners.pushToken();await settle();
 assert.equal(f.trace.length,mark);
});
test('a tap delayed by a draft cannot follow a rotated device ID',async()=>{
 const f=fixture();f.ctx.unsavedWork={hasPending:()=>true};await f.run();
 assert.deepEqual(f.display,[]);f.active.device=uid(33);f.ctx.unsavedWork.hasPending=()=>false;
 f.p.resume();await settle();assert.deepEqual(f.display,[]);f.p.pause();
});
test('staff customer handoff is bound to the same device and uses workspace entry',async()=>{
 const f=fixture({staff:true,type:'staff'});await f.run();assert.deepEqual(f.display,[['url','/workspace']]);
 assert.deepEqual(JSON.parse(f.store.get('mb.push.open')),{userId:me,...notice,device});
});
test('missing push implementation does not stop logout',async()=>{
 const f=fixture({tap:null});await f.run();
 f.phone.disable=async()=>{throw Object.assign(Error('Unavailable'),{code:'UNIMPLEMENTED'})};
 assert.equal(await f.p.unlink('old-token'),true);
});
test('native consent stays disabled for a new login without saved choices',async()=>{
 const f=fixture({tap:null});Object.assign(f.active,{bound:false,enabled:false,saved:null});await f.run();
 assert.equal(f.trace.some(t=>t[0]==='enable'||t[0]==='remember'||t[0]==='android_push_device'),false);
});
test('saved consent restores for active user after switching back',async()=>{
 const f=fixture({tap:null});Object.assign(f.active,{bound:false,enabled:false});await f.run();
 assert.ok(f.trace.find(t=>t[0]==='enable'&&t[1]===me));assert.ok(f.trace.find(t=>t[0]==='android_push_device'&&t[1]==='save'));
});
