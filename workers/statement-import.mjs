const uuid=/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const maxBytes=2*1024*1024;
export function csvRows(csv,separator=',') {
  if(![',',';','\t'].includes(separator))throw Error('Choose comma, semicolon or tab.');
  const text=csv.replace(/^\uFEFF/,'');
  if(text.includes('\0'))throw Error('Choose a UTF-8 CSV file.');
  const rows=[];let row=[],cell='',quoted=false,closed=false;
  const finish=()=>{row.push(cell);if(row.some(v=>v.trim()))rows.push(row);row=[];cell='';closed=false;};
  for(let n=0;n<text.length;n++){
    const c=text[n];
    if(quoted){
      if(c==='"' && text[n+1]==='"'){cell+='"';n++;}
      else if(c==='"'){quoted=false;closed=true;}
      else cell+=c;
    }else if(c===separator){row.push(cell);cell='';closed=false;}
    else if(c==='\r'||c==='\n'){if(c==='\r'&&text[n+1]==='\n')n++;finish();}
    else if(c==='"' && !cell && !closed)quoted=true;
    else if(c==='"'||closed)throw Error('Check quoting near CSV row '+(rows.length+1)+'.');
    else cell+=c;
    if(rows.length>1001||row.length>128||cell.length>16384)throw Error('The statement exceeds the import limits.');
  }
  if(quoted)throw Error('The file ends inside a quoted cell.');
  finish();
  if(rows.length<2||rows.length>1001)throw Error('Include a header and 1–1,000 transactions.');
  if(rows.slice(1).some(r=>r.length!==rows[0].length))throw Error('Every row must have the same number of columns.');
  return rows;
}
function civil(value,format) {
  const parts=value.trim().split(/[-/.]/);
  if(!['YMD','DMY','MDY'].includes(format)||parts.length!==3)throw Error('Choose the date format used by this file.');
  const d=Object.fromEntries([...format].map((k,i)=>[k,parts[i]]));
  if(!/^\d{4}$/.test(d.Y)||!/^\d{1,2}$/.test(d.M)||!/^\d{1,2}$/.test(d.D))throw Error('Invalid calendar date.');
  const iso=d.Y+'-'+d.M.padStart(2,'0')+'-'+d.D.padStart(2,'0');
  const date=new Date(iso+'T00:00:00Z');
  if(!Number.isFinite(+date)||date.toISOString().slice(0,10)!==iso)throw Error('Invalid calendar date.');
  return iso;
}
function units(value,scale,decimal) {
  let s=value.trim();if(!s)return 0n;
  const sep=decimal===','?',':'.', group=sep==='.'?',':'.';
  const negative=s[0]==='-' || (s[0]==='(' && s.at(-1)===')');
  if(s[0]==='(' && s.at(-1)===')')s=s.slice(1,-1);
  else if(/^[+-]/.test(s))s=s.slice(1);
  const parts=s.split(sep),whole=parts[0],pieces=whole.split(group);
  if(parts.length>2||!pieces.every(x=>/^\d+$/.test(x))||(pieces.length>1 && (pieces[0].length>3||pieces.slice(1).some(x=>x.length!==3)))||
     (parts.length===2 && !/^\d+$/.test(parts[1]))||(parts[1]||'').length>scale)throw Error('Invalid amount or currency precision.');
  return BigInt(pieces.join('')+(parts[1]||'').padEnd(scale,'0'))*(negative?-1n:1n);
}
function decimal(n,scale){const digits=(n<0n?-n:n).toString().padStart(scale+1,'0');return(n<0n?'-':'')+(scale?digits.slice(0,-scale)+'.'+digits.slice(-scale):digits);}
export function mappedStatement(rows,map,settings,currency,scale){
  const get=(row,key)=>map[key]==null||map[key]===''?'':String(row[Number(map[key])]??'').trim();
  for(const key of ['date','description'])if(map[key]==null||map[key]==='')throw Error('Map the transaction date and description.');
  if((map.net==null||map.net==='')&&(map.debit==null||map.debit==='')&&(map.credit==null||map.credit===''))throw Error('Map a signed amount or debit/credit columns.');
  if(map.net!==''&&map.net!=null&&[map.credit,map.debit].some(x=>x!=null&&x!==''))throw Error('Choose one amount format.');
  const used=Object.values(map).filter(x=>x!==''&&x!=null).map(Number);
  if(new Set(used).size!==used.length||used.some(x=>!Number.isInteger(x)||x<0||x>=rows[0].length))throw Error('Check the column selections.');
  return rows.slice(1).map((row,i)=>{
    try{
      const number=k=>units(get(row,k),scale,settings.decimal);
      const debit=number('debit'),credit=number('credit'),fee=number('fee');
      if(debit<0n||credit<0n||fee<0n||(debit&&credit))throw Error('Separate debit, credit and fee values must be positive.');
      let net=map.net!=null&&map.net!==''?number('net'):credit-debit;
      if(fee>0n){if(settings.fees==='separate')net-=fee;else if(settings.fees!=='included')throw Error('Choose how fees affect the signed amount.');}
      const code=get(row,'currency')||currency;
      if(code!==currency || !get(row,'description') || !net)throw Error('Check currency, description and nonzero account impact.');
      return {date:civil(get(row,'date'),settings.date),net:decimal(net,scale),fee:decimal(fee,scale),currency,description:get(row,'description'),
        reference:get(row,'reference'),provider_id:settings.stableIds?get(row,'provider'):null};
    }catch(error){throw Error('Row '+(i+2)+': '+error.message);}
  });
}
export async function statementRequest(request,config,fetcher=fetch){
  const json=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
  if(request.method!=='POST')return json({error:'POST required'},405);
  const bearer=request.headers.get('Authorization');
  if(!/^Bearer [^\s]+$/.test(bearer||''))return json({error:'Sign in to Cashbook.'},401);
  try{
    const reader=request.body?.getReader();
    if(!reader)throw Error('Select a file.');
    const chunks=[];let bytes=0;
    while(true){const {value,done}=await reader.read();if(done)break;bytes+=value.length;if(bytes>maxBytes*2+32768){await reader.cancel();throw Error('Choose a CSV up to 2 MiB.');}chunks.push(value);}
    const raw=await new Blob(chunks).text(),body=JSON.parse(raw);
    if(typeof body.csv!=='string'||new TextEncoder().encode(body.csv).length>maxBytes)throw Error('Choose a CSV up to 2 MiB.');
    if(!uuid.test(body.account)||!uuid.test(body.id))throw Error('Choose an account.');
    const headers={apikey:config.key,Authorization:bearer,'Content-Type':'application/json'};
    const base=config.url+'/rest/v1/';
    const accountRes=await fetcher(base+'accounts?select=id,currency,archived&id=eq.'+body.account,{headers,redirect:'error'});
    if(!accountRes.ok)return json({error:'Cashbook access required.'},403);
    const [account]=await accountRes.json();if(!account||account.archived)return json({error:'Choose an active Personal account.'},403);
    const grid=csvRows(body.csv,body.settings?.separator);
    if(body.headersOnly)return json({headers:grid[0],sample:grid[1]});
    const prec=await fetcher(base+'rpc/currency_scale',{method:'POST',headers,body:JSON.stringify({code:account.currency}),redirect:'error'});
    const scale=await prec.json();if(!prec.ok||!Number.isInteger(scale))throw Error('Currency could not be checked.');
    const rows=mappedStatement(grid,body.map,body.settings,account.currency,scale);
    const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(body.csv))),b=>b.toString(16).padStart(2,'0')).join('');
    const res=await fetcher(base+'rpc/stage_statement',{method:'POST',headers,redirect:'error',body:JSON.stringify({p_id:body.id,p_account:account.id,p_digest:digest,p_source:body.source,p_rows:rows,p_period:body.period||{}})});
    const result=await res.json();if(!res.ok)return json({error:result.message||'The statement could not be staged.'},400);
    return json({batch:result});
  }catch(error){return json({error:error.message||'Check the CSV file.'},400);}
}
