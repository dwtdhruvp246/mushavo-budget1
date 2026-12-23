const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),read=file=>fs.readFileSync(__dirname+'/../dist/'+file+'.js','utf8');
const owner='owner',billing={id:'co',kind:'Business',plan:'Business',currency:'USD',owner_id:owner,paid_through:'2028-12-31',business_setup_complete:true},home={id:'p',kind:'Personal',owner_id:owner},spaces=[home,billing];
const ctx=vm.createContext({URLSearchParams,session:{user:{id:owner},appAccess:{customer:true}},document:{getElementById:()=>null,querySelector:()=>null},writeWorkspaceScreen:()=>{},workspaceHeader:()=>'',root:{},workspaceFeature:()=>null,workspaceLoading:()=>'',setWorkspaceDrawer:()=>{},location:{search:''},recordWorkspaceVisit:()=>{},drawWorkspace:()=>{},checkPageInvitations:()=>{},history:{replaceState:(a,b,c)=>{ctx.location.search=c.split('?')[1]}},localStorage:{getItem:k=>k==='mb.workspace.owner'?ctx.last:null,setItem:()=>{}},checkAccess:async()=>({customer:true}),api:async()=>spaces,q:String,currencies:new Set(['USD']),loadWorkspaceResource:async(name,scope)=>{scope[name]={}},ensureWorkspaceFeature:async()=>{},redirectSessionError:e=>{throw e},safe:String,sections:['Dashboard','Support','Subscription']});
const run=s=>vm.runInContext(s,ctx), part=(file,start,end)=>{const s=read(file),a=s.indexOf(start),b=s.indexOf(end,a);assert(a>=0&&b>a);return run(s.slice(a,b))};
run("let data, loadGeneration=0, workspaceVisit=0,currency,openingWorkspace; const workspaceFreshMs=30000;");
part('app','const tab=', 'let workspaceDay=');
part('workspace-frame','const companyTabs','const workspaceIcons');
part('workspace-frame','const workspaceHome','const workspaceLogo');
part('shared','function workspaceSections','function readWorkspaceResource');
part('app','function wantedWorkspaceId','function workspaceLoading');
part('app','function beginWorkspaceRead','function workspaceCanRecord');
part('app','async function showWorkspaceSection','// Called on first entry');
(async()=>{
 for(const link of ['?tab=Subscription&price=fictional','?tab=Support','?invitations=1']) {
  if(link.includes('invitations'))continue;
  for(const last of ['p','co']) {
   ctx.last=last;ctx.location.search=link;run("data=null");
   await run("showWorkspaceSection()");
   const actual=run('tab()');console.log('Last workspace '+last+' / '+link+' → '+actual+' ('+ctx.location.search+')');
   assert.equal(actual,new URLSearchParams(link).get('tab'));assert.equal(run('data.w.id'),'p');if(link.includes('price='))assert.equal(new URLSearchParams(ctx.location.search).get('price'),'fictional');
  }
 }
})().catch(e=>{console.error(e.stack);process.exitCode=1})
