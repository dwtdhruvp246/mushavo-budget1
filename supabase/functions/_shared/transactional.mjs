// Private sender for server-composed, single-recipient authentication notices.
// Never expose provider errors, credentials, submitted content or delivery IDs.
const regions={
  US:['accounts.zoho.com','mail.zoho.com'], EU:['accounts.zoho.eu','mail.zoho.eu'],
  IN:['accounts.zoho.in','mail.zoho.in'], AU:['accounts.zoho.com.au','mail.zoho.com.au'],
  CA:['accounts.zohocloud.ca','mail.zohocloud.ca'], JP:['accounts.zoho.jp','mail.zoho.jp'],
  SA:['accounts.zoho.sa','mail.zoho.sa']
};
export const isMailbox=to=>typeof to==='string' && to.length<=254 &&
  /^[^\s\x00-\x1f\x7f,;<>@"\\:]+@[^\s\x00-\x1f\x7f,;<>@"\\:]+$/.test(to);

export function transactionalSender(env,fetcher=fetch){
  let cached,pending;
  const request=(url,options)=>fetcher(url,{...options,redirect:'error',signal:AbortSignal.timeout(7500)});
  async function authorize(host) {
    const client_id=env('ZOHO_CLIENT_ID'),client_secret=env('ZOHO_CLIENT_SECRET'),refresh_token=env('ZOHO_REFRESH_TOKEN');
    if(!client_id||!client_secret||!refresh_token)throw Error();
    const r=await request('https://'+host+'/oauth/v2/token',{method:'POST',body:new URLSearchParams({
      client_id,client_secret,refresh_token,grant_type:'refresh_token'
    })});
    const {access_token,expires_in}=await r.json();
    if(!r.ok||typeof access_token!=='string'||!access_token)throw Error();
    return cached={host,value:access_token,until:Date.now()+Math.min(1800,Math.max(0,Number(expires_in||0)-60))*1000};
  }
  return async ({to,subject,text,html})=>{
    try{
      const region=env('ZOHO_REGION')||'US', account=env('ZOHO_MAIL_ACCOUNT_ID');
      if(!isMailbox(to)||typeof subject!=='string'||/[\x00-\x1f\x7f]/.test(subject)||
         typeof (html||text)!=='string'||!(html||text)||!Object.hasOwn(regions,region)||!/^\d+$/.test(account||''))throw Error();
      const [auth,mail]=regions[region];
      const token=cached?.host===auth && cached.until>Date.now()?cached:
        await (pending??=authorize(auth).finally(()=>{pending=undefined;}));
      if(token.host!==auth)throw Error();
      const res=await request('https://'+mail+'/api/accounts/'+account+'/messages',{
        method:'POST',headers:{Authorization:'Zoho-oauthtoken '+token.value,'Content-Type':'application/json'},
        body:JSON.stringify({fromAddress:'notifications@mushavobudget.com',toAddress:to,
          subject,content:html||text,mailFormat:html?'html':'plaintext'})
      });
      if(res.status===401 && cached===token)cached=undefined;
      const status=Number((await res.json())?.status?.code);
      if(!res.ok||!(status>=200&&status<300))throw Error();
      return true;
    }catch{throw Error('Message delivery unavailable.');}
  };
}
export const sendTransactional=transactionalSender(name=>Deno.env.get(name));
