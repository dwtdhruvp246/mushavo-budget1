import production from '../../config/production.json' with { type: 'json' };

const json = (data, status = 200) => Response.json(data, {status,headers:{'Cache-Control':'private, no-store'}});

export async function onRequestGet({request,env}) {
  const authorization = request.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) return json({error:'Sign in to see exchange rates.'},401);
  // Only production has this binding. Preview deployments must never use the production Auth project.
  if (!env.FX_RATES) return json({error:'Exchange rates are unavailable.'},503);
  const requested = new URL(request.url).searchParams.get('currencies')?.split(',') || [];
  if (!requested.length || requested.length > 153 || !requested.every(code=>/^[A-Z]{3}$/.test(code))) {
    return json({error:'Choose valid budgeting currencies.'},400);
  }
  let access;
  try {
    const auth = await fetch(production.url+'/rest/v1/rpc/app_access',{
      method:'POST',headers:{apikey:production.key,Authorization:authorization,'Content-Type':'application/json'},
      body:'{}',redirect:'error',signal:AbortSignal.timeout(5000)
    });
    if (!auth.ok) return json({error:'Exchange rates are unavailable for this account.'},
      [401,403].includes(auth.status) ? auth.status : 503);
    access = await auth.json();
  } catch { return json({error:'Could not check account access.'},503); }
  if (access?.customer !== true) return json({error:'Customer access is required.'},403);
  const row = await env.FX_RATES.prepare('SELECT snapshot FROM exchange_cache WHERE id=1').first();
  if (!row?.snapshot) return json({error:'The first exchange rates are pending.'},503);
  const snapshot = JSON.parse(row.snapshot);
  const rates = Object.fromEntries([...new Set(requested)].filter(code=>Object.hasOwn(snapshot.rates,code))
    .map(code=>[code,snapshot.rates[code]]));
  return json({base:snapshot.base,as_of:snapshot.as_of,rates});
}
