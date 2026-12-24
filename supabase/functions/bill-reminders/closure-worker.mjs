// Run only behind the verified scheduler. The service decides which request is
// due. No request body, customer token or browser can select a deletion target.
export async function processClosures(db,service,fetcher=fetch) {
  const headers={apikey:service,Authorization:'Bearer '+service,'Content-Type':'application/json'};
  const send=async(path,body,method='POST')=>{
    const res=await fetcher(db+path,{method,headers,redirect:'error',body:JSON.stringify(body),signal:AbortSignal.timeout(9000)});
    if(!res.ok)throw Error('Closure task temporarily unavailable');
    if(method==='DELETE')return;
    const raw=await res.text();
    return raw?JSON.parse(raw):null;
  };
  const row=await send('/rest/v1/rpc/closure_work',{});
  if(row?.status==='Retry')throw Error('Closure retry pending');
  if(row?.status!=='Processing')return row?.status||'Idle';
  const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(v);
  if(![row.id,row.subject,row.lease].every(uuid)||!Array.isArray(row.files)||typeof row.removed!=='boolean')
    throw Error('Invalid closure lease');
  for(const bucket of ['payment-proofs','billing-proofs']) {
    const prefixes=row.files.filter(f=>f.bucket===bucket).map(f=>f.path);
    if(prefixes.length)await send('/storage/v1/object/'+bucket,{prefixes},'DELETE');
  }
  // GoTrue irreversible soft deletion strips login details but leaves the
  // referenced UUID intact for authorised payment and audit history.
  if(!row.removed)await send('/auth/v1/admin/users/'+row.subject,{should_soft_delete:true},'DELETE');
  const ok=await send('/rest/v1/rpc/closure_finish',{p_id:row.id,p_lease:row.lease});
  if(!ok)throw Error('Closure verification pending');
  return 'Completed';
}
