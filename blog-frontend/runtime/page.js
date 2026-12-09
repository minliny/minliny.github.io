/* Progressive enhancement for pre-rendered pages. */
(function initPageRuntime(global) {
  global.BlogChrome?.initPage();

  async function copyText(text) {
    if (navigator.clipboard && global.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return;
    }
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.readOnly = true;
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand('copy');
    textarea.remove();
  }

  document.querySelectorAll('.copy-btn').forEach((button) => {
    const defaultLabel = button.dataset.defaultLabel || button.textContent.trim() || '复制';
    let resetTimer = null;

    button.addEventListener('click', async () => {
      const code = button.parentElement?.querySelector('code');
      if (!code) return;
      global.clearTimeout(resetTimer);
      try {
        await copyText(code.textContent || '');
        button.textContent = '已复制';
        button.classList.remove('is-failed');
        button.classList.add('is-copied');
      } catch (error) {
        button.textContent = '复制失败';
        button.classList.remove('is-copied');
        button.classList.add('is-failed');
        console.error('[copy] failed', error);
      }
      resetTimer = global.setTimeout(() => {
        button.textContent = defaultLabel;
        button.classList.remove('is-copied', 'is-failed');
      }, 1400);
    });
  });

  function initHomeFilter() {
    const searchInput = document.getElementById('post-search');
    if (!searchInput) return;

    const clearBtn = document.getElementById('post-search-clear');
    const resetBtn = document.getElementById('filter-reset');
    const statusEl = document.getElementById('filter-status');
    const emptyEl = document.getElementById('filter-empty');
    const entriesContainer = document.querySelector('.grouped-entries');
    const groups = [...document.querySelectorAll('.post-group')];
    const tagChips = [...document.querySelectorAll('.tag-chip')];
    const groupNavLinks = [...document.querySelectorAll('.group-nav a[data-group-target]')];

    const params = new URLSearchParams(global.location.search);
    let activeTag = String(params.get('tag') || '').trim().toLowerCase();
    searchInput.value = params.get('q') || '';

    function syncUrl(query) {
      if (!global.history?.replaceState) return;
      const url = new URL(global.location.href);
      if (query) url.searchParams.set('q', query);
      else url.searchParams.delete('q');
      if (activeTag) url.searchParams.set('tag', activeTag);
      else url.searchParams.delete('tag');
      const next = `${url.pathname}${url.search}${url.hash}`;
      global.history.replaceState(null, '', next);
    }

    function applyFilter(updateHistory) {
      const rawQuery = searchInput.value;
      const query = rawQuery.trim().toLowerCase();
      const isFiltered = Boolean(query || activeTag);
      let visibleCount = 0;

      if (clearBtn) clearBtn.hidden = !rawQuery;

      tagChips.forEach((chip) => {
        const selected = chip.dataset.tag === activeTag;
        chip.classList.toggle('is-active', selected);
        chip.setAttribute('aria-pressed', String(selected));
      });

      const groupCounts = new Map();
      groups.forEach((group) => {
        const items = [...group.querySelectorAll('.entry')];
        let groupVisible = 0;
        items.forEach((item) => {
          const tags = (item.dataset.tags || '').split(',').filter(Boolean);
          const tagMatch = !activeTag || tags.includes(activeTag);
          const textMatch = !query
            || (item.dataset.title || '').includes(query)
            || (item.dataset.excerpt || '').includes(query)
            || tags.some((tag) => tag.includes(query))
            || (item.dataset.group || '').includes(query);
          const matched = tagMatch && textMatch;
          item.hidden = !matched;
          if (matched) {
            groupVisible += 1;
            visibleCount += 1;
          }
        });
        group.hidden = groupVisible === 0;
        groupCounts.set(group.id, groupVisible);
      });

      groupNavLinks.forEach((link) => {
        const count = groupCounts.get(link.dataset.groupTarget) || 0;
        link.hidden = isFiltered && count === 0;
        const badge = link.querySelector('.group-count');
        if (badge) badge.textContent = String(count);
      });

      if (entriesContainer) entriesContainer.hidden = isFiltered && visibleCount === 0;
      if (emptyEl) emptyEl.hidden = !(isFiltered && visibleCount === 0);

      if (statusEl) {
        if (isFiltered) {
          const activeChip = tagChips.find((chip) => chip.dataset.tag === activeTag);
          const tagLabel = activeChip?.dataset.tagLabel || activeTag;
          const parts = [];
          if (activeTag) parts.push(`#${tagLabel}`);
          if (query) parts.push(`“${rawQuery.trim()}”`);
          statusEl.textContent = `筛选 ${parts.join(' · ')}：共 ${visibleCount} 篇文章`;
          statusEl.hidden = false;
        } else {
          statusEl.hidden = true;
          statusEl.textContent = '';
        }
      }

      if (updateHistory) syncUrl(rawQuery.trim());
    }

    searchInput.addEventListener('input', () => applyFilter(true));

    if (clearBtn) {
      clearBtn.addEventListener('click', () => {
        searchInput.value = '';
        applyFilter(true);
        searchInput.focus();
      });
    }

    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        searchInput.value = '';
        activeTag = '';
        applyFilter(true);
        searchInput.focus();
      });
    }

    tagChips.forEach((chip) => {
      chip.addEventListener('click', () => {
        const clicked = chip.dataset.tag || '';
        activeTag = activeTag === clicked ? '' : clicked;
        applyFilter(true);
      });
    });

    document.addEventListener('keydown', (event) => {
      if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const active = document.activeElement;
        const isEditable = active && (
          active.tagName === 'INPUT'
          || active.tagName === 'TEXTAREA'
          || active.tagName === 'SELECT'
          || active.isContentEditable
        );
        if (!isEditable) {
          event.preventDefault();
          searchInput.focus();
          searchInput.select();
        }
      } else if (event.key === 'Escape' && document.activeElement === searchInput) {
        if (searchInput.value || activeTag) {
          searchInput.value = '';
          activeTag = '';
          applyFilter(true);
        } else {
          searchInput.blur();
        }
      }
    });

    applyFilter(false);
  }

  function initPostTocSpy() {
    const rail = document.querySelector('.post-toc-rail');
    if (!rail) return;

    const links = [...rail.querySelectorAll('a[href^="#"]')];
    const items = links
      .map((link) => {
        const rawHash = link.getAttribute('href') || '';
        const id = decodeURIComponent(rawHash.slice(1));
        const heading = id ? document.getElementById(id) : null;
        return heading ? { id, link, heading } : null;
      })
      .filter(Boolean);
    if (items.length === 0) return;

    const setActive = (activeId) => {
      items.forEach(({ id, link }) => {
        const matched = id === activeId;
        link.classList.toggle('is-active', matched);
        if (matched) link.setAttribute('aria-current', 'location');
        else link.removeAttribute('aria-current');
      });
    };

    const initialHash = global.location.hash
      ? decodeURIComponent(global.location.hash.slice(1))
      : '';
    const initialItem = items.find((item) => item.id === initialHash) || items[0];
    setActive(initialItem.id);

    items.forEach(({ id, link }) => {
      link.addEventListener('click', () => setActive(id));
    });

    if (typeof IntersectionObserver !== 'function') return;

    const visibleIds = new Set();
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) visibleIds.add(entry.target.id);
        else visibleIds.delete(entry.target.id);
      });

      const topmost = items.find((item) => visibleIds.has(item.id));
      if (topmost) {
        setActive(topmost.id);
        return;
      }

      let lastAbove = items[0];
      for (const item of items) {
        if (item.heading.getBoundingClientRect().top <= 100) {
          lastAbove = item;
        } else {
          break;
        }
      }
      setActive(lastAbove.id);
    }, { rootMargin: '-72px 0px -70% 0px' });

    items.forEach(({ heading }) => observer.observe(heading));
  }

  function initSmoothAnchorLinks() {
    document.addEventListener('click', (event) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

      const anchor = event.target?.closest?.('a[href^="#"]');
      if (!anchor) return;

      const rawHref = anchor.getAttribute('href') || '';
      if (!rawHref || rawHref === '#') return;

      let targetId = '';
      try {
        targetId = decodeURIComponent(rawHref.slice(1));
      } catch (_error) {
        return;
      }

      const target = document.getElementById(targetId) || (targetId === 'top' ? document.body : null);
      if (!target) return;

      event.preventDefault();
      const reducedMotion = Boolean(global.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
      const behavior = reducedMotion ? 'auto' : 'smooth';

      if (targetId === 'top' && !document.getElementById('top')) {
        global.scrollTo({ top: 0, behavior });
      } else {
        target.scrollIntoView({ behavior, block: 'start' });
      }

      if (targetId !== 'top' && global.history?.pushState) {
        global.history.pushState(null, '', rawHref);
      }
    });
  }

  /* 跨页过渡：首页点进文章时，被点击的列表标题与文章页大标题衔接 */
  function initTitleMorph() {
    if (document.body?.dataset.page !== 'home') return;

    const clearNames = () => {
      document.querySelectorAll('.entry-title').forEach((title) => {
        title.style.viewTransitionName = '';
      });
    };

    global.addEventListener('pageswap', (event) => {
      const destination = event.activation?.entry?.url;
      if (!event.viewTransition || !destination) return;
      clearNames();
      const target = new URL(destination, global.location.href);
      const link = [...document.querySelectorAll('a.entry-link')]
        .find((anchor) => new URL(anchor.href, global.location.href).pathname === target.pathname);
      const title = link?.querySelector('.entry-title');
      if (title) title.style.viewTransitionName = 'post-title';
    });

    global.addEventListener('pageshow', clearNames);
  }

  initHomeFilter();
  initPostTocSpy();
  initSmoothAnchorLinks();
  initTitleMorph();
})(window);
