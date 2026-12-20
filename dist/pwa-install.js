'use strict';

(() => {
  function isComputer() {
    if (window.Capacitor?.isNativePlatform?.() || window.cordova || window.ReactNativeWebView) return false;
    const hints = navigator.userAgentData;
    const device = [hints?.platform, navigator.platform, navigator.userAgent].join(' ');
    if (hints?.mobile || /Android|iPhone|iPad|iPod|iOS|Mobile|Tablet|Silk\/|Kindle|PlayBook|webOS|HarmonyOS/i.test(device)) return false;
    if (!/Windows|Win32|Win64|Macintosh|MacIntel|macOS|Linux|X11|CrOS|Chrome OS/i.test(device)) return false;

    // A wide tablet can present itself as a Mac or a Linux desktop, even
    // with a mouse attached. Keep touch-only devices out of the install flow.
    if (navigator.maxTouchPoints > 0) {
      if (/Macintosh|MacIntel|macOS/i.test(device)) return false;
      if (/Linux/i.test(device) && !/CrOS|Chrome OS/i.test(device)) return false;
      if (!matchMedia('(hover: hover) and (pointer: fine)').matches) return false;
    }
    return true;
  }

  // Leave desktop installation to the browser. Also suppress a prompt
  // offered from an earlier visit or after switching into tablet mode.
  window.addEventListener('beforeinstallprompt', event => {
    if (!isComputer()) event.preventDefault();
  });
  if (!isComputer()) return;
  const link = document.createElement('link');
  link.rel = 'manifest';
  link.href = '/manifest.webmanifest';
  document.head.append(link);
})();
