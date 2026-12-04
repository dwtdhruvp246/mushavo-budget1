'use strict';

function followPublicPointer(surface, signal) {
  const effect = surface.dataset.pointerEffect;
  let frame = 0;
  let clientX, clientY;

  function paint() {
    frame = 0;
    const bounds = surface.getBoundingClientRect();
    const x = clientX - bounds.left, y = clientY - bounds.top;
    let offsetX, offsetY;
    if (effect === 'spotlight') {
      offsetX = x + 'px';
      offsetY = y + 'px';
    } else {
      // Measure the stationary hit area. Only its painted face moves.
      const horizontal = Math.max(-1, Math.min(1, 2 * x / bounds.width - 1));
      const vertical = Math.max(-1, Math.min(1, 2 * y / bounds.height - 1));
      offsetX = effect === 'tilt' ? horizontal * 2.5 + 'deg' : horizontal * 4 + 'px';
      offsetY = effect === 'tilt' ? vertical * -2.5 + 'deg' : vertical * 3 + 'px';
    }
    surface.style.setProperty('--pointer-x', offsetX);
    surface.style.setProperty('--pointer-y', offsetY);
    surface.toggleAttribute('data-tracking', true);
  }

  function reset() {
    cancelAnimationFrame(frame);
    frame = 0;
    surface.removeAttribute('data-tracking');
    // Let the light fade at its last position when the pointer leaves the hero.
    if (effect !== 'spotlight') {
      surface.style.removeProperty('--pointer-x');
      surface.style.removeProperty('--pointer-y');
    }
  }

  surface.addEventListener('pointermove', event => {
    if (event.pointerType === 'touch') { reset(); return; }
    clientX = event.clientX;
    clientY = event.clientY;
    if (!frame) frame = requestAnimationFrame(paint);
  }, {passive:true, signal});
  surface.addEventListener('pointerleave', reset, {signal});
  surface.addEventListener('pointercancel', reset, {signal});
  window.addEventListener('blur', reset, {signal});
  signal.addEventListener('abort', reset, {once:true});
}

function initialisePublicMotion() {
  const main = document.getElementById('public-content');
  const header = document.querySelector('[data-public-nav]');
  if (!main || !header) return;
  const nav = header.querySelector('nav');
  const narrow = matchMedia('(max-width: 820px)');

  function measureNav() {
    const bounds = header.getBoundingClientRect();
    // On a phone the brand and account actions scroll away with the first row.
    const offset = narrow.matches ? nav.getBoundingClientRect().top - bounds.top : 0;
    header.style.setProperty('--nav-offset', offset + 'px');
    document.documentElement.style.setProperty('--public-nav-height', (bounds.height - offset) + 'px');
  }
  measureNav();
  if ('ResizeObserver' in window) new ResizeObserver(measureNav).observe(header);
  else window.addEventListener('resize', measureNav);

  const surfaces = main.querySelectorAll('[data-pointer-effect]');
  if (surfaces.length) {
    const pointer = matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)');
    let listeners;
    function configurePointer() {
      listeners?.abort();
      if (!pointer.matches) return;
      listeners = new AbortController();
      surfaces.forEach(surface => followPublicPointer(surface, listeners.signal));
    }
    configurePointer();
    pointer.addEventListener('change', configurePointer);
  }

  if (!('IntersectionObserver' in window)) return;
  const intro = main.firstElementChild;
  const returnLink = document.querySelector('.pub-footer .back-to-top');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.target === intro) {
        returnLink.dataset.pastIntro = String(entry.boundingClientRect.bottom <= 0);
      } else if (entry.isIntersecting) {
        observer.unobserve(entry.target);
        if (!reduce.matches && !entry.target.matches(':focus-within, :target, :has(:target)')) {
          entry.target.classList.add('reveal-in');
        }
      }
    }
  });
  if (intro && returnLink) observer.observe(intro);
  // Content is visible from first paint, including direct links and script-free visits.
  for (const section of main.querySelectorAll('[data-reveal]')) {
    if (section.getBoundingClientRect().top >= window.innerHeight) observer.observe(section);
  }
  function finishReveal(event) {
    if (event.animationName === 'public-section-in') event.target.classList.remove('reveal-in');
  }
  main.addEventListener('animationend', finishReveal);
  main.addEventListener('animationcancel', finishReveal);
}
