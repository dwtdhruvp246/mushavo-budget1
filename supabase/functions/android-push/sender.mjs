// Controls 10–24, 48–49, 78, 81–82, 85–89, 96 and 106–116.
// Only leased records from the private queue can target a phone. Caller input
// can never specify recipients, service accounts, payloads or endpoints.
const oauthURL = 'https://oauth2.googleapis.com/token';
const scope = 'https://www.googleapis.com/auth/firebase.messaging';
const packageName = 'com.mushavobudget.app';
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const kinds = new Set(['bills','payments','subscription','support','invitations','updates','admin','announcements']);
const maxBatch = 20;
const utf8 = new TextEncoder();

function reply(status, result) {
  return Response.json(result, {status, headers:{'cache-control':'no-store'}});
}

async function readJob(request) {
  // No fallback to live operation for malformed or misspelled dry runs.
  if (!request.body || Number(request.headers.get('content-length')) > 256) return null;
  const chunks = [];
  for await (const bytes of request.body) {
    if (chunks.length + bytes.length > 256) return null;
    chunks.push(...bytes);
  }
  const input = JSON.parse(new TextDecoder().decode(new Uint8Array(chunks)));
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const keys = Object.keys(input);
  if (keys.length === 0) return 'send';
  return keys.length === 1 && input.validate_only === true ? 'validate' : null;
}

function database(env, http) {
  const origin = env('SUPABASE_URL');
  const key = JSON.parse(env('SUPABASE_SECRET_KEYS') || '{}')?.default || env('SUPABASE_SERVICE_ROLE_KEY');
  if (!origin || !key) throw Error('config');
  const headers = {apikey:key, 'content-type':'application/json'};
  // Current secret API keys must not be parsed as JWTs by PostgREST.
  if (!key.startsWith('sb_secret_')) headers.authorization = 'Bearer ' + key;
  return async (name, args) => {
    const response = await http(new URL('/rest/v1/rpc/' + name, origin).href, {
      method:'POST', headers, body:JSON.stringify(args), signal:AbortSignal.timeout(8000), redirect:'error'
    });
    if (!response.ok) throw Error('database');
    const content = await response.text();
    return content ? JSON.parse(content) : null;
  };
}

function base64URL(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
}

async function signAssertion(credentials) {
  const {project_id, client_email, private_key, private_key_id} = credentials;
  if (typeof project_id !== 'string' || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project_id) ||
      typeof client_email !== 'string' || !/^[a-z0-9.-]+@[a-z0-9.-]+\.gserviceaccount\.com$/.test(client_email)) {
    throw Error('identity');
  }
  const pem = private_key.trim().match(/^-----BEGIN PRIVATE KEY-----\s+([A-Za-z0-9+/=\s]+)\s+-----END PRIVATE KEY-----$/);
  if (!pem) throw Error('key');
  const der = Uint8Array.from(atob(pem[1].replace(/\s/g,'')), c=>c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8',der,
    {name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['sign']);
  const encode = part => base64URL(utf8.encode(JSON.stringify(part)));
  const iat = Math.floor(Date.now()/1000) - 20;
  const header = {alg:'RS256',typ:'JWT'};
  if (private_key_id) header.kid = private_key_id;
  const data = encode(header) + '.' + encode({iss:client_email,scope,aud:oauthURL,iat,exp:iat+600});
  return data + '.' + base64URL(new Uint8Array(await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',key,utf8.encode(data))));
}

async function authorize(credentials, http) {
  let assertion;
  try { assertion = await signAssertion(credentials); }
  catch { return {stage:'credentials',code:'invalid_service_account'}; }
  try {
    const result = await http(oauthURL, {
      method:'POST', redirect:'error', signal:AbortSignal.timeout(8000),
      body:new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion})
    });
    const payload = await result.json().catch(()=>null);
    if (result.ok && typeof payload?.access_token === 'string' && payload.access_token) {
      return {token:payload.access_token};
    }
    const known = ['invalid_grant','invalid_client','invalid_scope','unauthorized_client','invalid_request'];
    return {stage:'oauth',status:result.status,code:known.includes(payload?.error) ? payload.error : 'token_rejected'};
  } catch { return {stage:'oauth',code:'unreachable'}; }
}

function messageFor(row, validate) {
  if (!uuid.test(row.id) || !uuid.test(row.device) || !kinds.has(row.kind) ||
      typeof row.route !== 'string' || !/^[a-z_]{1,40}$/.test(row.route) ||
      typeof row.reference !== 'string' || row.reference !== '' && !uuid.test(row.reference) ||
      typeof row.title !== 'string' || typeof row.body !== 'string' || !row.title.trim() || !row.body.trim() ||
      row.title.length > 180 || row.body.length > 620 ||
      /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(row.title + row.body) ||
      !validate && (typeof row.token !== 'string' || !/^[!-~]{20,2048}$/.test(row.token))) return null;
  const data = {device:row.device,id:row.id,kind:row.kind,route:row.route,
    reference:row.reference || '',title:row.title,body:row.body};
  // Android must check the local device binding before displaying the text.
  // Never use an FCM notification object, which Android could show on its own.
  const ttl = Number.isSafeInteger(row.ttl) ? Math.max(0,Math.min(row.ttl,3600)) : 3600;
  const android = {priority:'HIGH',restricted_package_name:packageName,ttl:ttl+'s'};
  const target = validate ? {topic:'mushavo-validation-only'} : {token:row.token};
  return {...target,android,data};
}

