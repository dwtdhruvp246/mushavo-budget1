export async function unsubscribe(request, config, fetcher=fetch) {
  const key=new URL(request.url).searchParams.get('key');
  const headers={'Cache-Control':'no-store','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; form-action 'self'; frame-ancestors 'none'"};
  if(!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(key||''))return new Response('Invalid reminder link.',{status:400,headers});
  if(request.method==='GET'){
    return new Response('<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mushavo bill reminders</title><main><h1>Turn off bill reminders?</h1><p>This applies to reminder emails for this workspace.</p><form method="post"><button>Turn off reminders</button></form></main></html>',
      {headers:{...headers,'Content-Type':'text/html; charset=utf-8'}});
  }
  if(request.method!=='POST')return new Response(null,{status:405,headers:{...headers,Allow:'GET, POST'}});
  const res=await fetcher(config.url+'/rest/v1/rpc/unsubscribe_reminder',{method:'POST',redirect:'error',headers:{apikey:config.key,'Content-Type':'application/json'},
    body:JSON.stringify({p_key:key})});
  return new Response(res.ok?'Bill reminders have been turned off.':'Please try again.',{status:res.ok?200:503,headers});
}
