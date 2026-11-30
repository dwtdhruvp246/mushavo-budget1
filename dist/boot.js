'use strict';

async function start() {
  const path = loc();
  if (path === '/workspace' || path === '/v1') return workspace();
  if (path === '/admin') return adminPage();

  const query = new URLSearchParams(location.search);
  const fragment = new URLSearchParams(location.hash.slice(1));
  const hasCallback = ['access_token','error','error_code','error_description','code']
    .some(key => fragment.has(key) || query.has(key));
  if (path === '/' && hasCallback) {
    // Older Auth messages can land at the home page. The sign-in entry handles the same callback.
    location.replace('/sign-in/' + location.search + location.hash);
    return;
  }
  let content;
  if (path === '/account-link' || path === '/confirm-email' ||
      (hasCallback && (path === '/sign-in' || path === '/app.html'))) {
    content = await accountLinkPage(path,query,fragment);
    if (!content) return;
  } else if (Object.hasOwn(publicSite.pages, path)) {
    return showPublicPage(path);
  } else if (path === '/signup.html' || path === '/create-account') {
    content = authPage('signup');
  } else if (path === '/app.html' || path === '/sign-in') {
    if (session) {
      try {
        location.replace(landingPath(await checkAccess(),query.get('next')));
        return;
      } catch (error) {
        if (redirectSessionError(error)) return;
        content = pagehead('Sign-in unavailable', safe(error.message)) + '<button data-signout>Sign out</button>';
      }
    } else content = authPage('login');
  } else if (path === '/forgot-password') content = authPage('forgot');
  else if (path === '/resend') content = authPage('resend');
  else content = pagehead('Page unavailable') + btn('Return home','/');

  root.innerHTML = nav() + '<main class="wrap">' + content + '</main>' + foot();
  if (location.hash && !location.hash.includes('=')) document.getElementById(location.hash.slice(1))?.scrollIntoView();
}

start();
if ('serviceWorker' in navigator) {
  const register = () => navigator.serviceWorker.register('/sw.js').catch(() => {});
  const whenIdle = () => {
    if (window.requestIdleCallback) window.requestIdleCallback(register, {timeout: 3000});
    else setTimeout(register, 0);
  };
  if (document.readyState === 'complete') whenIdle();
  else window.addEventListener('load', whenIdle, {once: true});
}
