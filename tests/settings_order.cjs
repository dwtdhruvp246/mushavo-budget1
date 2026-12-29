'use strict';
// Settings layout, permission boundaries and client parity. Controls 10–24, 58–59, 72–76, 79–80, 119.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const dist=process.argv[2] || path.join(__dirname,'../dist');
const read=name=>fs.readFileSync(path.join(dist,name+'.js'),'utf8');
const app=read('app'),shared=read('shared'),frame=read('workspace-frame');
// The last signed phone build before the menu change still has the shortcut.
const priorPhone=fs.existsSync(path.join(dist,'mobile.js')) &&
  fs.readFileSync(path.join(dist,'app.html'),'utf8').includes('name="application-version" content="1.3.38"');
function between(code,a,b) {
  const start=code.indexOf(a),end=code.indexOf(b,start+1);
  assert.ok(start>=0&&end>start,a);
  return code.slice(start,end);
}
const controller=new vm.Script(between(app,'const sections=','const tab=')+
  between(frame,'const companyTabs','const workspaceIcons')+
  between(frame,'function workspaceFeature(','const workspaceLogo')+
  between(frame,'function companyMark(','function workspaceBottomBar(')+
  between(shared,'function workspaceSections(','function readWorkspaceResource(')+
  between(app,'function personalCurrencyWorkspace(','function billCurrencyPicker(')+
  between(app,'function settingsCard(','function exchangeContents(')+between(app,'function drawWorkspace(','function paymentList(')+
  '({html:drawWorkspace(),menu:workspaceSidebar(data.w,"Settings"),resources:workspaceResources("Settings",data.w.kind),tabs:workspaceSections(),feature:workspaceFeature("Settings",data.w.kind)})');
const home={id:'self',kind:'Personal',currency:'USD',owner_id:'customer'};
const family={id:'family',kind:'Family',currency:'ZAR',paid_through:'2099-01-01'};
const business={id:'biz',kind:'Business',currency:'ZAR',paid_through:'2099-01-01',business_setup_complete:true};
function page(w,role,withHome=true,mobile=false,company=false,owner=role==='Owner') {
  const space={owner_id:owner?'customer':'other',...w};
  return controller.runInNewContext({
    data:{w:space,userId:'customer',role,spaces:withHome?[home,space]:w===home?[]:[space]},
    session:{user:{id:'customer',email:'customer@example.invalid'}},
    accountDisplayName:()=>'Customer',accountInitials:()=>'C',workspaceIcons:{},workspaceIcon:()=>'',
    workspaceWordmark:()=>'',workspaceBell:()=>'',appVersionLabel:()=>'',
    URLSearchParams,location:{search:'?workspace='+w.id+'&tab=Settings'+(company?'&company=details':'')},
    tab:()=>'Settings',today:()=>'2026-01-01',workspaceDay:'2026-01-01',
    writeWorkspaceScreen:(_,body)=>body,businessLedger:{render:()=>'<section>Company editor</section>'},
    window:mobile?{androidPush:{link:()=>'<section>Phone alerts</section>'},phoneLock:{link:()=>'<section>App lock</section>'}}:{},
    mushavoTheme:{control:()=>'<select data-theme-picker></select>'},
    safe:String,displayText:String,staffIcon:()=>'',btn:label=>label,installmentButton:label=>label,
    form:(key,fields)=>'<form data-form="'+key+'">'+fields+'</form>',
    currencyPreferencesFields:String,currencyPicker:()=>'',budgetingCurrencyCodes:code=>[code]
  });
}
function check(result,mobile,homePresent,columns=2) {
  const {html,tabs,menu}=result;
  assert.ok(tabs.includes('Settings'));
  assert.equal(menu.split('data-section="Settings"').length-1,1);
  assert.match(menu,/data-signout/);
  if(priorPhone)assert.match(menu,/data-closure="open"/);
  else assert.doesNotMatch(menu,/data-closure|Account (?:&(?:amp;)?|and) data/i);
  assert.match(html,/<h2>My account<\/h2>/);
  for(const label of ['data-signout','Request password reset','data-theme-picker','data-closure="data"','data-closure="open"','Danger zone'])
    assert.equal(html.split(label).length-1,1,label);
  for(const label of ['Phone alerts','App lock'])assert.equal(html.split(label).length-1,+mobile);
  assert.equal(html.includes('data-form="account-currencies"'),homePresent);
  assert.equal(html.split('class="settings-column"').length-1,columns);
  const danger=html.indexOf('<section class="closure-entry">');
  assert.ok(danger>html.lastIndexOf('</form>')&&danger===html.lastIndexOf('<section'));
  assert.ok(html.slice(html.lastIndexOf('class="settings-column"')).includes('</section><section class="closure-entry">'));
  assert.match(html,/<button type="button" data-closure="open">/);
  assert.doesNotMatch(html,/data-closure="(?:account|leave|transfer|workspace)"|Company editor/);
}
for(const mobile of [false,true]) {
  for(const hasHome of [true,false]) {
    const personal=page(home,'Owner',hasHome,mobile);
    check(personal,mobile,hasHome,hasHome?2:1);
    assert.match(personal.html,/<h2>My notifications<\/h2>.*Email reminder settings.*<button type="button" data-invitation-settings>Invitations<\/button>/);
    assert.equal(personal.html.split('data-invitation-settings').length,2);
    assert.equal(personal.html.includes('data-workspace-bell'),!mobile);
    assert.doesNotMatch(personal.html,/data-closure="membership"|workspace-currency|Company routing/);
    for(const role of ['Owner','Reviewer','Member','Viewer']) {
      const owner=role==='Owner',f=page(family,role,hasHome,mobile);
      check(f,mobile,hasHome);
      assert.doesNotMatch(f.html,/data-invitation-settings/);
      assert.match(f.html,/Family &amp; Members/);
      assert.match(f.html,/data-closure="membership" data-key="family"/);
      assert.equal(f.html.includes('data-form="workspace-currency"'),owner);
      if(!owner)assert.match(f.html,/Workspace default · ZAR/);
      assert.match(f.html,/assigned to you/);
      const co=page(business,role,hasHome,mobile);
      check(co,mobile,hasHome);
      assert.match(co.html,/data-alert-settings="personal"/);
      assert.match(co.html,/data-closure="membership" data-key="biz"/);
      assert.doesNotMatch(co.html,/workspace-currency|Email reminder settings|data-invitation-settings/);
      assert.equal(co.html.includes('company=details'),owner);
      assert.equal(co.html.includes('data-alert-settings="routing"'),owner);
      assert.equal(co.tabs.includes('Team'),owner);
      assert.equal(co.feature,null);
      assert.deepEqual([...co.resources],['role']);
      const editor=page(business,role,hasHome,mobile,true);
      assert.equal(editor.html.includes('Company editor'),owner);
      assert.equal(editor.resources.includes('businessBook'),owner);
      assert.equal(editor.feature==='business-ledger',owner);
      const expired=page({...business,paid_through:'2001-01-01'},role,hasHome,mobile,true);
      check(expired,mobile,hasHome);
      assert.match(expired.html,/data-alert-settings="personal"/);
      assert.doesNotMatch(expired.html,/company=details|data-alert-settings="routing"/);
      assert.ok(!expired.tabs.includes('Team'));
    }
  }
}
for(const w of [{...business,suspended:true},{...business,paid_through:null}]){
  const limited=page(w,'Owner',true,false,true);
  check(limited,false,true);
  assert.doesNotMatch(limited.html,/company=details|data-alert-settings/);
}
assert.doesNotMatch(page({...family,paid_through:'2001-01-01'},'Owner').html,/data-form="workspace-currency"/);
assert.doesNotMatch(page(business,'Owner',true,false,true,false).html,/data-alert-settings="routing"|Company editor/);
console.log('Settings Phase 2 passed for Personal, Family and Business, all roles, account separation, expiry, device controls and owner-only links.');
if(!priorPhone)console.log('Every workspace menu retains Settings and sign out. Account and data actions remain in Settings without a duplicate menu item.');

