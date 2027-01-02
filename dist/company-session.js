'use strict';
// A successful membership is independent of the browser's two-account limit.
// A full route load checks the latest roster and role before showing records.
async function completeCompanyInvitation(candidate,workspaceId){
  if(!config?.businessOnboarding || !accountSessions ||
     typeof workspaceId!=='string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(workspaceId))return false;
  if(!await accountSessions.afterCompanyJoin(candidate))return false;
  location.replace('/workspace/?workspace='+encodeURIComponent(workspaceId)+'&tab=Overview');
  return true;
}
