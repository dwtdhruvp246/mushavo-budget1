import { runAndroidPush } from './sender.mjs';

// This worker uses a dedicated random scheduler credential, not a user JWT.
// Deploy with verify_jwt=false. Every request is authenticated against Vault.
Deno.serve((request: Request) => runAndroidPush(request, (key: string) => Deno.env.get(key), fetch));