// Drive the same Settings button handler used by the browser and Android.
async function invitationShortcut(){
  let click,policy=false,section='Settings',loads=0,opens=0,onLoad=()=>{};
  const scope={w:home,userId:'customer'};
  const context={
    data:scope,session:{user:{id:'customer'}},dlg:{open:false},tab:()=>section,
    document:{querySelector:()=>policy,addEventListener:(event,fn)=>{if(event==='click')click=fn;}},
    ensureWorkspaceFeature:async name=>{assert.equal(name,'business-notices');loads++;onLoad();},
    businessNotices:{invitationSettings:async target=>{assert.equal(target,scope);opens++;}},
    setWorkspaceDrawer:()=>{},redirectSessionError:()=>false,notify:message=>assert.fail(message)
  };
  vm.runInNewContext(between(frame,'async function openWorkspaceNotifications(','function workspaceHeader(')+
    frame.slice(frame.indexOf("document.addEventListener('click',async event=>")),context);
  const press=()=>click({target:{closest:()=>({hasAttribute:name=>name==='data-invitation-settings'})}});
  await press();
  assert.equal(opens,1);
  for(const w of [family,business,{...home,owner_id:'other'}]){
    context.data={...scope,w};
    await press();
  }
  context.data=scope;
  section='Dashboard';await press();section='Settings';
  policy=true;await press();policy=false;
  context.dlg.open=true;await press();context.dlg.open=false;
  assert.equal(loads,1,'An unrelated workspace, tab or dialog loaded invitation settings');
  onLoad=()=>{context.session.user.id='other';};
  await press();
  assert.equal(loads,2);
  assert.equal(opens,1,'Invitation settings opened after the signed-in customer changed');
  console.log('Personal invitation settings opened only for the current customer on Settings.');
}
invitationShortcut().catch(error=>{console.error(error);process.exitCode=1;});
