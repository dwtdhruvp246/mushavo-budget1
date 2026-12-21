// This Auth hook runs before sign-in. Deploy with gateway JWT validation off.
// Every request is authenticated using Supabase's Standard Webhooks signature.
import { Webhook } from 'npm:standardwebhooks@1.0.0';
import { accountHandler } from './delivery.mjs';

Deno.serve(accountHandler(Webhook, (name: string) => Deno.env.get(name)));