function retryDelay(header) {
  const seconds = header && /^\d+$/.test(header) ? Number(header) : Math.ceil((Date.parse(header)-Date.now())/1000);
  return Math.min(86400,Math.max(60,seconds || 0));
}

// Emit only fixed diagnostics. Google error text can include tokens or payloads.
function classify(response, payload, validate) {
  const status = response.status;
  if (response.ok) {
    if (payload && typeof payload === 'object' && !Array.isArray(payload) && !payload.error &&
        (validate || typeof payload.name === 'string' && payload.name)) return {result:'accepted'};
    return {result:'retry',delay:60,code:'missing_message_id',status};
  }
  const details = Array.isArray(payload?.error?.details) ? payload.error.details : [];
  const code = details.find(d=>d?.['@type']==='type.googleapis.com/google.firebase.fcm.v1.FcmError')?.errorCode;
  const reason = details.find(d=>d?.['@type']==='type.googleapis.com/google.rpc.ErrorInfo')?.reason;
  const known = ['UNREGISTERED','INVALID_ARGUMENT','UNAVAILABLE','INTERNAL','SENDER_ID_MISMATCH',
    'QUOTA_EXCEEDED','THIRD_PARTY_AUTH_ERROR','SERVICE_DISABLED','IAM_PERMISSION_DENIED',
    'PERMISSION_DENIED','UNAUTHENTICATED','NOT_FOUND','RESOURCE_EXHAUSTED'];
  const diagnostic = [code,reason,payload?.error?.status].find(x=>known.includes(x)) || 'rejected';
  // Only a definitive UNREGISTERED response can retire a device. A malformed
  // request, bad project or missing permission must not delete a valid token.
  if (status===404 && code==='UNREGISTERED') return {result:'invalid',code:diagnostic,status};
  if (status===408 || status===429 || status>=500 || status===401 || status===403 && code!=='SENDER_ID_MISMATCH') {
    return {result:'retry',delay:retryDelay(response.headers.get('retry-after')),code:diagnostic,status};
  }
  return {result:'failed',code:diagnostic,status};
}

async function send(row, project, token, http, validate=false) {
  const message = messageFor(row,validate);
  if (!message) return {result:'failed',code:'invalid_payload'};
  try {
    const response = await http('https://fcm.googleapis.com/v1/projects/'+project+'/messages:send',{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},
      body:JSON.stringify({validate_only:validate,message})
    });
    return classify(response,await response.json().catch(()=>null),validate);
  } catch { return {result:'retry',delay:60,code:'unreachable'}; }
}

async function deliver(rows, rpc, http, credentials, auth) {
  const counts = {accepted:0,retry:0,failed:0,invalid:0,unconfirmed:0};
  // Bound outbound requests per isolate. The same queue id survives retries
  // so the phone can deduplicate if an acknowledgement was lost.
  for (let start=0;start<rows.length;start+=5) {
    await Promise.all(rows.slice(start,start+5).map(async row=>{
      const outcome = auth.token ? await send(row,credentials.project_id,auth.token,http)
        : {result:'retry',delay:60};
      try {
        const ack = await rpc('finish_android_push',{p_id:row.id,p_lease:row.lease,
          p_result:outcome.result,p_retry_after:outcome.delay || 0});
        if (ack!==true) throw Error('stale');
        counts[outcome.result]++;
      } catch {
        // Never submit a second send in this invocation if the receipt failed.
        // Only the server may re-lease the original record.
        counts.unconfirmed++;
      }
    }));
  }
  return counts;
}

export async function runAndroidPush(request, env, http) {
  if (request.method!=='POST') return reply(405,{code:'post_required'});
  const bearer = request.headers.get('authorization')?.match(/^Bearer ([a-zA-Z0-9_=-]{32,128})$/)?.[1];
  if (!bearer) return reply(401,{code:'unauthorized'});
  const action = await readJob(request).catch(()=>null);
  if (!action) return reply(400,{code:'invalid_job'});
  let rpc, credentials;
  try {
    rpc = database(env,http);
    credentials = await rpc('android_push_credentials',{p_bearer:bearer});
  } catch { return reply(503,{stage:'authorization',code:'unavailable'}); }
  if (!credentials) return reply(401,{code:'unauthorized'});
  if (!credentials.private_key) return reply(503,{stage:'credentials',code:'missing_service_account'});
  if (action==='validate') {
    // No queue claim, no device identifier or actual recipient on this path.
    const auth = await authorize(credentials,http);
    if (!auth.token) return reply(502,auth);
    const outcome = await send({device:crypto.randomUUID(),id:crypto.randomUUID(),kind:'updates',
      route:'update',reference:'',title:'Mushavo Budget',body:'Delivery validation'},
      credentials.project_id,auth.token,http,true);
    return outcome.result==='accepted' ? reply(200,{validated:true})
      : reply(502,{stage:'fcm',code:outcome.code,status:outcome.status});
  }
  let rows;
  try {
    rows = await rpc('claim_android_push',{p_limit:maxBatch});
    if (!Array.isArray(rows) || rows.length>maxBatch ||
        rows.some(row=>!uuid.test(row?.id) || !uuid.test(row?.lease))) throw Error('lease');
  } catch { return reply(503,{stage:'claim',code:'unavailable'}); }
  if (!rows.length) return reply(200,{claimed:0});
  const auth = await authorize(credentials,http);
  const counts = await deliver(rows,rpc,http,credentials,auth);
  if (!auth.token) return reply(502,{...auth,...counts});
  return reply(counts.unconfirmed ? 503 : 200,{claimed:rows.length,...counts});
}
