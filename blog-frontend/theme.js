/* ==========================================
   Theme Management
========================================== */

(function initBlogTheme(global) {
  const THEMES = ['day', 'night', 'day-pure', 'night-pure'];
  const THEME_KEY = 'mozhu-theme';
  const LEGACY_THEME_KEYS = ['xiaogai-theme'];
  const listeners = new Set();
  let currentTheme = null;
  let themeHookUnsubscribe = null;
  let switchRaf1 = null;
  let switchRaf2 = null;
  let switchTimer = null;

  function normalizeTheme(mode) {
    return THEMES.includes(mode) ? mode : 'day';
  }

  function isNightTheme(theme) {
    return theme === 'night' || theme === 'night-pure';
  }

  function isInkTheme(theme) {
    return theme === 'day' || theme === 'night';
  }

  function composeTheme(night, ink) {
    if (night) return ink ? 'night' : 'night-pure';
    return ink ? 'day' : 'day-pure';
  }

  function syncThemeControls(theme) {
    const night = isNightTheme(theme);
    const ink = isInkTheme(theme);

    document.querySelectorAll('.mode-btn[data-mode]').forEach((button) => {
      const active = button.dataset.mode === theme;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    });

    document.querySelectorAll('[data-theme-action="tone"]').forEach((button) => {
      const label = night ? '切换到日间' : '切换到夜间';
      button.dataset.state = night ? 'night' : 'day';
      button.dataset.label = label;
      button.removeAttribute('title');
      button.setAttribute('aria-label', label);
      button.setAttribute('aria-pressed', String(night));
    });

    document.querySelectorAll('[data-theme-action="ink"]').forEach((button) => {
      const label = ink ? '关闭墨竹背景' : '开启墨竹背景';
      button.classList.toggle('is-active', ink);
      button.dataset.label = label;
      button.removeAttribute('title');
      button.setAttribute('aria-label', label);
      button.setAttribute('aria-pressed', String(ink));
    });
  }

  function readStoredTheme() {
    try {
      const current = localStorage.getItem(THEME_KEY);
      if (THEMES.includes(current)) return current;
      for (const key of LEGACY_THEME_KEYS) {
        const legacy = localStorage.getItem(key);
        if (THEMES.includes(legacy)) {
          localStorage.setItem(THEME_KEY, legacy);
          return legacy;
        }
      }
    } catch (error) {
      console.warn('[theme] storage unavailable', error);
    }
    return global.matchMedia?.('(prefers-color-scheme: dark)')?.matches ? 'night' : 'day';
  }

  function emitThemeChange(theme, previousTheme) {
    listeners.forEach((listener) => {
      try {
        listener(theme, previousTheme);
      } catch (error) {
        console.error('[theme] listener failed', error);
      }
    });
  }

  function applyThemeClasses(target, theme) {
    if (!target) return;
    target.classList.remove(...THEMES);
    target.classList.add(theme);
  }

  function beginThemeSwitch() {
    const root = document.documentElement;
    if (!root) return;
    if (switchRaf1 !== null && typeof global.cancelAnimationFrame === 'function') {
      global.cancelAnimationFrame(switchRaf1);
      switchRaf1 = null;
    }
    if (switchRaf2 !== null && typeof global.cancelAnimationFrame === 'function') {
      global.cancelAnimationFrame(switchRaf2);
      switchRaf2 = null;
    }
    if (switchTimer !== null) {
      global.clearTimeout(switchTimer);
      switchTimer = null;
    }
    root.classList.add('theme-switching');
    const clearSwitch = () => {
      switchRaf1 = null;
      switchRaf2 = null;
      switchTimer = null;
      root.classList.remove('theme-switching');
    };
    if (typeof global.requestAnimationFrame === 'function') {
      switchRaf1 = global.requestAnimationFrame(() => {
        switchRaf1 = null;
        switchRaf2 = global.requestAnimationFrame(clearSwitch);
      });
    } else {
      switchTimer = global.setTimeout(clearSwitch, 0);
    }
  }

  function applyTheme(mode, options = {}) {
    const theme = normalizeTheme(mode);
    applyThemeClasses(document.documentElement, theme);
    if (options.persist !== false) {
      try {
        localStorage.setItem(THEME_KEY, theme);
      } catch (error) {
        console.warn('[theme] could not persist preference', error);
      }
    }
    syncThemeControls(theme);
    return theme;
  }

  function setTheme(nextTheme, options = {}) {
    const theme = normalizeTheme(nextTheme);
    const previousTheme = currentTheme;

    if (previousTheme && theme !== previousTheme) {
      beginThemeSwitch();
    }

    applyTheme(theme, options);

    if (theme === previousTheme) {
      return theme;
    }

    currentTheme = theme;
    emitThemeChange(theme, previousTheme);
    return theme;
  }

  function getTheme() {
    return normalizeTheme(currentTheme || readStoredTheme());
  }

  function toggleTone() {
    const active = getTheme();
    return setTheme(composeTheme(!isNightTheme(active), isInkTheme(active)));
  }

  function toggleInk() {
    const active = getTheme();
    return setTheme(composeTheme(isNightTheme(active), !isInkTheme(active)));
  }

  function onThemeChange(listener) {
    listeners.add(listener);
    return () => offThemeChange(listener);
  }

  function offThemeChange(listener) {
    listeners.delete(listener);
  }

  function activateFonts() {
    const fontLink = document.getElementById('font-stylesheet');
    if (!fontLink) return;
    const enable = () => {
      if (fontLink.media !== 'all') {
        fontLink.media = 'all';
      }
    };
    if (fontLink.sheet) {
      enable();
      return;
    }
    fontLink.addEventListener('load', enable, { once: true });
    global.addEventListener('load', enable, { once: true });
  }

  function finishBoot() {
    const clearBooting = () => {
      document.documentElement.classList.remove('theme-booting');
    };
    if (typeof global.requestAnimationFrame === 'function') {
      global.requestAnimationFrame(() => global.requestAnimationFrame(clearBooting));
    } else {
      global.setTimeout(clearBooting, 0);
    }
  }

  function initTheme(options = {}) {
    if (themeHookUnsubscribe) {
      themeHookUnsubscribe();
      themeHookUnsubscribe = null;
    }

    if (typeof options.onApply === 'function') {
      themeHookUnsubscribe = onThemeChange((theme) => {
        options.onApply(theme);
      });
    }

    setTheme(getTheme(), { persist: false });
  }

  const initialTheme = readStoredTheme();
  currentTheme = initialTheme;
  document.documentElement.classList.add('theme-booting');
  applyThemeClasses(document.documentElement, initialTheme);
  activateFonts();

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', finishBoot, { once: true });
  } else {
    finishBoot();
  }

  global.BlogTheme = {
    initTheme,
    setTheme,
    getTheme,
    toggleTone,
    toggleInk,
    isNightTheme,
    isInkTheme,
    normalizeTheme,
    onThemeChange,
    offThemeChange,
    applyTheme,
    syncControls: () => syncThemeControls(getTheme()),
    THEME_KEY,
    LEGACY_THEME_KEYS,
    THEMES,
  };
})(window);
