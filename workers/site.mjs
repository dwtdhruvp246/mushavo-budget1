import production from '../config/production.json' with {type:'json'};
import {unsubscribe} from './reminder-unsubscribe.mjs';
import {statementRequest} from './statement-import.mjs';
import {readRates} from './exchange-rates/read.mjs';

const deployedHosts = new Set(['mushavobudget.com', 'mushavobudget.dhruvp246.workers.dev']);

export default {
  async fetch(request, env) {
    const {hostname, pathname} = new URL(request.url);
    const deployed = deployedHosts.has(hostname);
    if (pathname === '/config.js' && !deployed) {
      return new Response('window.MUSHAVO_CONFIG={"url":"","key":""};\n', {
        headers: {'Content-Type':'application/javascript', 'Cache-Control':'no-store'}
      });
    }
    if(pathname==='/api/reminders/unsubscribe')return deployed?unsubscribe(request,production):new Response(null,{status:404});
    if(pathname==='/api/statement-import'){
      if(!deployed)return Response.json({error:'Import is unavailable on this preview.'},{status:503});
      return statementRequest(request,production);
    }
    if (pathname === '/api/exchange-rates') {
      if (request.method !== 'GET') return new Response(null, {status:405, headers:{Allow:'GET'}});
      if (!deployed) return Response.json({error:'Exchange rates are unavailable on this preview.'}, {status:503});
      return readRates({request,env}, production);
    }
    if (pathname.startsWith('/api/')) return new Response(null, {status:404});
    return env.ASSETS.fetch(request);
  }
};
