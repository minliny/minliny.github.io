/* ==========================================
   Chrome Background
========================================== */

(function initChromeBackground(global) {
  const registry = global.BlogChromeRegistry || (global.BlogChromeRegistry = {});
  let initialized = false;
  let themeUnsubscribe = null;

  function buildLayerSvg(prefix, className, bodyMarkup) {
    const body = bodyMarkup.replace(/href="#ink-/g, `href="#${prefix}-`);
    return `<svg class="ink-layer ${className}" xmlns="http://www.w3.org/2000/svg" viewBox="600 -24 385 500" preserveAspectRatio="xMaxYMin meet" overflow="visible" aria-hidden="true"><defs><path id="${prefix}-long" d="M 0,0 C 2.5,14 6.5,38 3.2,64 C 1.2,78 -1.5,88 -5,96 C -3.8,82 -2.6,68 -2.8,52 C -3,30 -2.2,13 0,0 Z"/><path id="${prefix}-med" d="M 0,0 C 3.2,11 7.2,28 4.8,48 C 3.2,60 0.5,69 -3,76 C -2.2,63 -1.2,52 -1.6,38 C -2,22 -1.8,10 0,0 Z"/><path id="${prefix}-short" d="M 0,0 C 2.8,8 6,21 4.2,36 C 2.8,45 0.6,52 -2,58 C -1.4,48 -0.8,39 -1.1,28 C -1.5,16 -1.4,8 0,0 Z"/><path id="${prefix}-sweep" d="M 0,0 C -3,12 -9,29 -13,49 C -15.5,62 -16.5,73 -17.5,83 C -12.5,72 -9,60 -5.5,46 C -2.2,31 -0.6,15 0,0 Z"/><path id="${prefix}-right" d="M 0,0 C 4,10 10.5,24 14,42 C 16.2,53 16.8,63 17,72 C 12.2,61 9,50 5.8,38 C 2.8,25 1,12 0,0 Z"/><g id="${prefix}-ge"><use href="#${prefix}-sweep" transform="rotate(14)"/><use href="#${prefix}-long" transform="rotate(4)"/><use href="#${prefix}-right" transform="rotate(-12) scale(0.92)"/></g><g id="${prefix}-jie"><use href="#${prefix}-sweep" transform="rotate(24) scale(0.9)"/><use href="#${prefix}-med" transform="rotate(8)"/><use href="#${prefix}-long" transform="rotate(-8)"/><use href="#${prefix}-short" transform="rotate(-30)"/></g><g id="${prefix}-fen"><use href="#${prefix}-med" transform="rotate(18) scale(0.88)"/><use href="#${prefix}-short" transform="rotate(-18) scale(0.95)"/></g><g id="${prefix}-cong"><use href="#${prefix}-sweep" transform="rotate(30) scale(0.88)"/><use href="#${prefix}-long" transform="rotate(11)"/><use href="#${prefix}-med" transform="rotate(-3) scale(1.04)"/><use href="#${prefix}-right" transform="rotate(-17) scale(0.94)"/><use href="#${prefix}-short" transform="rotate(-36) scale(0.9)"/></g></defs><g fill="currentColor" stroke="currentColor" stroke-linecap="round">${body}</g></svg>`;
  }

  const farBody = `<path d="M 975,-18 Q 920,64 866,162 Q 812,282 765,450" fill="none" stroke-width="3.2"/><path d="M 914,62 L 926,68 M 860,159 L 872,166 M 808,278 L 820,285" fill="none" stroke-width="4.2"/><path d="M 920,64 Q 868,86 826,110" fill="none" stroke-width="1.3"/><path d="M 866,162 Q 810,184 766,210" fill="none" stroke-width="1.25"/><path d="M 814,281 Q 764,308 724,338" fill="none" stroke-width="1.15"/><path d="M 866,162 Q 904,192 932,220" fill="none" stroke-width="1.2"/><use href="#ink-ge" transform="translate(826,110) rotate(26) scale(0.84)" stroke="none"/><use href="#ink-fen" transform="translate(766,210) rotate(32) scale(0.86)" stroke="none"/><use href="#ink-ge" transform="translate(724,338) rotate(24) scale(0.82)" stroke="none"/><use href="#ink-fen" transform="translate(932,220) rotate(-22) scale(0.8)" stroke="none"/><use href="#ink-fen" transform="translate(765,450) rotate(14) scale(0.76)" stroke="none"/><path d="M 845,-24 Q 778,34 714,98 Q 674,140 645,175" fill="none" stroke-width="2.4"/><path d="M 774,32 L 783,39 M 710,95 L 719,102" fill="none" stroke-width="3.2"/><path d="M 778,36 Q 726,44 686,62" fill="none" stroke-width="1.15"/><path d="M 714,98 Q 668,112 634,130" fill="none" stroke-width="1.05"/><use href="#ink-ge" transform="translate(686,62) rotate(40) scale(0.84)" stroke="none"/><use href="#ink-fen" transform="translate(634,130) rotate(34) scale(0.8)" stroke="none"/><use href="#ink-fen" transform="translate(645,175) rotate(22) scale(0.75)" stroke="none"/>`;

  const midBody = `<path d="M 946,-22 Q 915,20 886,60" fill="none" stroke-width="4.5"/><path d="M 886,60 Q 858,108 832,158" fill="none" stroke-width="3.9"/><path d="M 832,158 Q 807,210 786,262" fill="none" stroke-width="3.3"/><path d="M 786,262 Q 768,312 756,358" fill="none" stroke-width="2.6"/><path d="M 756,358 Q 748,398 746,435" fill="none" stroke-width="2.0"/><path d="M 880,57 Q 886,62 892,63" fill="none" stroke-width="4.9"/><path d="M 826,155 Q 832,160 838,161" fill="none" stroke-width="4.3"/><path d="M 780,259 Q 786,264 792,265" fill="none" stroke-width="3.7"/><path d="M 751,355 Q 756,360 761,361" fill="none" stroke-width="3.0"/><path d="M 886,60 Q 838,78 796,102" fill="none" stroke-width="1.45"/><path d="M 886,60 Q 918,92 942,122" fill="none" stroke-width="1.25"/><path d="M 832,158 Q 780,180 734,204" fill="none" stroke-width="1.35"/><path d="M 832,158 Q 870,184 902,204" fill="none" stroke-width="1.25"/><path d="M 786,262 Q 746,284 710,304" fill="none" stroke-width="1.2"/><path d="M 756,358 Q 722,378 692,396" fill="none" stroke-width="1.1"/><use href="#ink-cong" transform="translate(796,102) rotate(22) scale(0.95)" stroke="none"/><use href="#ink-ge" transform="translate(942,122) rotate(-24) scale(0.84)" stroke="none"/><use href="#ink-jie" transform="translate(734,204) rotate(30) scale(0.94)" stroke="none"/><use href="#ink-ge" transform="translate(902,204) rotate(-18) scale(0.86)" stroke="none"/><use href="#ink-jie" transform="translate(710,304) rotate(24) scale(0.88)" stroke="none"/><use href="#ink-ge" transform="translate(692,396) rotate(28) scale(0.82)" stroke="none"/><use href="#ink-fen" transform="translate(746,435) rotate(12) scale(0.8)" stroke="none"/><path d="M 978,168 Q 940,226 898,290 Q 854,362 810,455" fill="none" stroke-width="3.3"/><path d="M 934,224 L 946,230 M 892,288 L 904,294 M 848,360 L 859,366" fill="none" stroke-width="4.0"/><path d="M 940,226 Q 894,248 852,270" fill="none" stroke-width="1.35"/><path d="M 898,290 Q 850,312 808,336" fill="none" stroke-width="1.25"/><path d="M 898,290 Q 930,324 952,356" fill="none" stroke-width="1.15"/><use href="#ink-jie" transform="translate(852,270) rotate(26) scale(0.9)" stroke="none"/><use href="#ink-ge" transform="translate(808,336) rotate(28) scale(0.88)" stroke="none"/><use href="#ink-fen" transform="translate(952,356) rotate(-22) scale(0.82)" stroke="none"/><use href="#ink-ge" transform="translate(810,455) rotate(16) scale(0.84)" stroke="none"/>`;

  const nearBody = `<path d="M 974,16 Q 944,44 914,74 Q 886,104 860,138" fill="none" stroke-width="3.3"/><path d="M 909,70 Q 914,75 920,77 M 855,135 Q 860,140 866,142" fill="none" stroke-width="4.2"/><path d="M 914,74 Q 832,48 748,42 Q 704,40 668,46" fill="none" stroke-width="1.5"/><path d="M 748,42 Q 716,66 690,88" fill="none" stroke-width="1.15"/><path d="M 914,74 Q 868,86 826,108" fill="none" stroke-width="1.45"/><path d="M 914,74 Q 884,42 848,24" fill="none" stroke-width="1.25"/><path d="M 860,138 Q 822,164 790,194" fill="none" stroke-width="1.25"/><use href="#ink-jie" transform="translate(668,46) rotate(46) scale(0.9)" stroke="none"/><use href="#ink-ge" transform="translate(690,88) rotate(32) scale(0.84)" stroke="none"/><use href="#ink-ge" transform="translate(848,24) rotate(38) scale(0.88)" stroke="none"/><use href="#ink-cong" transform="translate(826,108) rotate(24) scale(0.96)" stroke="none"/><use href="#ink-jie" transform="translate(790,194) rotate(28) scale(0.88)" stroke="none"/><use href="#ink-fen" transform="translate(860,138) rotate(-8) scale(0.8)" stroke="none"/><path d="M 980,255 Q 936,302 894,354 Q 866,388 842,425" fill="none" stroke-width="2.9"/><path d="M 931,299 Q 936,304 942,306" fill="none" stroke-width="3.8"/><path d="M 936,302 Q 892,320 854,342" fill="none" stroke-width="1.35"/><path d="M 894,354 Q 852,372 818,396" fill="none" stroke-width="1.2"/><use href="#ink-jie" transform="translate(854,342) rotate(28) scale(0.92)" stroke="none"/><use href="#ink-ge" transform="translate(818,396) rotate(32) scale(0.86)" stroke="none"/><use href="#ink-fen" transform="translate(842,425) rotate(12) scale(0.82)" stroke="none"/>`;

  const overlayMarkup = `<div id="leaves-overlay" aria-hidden="true">${buildLayerSvg('bf', 'ink-far', farBody)}${buildLayerSvg('bm', 'ink-mid', midBody)}${buildLayerSvg('bn', 'ink-near', nearBody)}</div>`;
  const LAYER_PERIODS_MS = { 'ink-far': 14000, 'ink-mid': 10500, 'ink-near': 8500 };

  function isInkTheme(theme) {
    return theme === 'day' || theme === 'night';
  }

  function syncSwayPhase(overlay, options = {}) {
    if (!overlay) return;
    const now = Date.now();
    for (const [className, period] of Object.entries(LAYER_PERIODS_MS)) {
      const layer = overlay.querySelector(`.${className}`);
      if (!layer) continue;
      const phase = now % period;
      if (options.useAnimationsApi && typeof layer.getAnimations === 'function') {
        const animations = layer.getAnimations();
        if (animations.length > 0) {
          for (const anim of animations) {
            const rawDelay = anim.effect?.getTiming?.().delay;
            const delay = typeof rawDelay === 'number' && Number.isFinite(rawDelay) ? rawDelay : 0;
            anim.currentTime = phase + period + delay;
          }
          continue;
        }
      }
      layer.style.animationDelay = `-${phase.toFixed(1)}ms`;
    }
  }

  function syncBackground(theme) {
    const activeTheme = theme || global.BlogTheme?.getTheme?.() || 'day';
    if (!isInkTheme(activeTheme) || !document.body || document.getElementById('leaves-overlay')) {
      return;
    }
    document.body.insertAdjacentHTML('afterbegin', overlayMarkup);
    syncSwayPhase(document.getElementById('leaves-overlay'));
  }

  function mountBackground(theme) {
    syncBackground(theme);
  }

  function initBackground() {
    if (initialized) {
      return;
    }
    initialized = true;

    const syncVisibility = () => {
      document.documentElement.classList.toggle('is-hidden', Boolean(document.hidden));
    };
    syncVisibility();
    document.addEventListener('visibilitychange', syncVisibility);

    global.addEventListener('pageshow', (event) => {
      if (event?.persisted) {
        syncSwayPhase(document.getElementById('leaves-overlay'), { useAnimationsApi: true });
      }
    });

    global.addEventListener('pagereveal', () => {
      syncBackground();
    });

    if (themeUnsubscribe) {
      themeUnsubscribe();
      themeUnsubscribe = null;
    }
    if (global.BlogTheme?.onThemeChange) {
      themeUnsubscribe = global.BlogTheme.onThemeChange((theme) => {
        syncBackground(theme);
      });
    }
  }

  registry.background = {
    mountBackground,
    syncBackground,
    initBackground,
  };
})(window);
