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

// Enhance the same links on every route, leaving them visible if scripts cannot load.
function initialisePublicMenu(header) {
  const button = header.querySelector('.pub-menu-toggle');
  const menu = header.querySelector('.pub-menu');
  const narrow = matchMedia('(max-width: 1023px)');
  const open = () => button.getAttribute('aria-expanded') === 'true';
  const setOpen = expanded => button.setAttribute('aria-expanded', String(expanded));
  const dismiss = event => {
    if (open() && !menu.contains(event.target) && !button.contains(event.target)) setOpen(false);
  };

  button.addEventListener('click', () => setOpen(!open()));
  menu.addEventListener('click', event => {
    if (open() && event.target.closest('a, button')) setOpen(false);
  });
  header.addEventListener('keydown', event => {
    if (!narrow.matches || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'Escape' && open()) {
      event.preventDefault();
      setOpen(false);
      button.focus();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    if (event.target !== button && !menu.contains(event.target)) return;
    const links = [...menu.querySelectorAll('a[href], button:not(:disabled)')];
    if (!links.length) return;
    event.preventDefault();
    setOpen(true);
    const index = links.indexOf(event.target);
    const next = event.key === 'ArrowDown' ? index + 1 : (index > 0 ? index : links.length) - 1;
    links[next % links.length].focus();
  });
  document.addEventListener('pointerdown', dismiss, {passive: true});
  document.addEventListener('focusin', dismiss);
  narrow.addEventListener('change', () => {
    setOpen(false);
    if (narrow.matches && menu.contains(document.activeElement)) button.focus();
  });
  window.addEventListener('pagehide', () => setOpen(false));
  header.setAttribute('data-menu-ready', '');
}

function initialisePublicScroll(header, main) {
  const returnLink = document.querySelector('.pub-footer .back-to-top');
  let frame = 0;
  function update() {
    frame = 0;
    const y = Math.max(0, window.scrollY);
    const range = document.documentElement.scrollHeight - window.innerHeight;
    header.toggleAttribute('data-compact', y > 80);
    if (!returnLink) return;
    // Clamp the ring for iOS overscroll, and only float it after the first screen.
    const progress = range > 0 ? Math.min(1, y / range) : 0;
    returnLink.style.setProperty('--scroll-progress', (progress * 360).toFixed(1) + 'deg');
    const visible = String(y > Math.min(480, window.innerHeight * .65));
    if (returnLink.dataset.pastIntro !== visible) returnLink.dataset.pastIntro = visible;
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(update);
  }
  update();
  window.addEventListener('scroll', schedule, {passive:true});
  window.addEventListener('resize', schedule);
  window.addEventListener('pageshow', schedule);
  if (main && 'ResizeObserver' in window) new ResizeObserver(schedule).observe(main);
}

function initialisePublicMotion() {
  const main = document.getElementById('public-content');
  const header = document.querySelector('[data-public-nav]');
  if (!header || header.hasAttribute('data-menu-ready')) return;
  initialisePublicMenu(header);
  initialisePublicScroll(header, main);
  if (!main) return;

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
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting) {
        observer.unobserve(entry.target);
        if (!reduce.matches && !entry.target.matches(':focus-within, :target, :has(:target)')) {
          entry.target.classList.add('reveal-in');
        }
      }
    }
  });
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
