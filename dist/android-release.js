'use strict';
// Shared by the Super Admin editor and the installed Android application.
// Keep these two exact paths in sync with the database allowlist.
window.BudgetRelease = (() => {
  function validVersion(version) {
    return typeof version === 'string' && /^(?:0|[1-9]\d{0,3})\.(?:0|[1-9]\d{0,3})\.(?:0|[1-9]\d{0,3})$/.test(version);
  }
  function compare(a,b) {
    if (!validVersion(a) || !validVersion(b)) return NaN;
    const left=a.split('.').map(Number), right=b.split('.').map(Number);
    return left[0]-right[0] || left[1]-right[1] || left[2]-right[2];
  }
  function urls(version) {
    if (!validVersion(version)) return [];
    const name='Mushavo-Budget-'+version+'.apk';
    return ['https://mushavobudget.com/downloads/'+name,
      'https://github.com/dwtdhruvp246/mushavo-budget1/releases/download/v'+version+'/'+name];
  }
  function validUrl(url,version) {
    return typeof url==='string' && urls(version).includes(url);
  }
  return Object.freeze({validVersion,compare,urls,validUrl});
})();
