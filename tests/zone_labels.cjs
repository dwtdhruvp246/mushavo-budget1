'use strict';
// Every supported city, plus saved aliases and a server-only zone, on the
// website or on the extracted Android package. All requests are fictional.
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),vm=require('node:vm');
const dir=process.argv[2]||path.resolve(__dirname,'../dist');
const source=fs.readFileSync(path.join(dir,'budget-planner.js'),'utf8');
const cities=[...new Set([...Intl.supportedValuesOf('timeZone'),'Africa/Johannesburg','Africa/Harare',
  'Asia/Kathmandu','America/St_Johns','America/Argentina/Buenos_Aires','Pacific/Chatham','America/New_York'])];
const list=['UTC',...cities,'US/Eastern','posix/Africa/Johannesburg','Europe/London'];
function reference(zone,instant) {
  const format=new Intl.DateTimeFormat('en-GB',{timeZone:zone,timeZoneName:'longOffset'});
  const value=format.formatToParts(instant).find(p=>p.type==='timeZoneName').value;
  return value==='GMT'?'GMT+00:00':value;
}
async function verify() {
  let instant,rows,html,saved='Africa/Johannesburg',legacy=false,reads=0,fallbacks=0;
  const ctx=vm.createContext({
    Date:class extends Date {static now(){return instant;}},
    session:{user:{id:'fixture'}},data:{w:{id:'home',kind:'Personal'}},workspaceVisit:1,
    document:{addEventListener(){}},dlg:{open:false,close(){this.open=false;},querySelector(){return null;}},
    crypto:global.crypto,pageForms:new Map(),hidden:()=>'',safe:String,
    form:(name,body)=>body,modal:(title,body)=>{ctx.dlg.open=true;html=body;},
    rpc:async(name,args)=>{
      if(name==='reminder_status')return {active:true,status:'disabled',timezone:saved};
      if(name==='reminder_sender_available')return true;
      if(name==='reminder_zone_offsets'){
        reads++;
        assert.deepEqual(Object.keys(args),[],'Use the database clock for the city list');
        if(legacy)throw Error('Missing endpoint');
        return rows;
      }
      if(name==='reminder_time_zones'){fallbacks++;return list;}
      throw Error('Unexpected '+name);
    }
  });
  vm.runInContext(source+';globalThis.open=()=>budgetPlanner.open("reminders");',ctx);
  for(const date of ['2026-01-15','2026-07-15']){
    instant=Date.parse(date+'T12:00:00Z');
    const expected=new Map(list.map(zone=>[zone,reference(zone.replace(/^posix\//,''),instant)]));
    rows=[...expected].map(([zone,offset])=>({zone,minutes:(offset[3]==='-'?-1:1)*
      (Number(offset.slice(4,6))*60+Number(offset.slice(7)))}));
    rows.push({zone:'Antarctica/Fixture_Station',minutes:525});
    for(legacy of [false,true]){
      const prior=reads;
      await ctx.open();
      assert.equal(reads,prior+1,'Check offsets again on every opening');
      const options=[...html.matchAll(/<option value="([^"]+)"( selected)?>([^<]+)<\/option>/g)];
      const labels=new Map(options.map(m=>[m[1],m[3]]));
      assert.equal(labels.size,options.length,'Duplicate zone identifier');
      assert.deepEqual(options.filter(m=>m[2]).map(m=>m[1]),[saved]);
      assert.equal(labels.get('UTC'),'UTC (GMT+00:00)');
      assert.equal(labels.get('Africa/Johannesburg'),'Johannesburg (GMT+02:00)');
      assert.equal(labels.get('Asia/Kathmandu'),'Kathmandu (GMT+05:45)');
      assert.equal(labels.get('America/Argentina/Buenos_Aires'),'Buenos Aires (Argentina) (GMT-03:00)');
      assert.equal(labels.get('America/St_Johns'),date==='2026-01-15'?'St Johns (GMT-03:30)':'St Johns (GMT-02:30)');
      assert.equal(labels.get('Pacific/Chatham'),date==='2026-01-15'?'Chatham (GMT+13:45)':'Chatham (GMT+12:45)');
      for(const zone of cities)assert.ok(labels.get(zone)?.endsWith('('+expected.get(zone)+')'),zone+' at '+date);
      assert.equal(labels.has('US/Eastern'),false);
      assert.equal(labels.has('posix/Africa/Johannesburg'),false);
      assert.equal(labels.get('Antarctica/Fixture_Station'),legacy?undefined:'Fixture Station (GMT+08:45)');
    }
  }
  saved='US/Eastern';legacy=false;
  await ctx.open();
  assert.match(html,/value="US\/Eastern" selected>US\/Eastern \(GMT-04:00\)/);
  assert.equal(fallbacks,2);
  console.log('Checked '+cities.length+' city IDs in January and July, including fractional offsets, server-only zones, saved aliases and older servers.');
}
verify().catch(error=>{console.error(error);process.exitCode=1;});
