import {runReminderJob} from './delivery.mjs';

Deno.serve(async (request: Request) => {
  try {
    return await runReminderJob(request, name => Deno.env.get(name));
  } catch {
    return new Response('Reminder job unavailable', {status:503});
  }
});
