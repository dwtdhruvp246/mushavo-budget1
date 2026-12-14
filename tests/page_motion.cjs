'use strict';

const assert = require('node:assert/strict');

// Use the existing Chrome tab and its fictional workspace, then visit the public site as a guest.
module.exports = async function checkPageMotion(tab, origin) {
  const {command, evaluate, wait, navigate} = tab;
  const viewport = (width, height, mobile = false) => command('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor:1, mobile});
  const motion = value => command('Emulation.setEmulatedMedia', {features:[{name:'prefers-reduced-motion', value}]});
  const scrollEnd = () => evaluate("window.scrollTo({top:document.documentElement.scrollHeight, behavior:'instant'})");
  const returnLink = 'a.back-to-top';

  async function hover(selector, across = .8) {
    const point = await evaluate(`(async () => {
      await document.fonts.ready;
      const element = document.querySelector(${JSON.stringify(selector)});
      const rect = element.getBoundingClientRect();
      const x = rect.left + rect.width * ${across}, y = rect.top + rect.height * .6;
      return {x, y, reachable:element.contains(document.elementFromPoint(x, y))};
    })()`);
    assert.ok(point.reachable, 'Pointer target is covered: ' + selector + ' ' + JSON.stringify(point));
    await command('Input.dispatchMouseEvent', {type:'mouseMoved', x:point.x, y:point.y, pointerType:'mouse'});
  }

  async function returnWithKeyboard(main, behavior) {
    const original = await evaluate('location.href');
    await evaluate(`(() => {
      window.testScrollBehavior = '';
      const scroll = window.scrollTo;
      window.scrollTo = function (options) {
        window.testScrollBehavior = options.behavior;
        window.scrollTo = scroll;
        return scroll.call(window, options);
      };
      document.querySelector('${returnLink}').focus({preventScroll:true});
    })()`);
    for (const type of ['rawKeyDown','keyUp']) {
      await command('Input.dispatchKeyEvent', {type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
    }
    await wait(`window.scrollY === 0 && document.activeElement.id === '${main}'`, 'return to the top and resume keyboard reading');
    assert.equal(await evaluate('window.testScrollBehavior'), behavior);
    assert.equal(await evaluate('location.href'), original, 'Return preserves the selected page, filters and history URL');
  }

  await viewport(390, 650);
  await motion('reduce');
  await wait("document.querySelector('#workspace-content[data-workspace-page=Payments] .back-to-top')", 'workspace history return action');
  await scrollEnd();
  assert.ok(await evaluate('scrollY > 0'));
  await returnWithKeyboard('workspace-content', 'instant');

  await evaluate("localStorage.removeItem('mb.session')");
  await command('Emulation.clearDeviceMetricsOverride');
  // Touch is first enabled in the mobile test below. Resetting it here can
  // clear the fine pointer supplied by headless Chrome at launch.
  await viewport(1440, 720);
  await motion('no-preference');
  await navigate(origin + '/');
  await wait("document.querySelector('.back-to-top[data-past-intro]')", 'initial home layout');
  const cta = '[data-pointer-effect=magnetic]';
  await wait(`document.querySelector('${cta}')?.getAttribute('href')==='/signup.html?plan=Free'`, 'enabled Free signup on the home page');
  const input = await evaluate(`Object.fromEntries(['(hover: hover)', '(pointer: fine)', '(prefers-reduced-motion: no-preference)']
    .map(query => [query, matchMedia(query).matches]))`);
  assert.ok(Object.values(input).every(Boolean), 'Desktop input emulation: ' + JSON.stringify(input));
  const originalLeft = await evaluate(`document.querySelector('${cta}').getBoundingClientRect().left`);
  await hover(cta);
  try {
    await wait(`document.querySelector('${cta}[data-tracking]') &&
      new DOMMatrix(getComputedStyle(document.querySelector('${cta}'), '::before').transform).m41 > 1`, 'magnetic face');
  } catch (error) {
    const state = await evaluate(`(() => {
      const button = document.querySelector('${cta}');
      return [button.matches(':hover'), button.matches(':focus-visible'), button.style.cssText,
        getComputedStyle(button, '::before').transform];
    })()`);
    throw Error(error.message + ' ' + JSON.stringify(state));
  }
  assert.equal(await evaluate(`document.querySelector('${cta}').getBoundingClientRect().left`), originalLeft, 'CTA hit target moved');
  assert.equal(await evaluate(`document.querySelector('${cta}').getAttribute('href')`), '/signup.html?plan=Free');
  await hover('.receipt-balance');
  await wait(`document.querySelector('.receipt-balance[data-tracking]') &&
    Number(getComputedStyle(document.querySelector('.receipt-balance'), '::after').opacity) > .8 &&
    getComputedStyle(document.querySelector('.pub-preview')).transform !== 'none'`, 'lighting and tilt on the interactive bill');
  await tab.click('[data-demo-next]');
  assert.equal(await evaluate("document.querySelector('[data-demo-status]').textContent"), 'Scheduled');

  await evaluate(`window.testReveals = 0; document.querySelector('.start-panel').addEventListener('animationstart', event => {
    if (event.animationName === 'public-section-in') window.testReveals++;
  })`);
  const tilt = '.month-feature [data-pointer-effect=tilt]';
  await evaluate(`document.querySelector('${tilt}').scrollIntoView({block:'center', behavior:'instant'})`);
  await hover(tilt);
  await wait(`document.querySelector('${tilt}[data-tracking]') && getComputedStyle(document.querySelector('.month-list')).transform !== 'none'`, 'tilt on the static bill example');
  await scrollEnd();
  await wait("window.testReveals === 1 && document.querySelector('.pub-footer [data-past-intro=true]')", 'one-shot section reveal and return control');
  assert.equal(await evaluate("Math.round(document.querySelector('[data-public-nav]').getBoundingClientRect().top)"), 0);
  await returnWithKeyboard('public-content', 'smooth');
  await scrollEnd();
  await wait("document.querySelector('.pub-footer [data-past-intro=true]')", 'second visit to the lower sections');
  assert.equal(await evaluate('window.testReveals'), 1);

  await motion('reduce');
  await returnWithKeyboard('public-content', 'instant');
  await hover(cta);
  assert.equal(await evaluate("getComputedStyle(document.documentElement).scrollBehavior"), 'auto');
  assert.equal(await evaluate("document.querySelector('[data-tracking]') !== null"), false);
  await viewport(390, 750, true);
  await command('Emulation.setTouchEmulationEnabled', {enabled:true});
  await motion('no-preference');
  await wait("matchMedia('(pointer: coarse)').matches", 'touch input');
  await hover(cta);
  assert.equal(await evaluate("document.querySelector('[data-tracking]') !== null"), false);
  await navigate(origin + '/pricing/#family');
  await wait(`document.querySelector('.back-to-top[data-past-intro]') && scrollY > 0 &&
    document.querySelector('#family').getBoundingClientRect().top >= document.querySelector('[data-public-nav]').getBoundingClientRect().bottom - 1 &&
    document.querySelector('#family').getBoundingClientRect().top < innerHeight`, 'mobile plan deep link clears the sticky navigation');
  await scrollEnd();
  await wait(`parseFloat(document.querySelector('.back-to-top').style.getPropertyValue('--scroll-progress')) >= 359`, 'scroll progress reaches the end');
  assert.ok(await evaluate(`Math.abs(document.querySelector('[data-public-nav][data-compact]').getBoundingClientRect().top) < 2 &&
    document.documentElement.scrollWidth <= innerWidth && getComputedStyle(document.querySelector('.back-to-top')).position === 'fixed'`));
  await evaluate("document.querySelector('.pub-menu-toggle').click()");
  await wait(`document.querySelector('.pub-menu-toggle[aria-expanded=true]') &&
    document.querySelector('.pub-menu').getBoundingClientRect().height > 0 &&
    getComputedStyle(document.querySelector('.back-to-top')).visibility === 'hidden'`, 'dropdown hides the return button');
  await evaluate("document.querySelector('.pub-menu-toggle').click()");
  await wait(`getComputedStyle(document.querySelector('.back-to-top')).visibility === 'visible'`, 'menu dismissal restores the return button');
  await returnWithKeyboard('public-content', 'smooth');
  console.log('Motion checks passed for desktop pointer, keyboard, reduced motion, mobile touch, sticky links and workspace history.');
};
