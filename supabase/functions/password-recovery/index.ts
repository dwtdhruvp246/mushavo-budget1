// Public pre-login endpoint. All authorization and challenge checks occur
// behind this boundary. No service credential or login session is returned.
import { recoveryHandler } from './recovery.mjs';
import { sendTransactional } from '../_shared/transactional.mjs';

Deno.serve(recoveryHandler({
  env: (name: string) => Deno.env.get(name),
  send: sendTransactional,
  defer: (job: Promise<unknown>) => EdgeRuntime.waitUntil(job),
}));
