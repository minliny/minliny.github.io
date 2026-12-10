/* ==========================================
   Chrome Navigation
========================================== */

(function initChromeNav(global) {
  const registry = global.BlogChromeRegistry || (global.BlogChromeRegistry = {});

  const modeMarkup = `<nav class="mode-indicator" aria-label="显示设置"><button type="button" class="mode-btn mode-btn-tone" data-theme-action="tone" data-label="切换明暗" aria-label="切换明暗"><svg class="theme-icon theme-icon-sun" viewBox="0 0 24 24" width="16" height="16" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><circle class="theme-icon-stroke" cx="12" cy="12" r="4.25"/><path class="theme-icon-stroke" d="M12 2.75v3.1M12 18.15v3.1M21.25 12h-3.1M5.85 12h-3.1M18.54 5.46l-2.2 2.2M7.66 16.34l-2.2 2.2M18.54 18.54l-2.2-2.2M7.66 7.66l-2.2-2.2"/></svg><svg class="theme-icon theme-icon-moon" viewBox="0 0 24 24" width="16" height="16" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path class="theme-icon-stroke" d="M15.4 3.4a8.5 8.5 0 1 0 5.2 15.2A9.2 9.2 0 1 1 15.4 3.4z"/></svg></button><span class="mode-sep" aria-hidden="true"></span><button type="button" class="mode-btn mode-btn-ink" data-theme-action="ink" data-label="切换墨竹背景" aria-label="切换墨竹背景"><svg class="bamboo-icon" viewBox="0 0 20 28" width="16" height="20" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path class="bamboo-culm" d="M 10,27 C 9.8,24 9.9,22.2 10,21.5"/><path class="bamboo-culm" d="M 10.1,19.4 C 10.2,16.5 10.3,14.2 10.4,12.8"/><path class="bamboo-culm" d="M 10.6,10.6 C 10.8,7 11,4 11.2,1"/><line class="bamboo-branch" x1="10.1" y1="20.5" x2="13.5" y2="20.5"/><line class="bamboo-branch" x1="10.4" y1="11.7" x2="6.5" y2="11.7"/><path class="bamboo-leaf" transform="translate(13.5,20.5) rotate(10)" d="M 0,0 C 1.3,-2 1.3,-5 0,-7 C -1.3,-5 -1.3,-2 0,0 Z"/><path class="bamboo-leaf" transform="translate(13.5,20.5) rotate(48)" d="M 0,0 C 1.3,-2 1.3,-5 0,-7 C -1.3,-5 -1.3,-2 0,0 Z"/><path class="bamboo-leaf" transform="translate(6.5,11.7) rotate(-55)" d="M 0,0 C 1.3,-2 1.3,-5 0,-7 C -1.3,-5 -1.3,-2 0,0 Z"/><path class="bamboo-leaf" transform="translate(6.5,11.7) rotate(-15)" d="M 0,0 C 1.3,-2 1.3,-5 0,-7 C -1.3,-5 -1.3,-2 0,0 Z"/></svg></button></nav>`;

  function mountThemeToggle() {
    if (document.querySelector('.mode-indicator')) {
      return;
    }

    // 所有页面共用同一个固定位置（见 style.css 的 .mode-indicator），
    // 首页与文章页之间、滚动前后都不移动。
    document.body.insertAdjacentHTML('afterbegin', modeMarkup);
  }

  const activeSprings = new WeakMap();

  function triggerSpring(button, action) {
    if (global.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) {
      return;
    }
    let icon = null;
    if (action === 'tone') {
      const isNight = global.BlogTheme?.isNightTheme?.(global.BlogTheme.getTheme());
      icon = button.querySelector(isNight ? '.theme-icon-moon' : '.theme-icon-sun');
    } else {
      icon = button.querySelector('.bamboo-icon') || button.querySelector('.theme-icon');
    }
    if (!icon || typeof icon.animate !== 'function') {
      return;
    }
    activeSprings.get(icon)?.cancel();
    const anim = icon.animate(
      [
        { transform: 'scale(1) rotate(0deg)', offset: 0 },
        { transform: 'scale(0.8) rotate(12deg)', offset: 0.22 },
        { transform: 'scale(1.14) rotate(-5deg)', offset: 0.55 },
        { transform: 'scale(0.98) rotate(2deg)', offset: 0.8 },
        { transform: 'scale(1) rotate(0deg)', offset: 1 },
      ],
      { duration: 460, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
    );
    activeSprings.set(icon, anim);
  }

  function initThemeToggle() {
    document.querySelectorAll('.mode-btn').forEach((button) => {
      if (!button.dataset.themeBound) {
        button.dataset.themeBound = 'true';
        button.addEventListener('click', () => {
          const action = button.dataset.themeAction;
          if (action === 'tone') {
            global.BlogTheme?.toggleTone();
          } else if (action === 'ink') {
            global.BlogTheme?.toggleInk();
          } else if (button.dataset.mode) {
            global.BlogTheme?.setTheme(button.dataset.mode);
          }

          triggerSpring(button, action);
        });
      }
    });

    global.BlogTheme?.syncControls?.();
  }

  registry.nav = {
    mountThemeToggle,
    initThemeToggle,
  };
})(window);
