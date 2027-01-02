import {runReminderJob} from './delivery.mjs';

Deno.serve(async (request: Request) => {
  try {
    return await runReminderJob(request, name => {
      const value=Deno.env.get(name);
      // Only new invitations in the enabled server queue can be claimed.
      return name==='MUSHAVO_ENABLE_COMPANY_INVITATIONS' ? value??'true' : value;
    });
  } catch {
    return new Response('Reminder job unavailable', {status:503});
  }
});
