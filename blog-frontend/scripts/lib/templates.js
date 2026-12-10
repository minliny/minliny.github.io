'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { escapeHtml, escapeXml, absoluteUrl } = require('./utils');
const { FAVICON_VERSION } = require('./assets');
const { safeContentUrl, estimateReadingMinutes, renderMarkdown } = require('./markdown');
const { resolveMediaDimensions } = require('./assets');

function writeFile(outputDir, relativePath, content) {
  const targetPath = path.join(outputDir, relativePath);
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, content.endsWith('\n') ? content : `${content}\n`, 'utf8');
}

function formatDisplayDate(date) {
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${date}T00:00:00.000Z`));
}

function resolveGroupLabel(groupKey, config) {
  const match = (config?.content?.groups || []).find((group) => group.key === groupKey);
  return match ? match.label : groupKey;
}

function resolveAbsoluteCover(cover, siteUrl) {
  if (!cover?.src) return null;
  if (/^https?:\/\//i.test(cover.src)) return cover.src;
  if (!siteUrl) return null;
  return absoluteUrl(siteUrl, cover.src.replace(/^(?:\.\.\/)+/, ''));
}

// Google Fonts 官方中国大陆域名（有 ICP 备案，海内外均可访问）。
// display=fallback：先等 100ms；3 秒内到达就换上思源宋体，超过 3 秒则保持后备字体，避免读到一半整页换字体。
const FONT_CSS_HOST = 'https://fonts.googleapis.cn';
const FONT_FILE_HOST = 'https://fonts.gstatic.cn';
const FONT_CSS_URL = `${FONT_CSS_HOST}/css2?family=Noto+Serif+SC:wght@400;600&family=Fragment+Mono&display=fallback`;

function buildHead({ config, title, description, canonical, rootPrefix, assetVersion, type = 'website', cover = null }) {
  const site = config.site;
  const canonicalMarkup = canonical ? `<link rel="canonical" href="${escapeHtml(canonical)}">` : '';
  const ogUrlMarkup = canonical ? `<meta property="og:url" content="${escapeHtml(canonical)}">` : '';
  const ogImageMarkup = cover && /^https?:\/\//i.test(cover)
    ? `<meta property="og:image" content="${escapeHtml(cover)}">`
    : '';
  return `<!DOCTYPE html>
<html lang="${escapeHtml(site.language)}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="description" content="${escapeHtml(description)}">
  <meta name="color-scheme" content="light dark">
  <meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self' ${FONT_CSS_HOST}; font-src ${FONT_FILE_HOST}; img-src 'self' https: data:; connect-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'; upgrade-insecure-requests">
  <meta property="og:type" content="${escapeHtml(type)}">
  <meta property="og:site_name" content="${escapeHtml(site.title)}">
  <meta property="og:title" content="${escapeHtml(title)}">
  <meta property="og:description" content="${escapeHtml(description)}">
  ${ogUrlMarkup}
  ${ogImageMarkup}
  ${canonicalMarkup}
  <link rel="alternate" type="application/rss+xml" title="${escapeHtml(site.title)} RSS" href="${rootPrefix}feed.xml">
  <link rel="icon" type="image/svg+xml" href="${rootPrefix}favicon.svg?v=${FAVICON_VERSION}">
  <title>${escapeHtml(title)}</title>
  <link rel="preconnect" href="${FONT_CSS_HOST}">
  <link rel="preconnect" href="${FONT_FILE_HOST}" crossorigin>
  <link id="font-stylesheet" href="${FONT_CSS_URL}" rel="stylesheet" media="print">
  <noscript><link href="${FONT_CSS_URL}" rel="stylesheet"></noscript>
  <script src="${rootPrefix}theme.js?v=${assetVersion}"></script>
  <link rel="stylesheet" href="${rootPrefix}style.css?v=${assetVersion}">
  <script defer blocking="render" src="${rootPrefix}runtime/app.js?v=${assetVersion}"></script>
</head>`;
}

function homeHeader(config, rootPrefix, groupNavHtml = '') {
  const bioText = config.site.tagline || config.site.description || '';
  return `<header class="site-header" id="top">
    <div class="site-header-top">
      <h1 class="site-brand"><a class="logo" href="${rootPrefix}index.html">${escapeHtml(config.site.title)}</a></h1>
      <nav class="site-nav" aria-label="主导航">
        <a href="${rootPrefix}index.html" aria-current="page">文章</a>
        <a href="${rootPrefix}about.html">关于</a>
        <a href="${rootPrefix}feed.xml">RSS</a>
      </nav>
    </div>
    <p class="bio">${escapeHtml(bioText)}</p>
    ${groupNavHtml}
  </header>
  <hr class="divider">`;
}

function subpageNav(config, rootPrefix) {
  return `<header class="subpage-nav" id="top">
    <a class="post-back" href="${rootPrefix}index.html">← 返回文章列表</a>
    <a class="subpage-brand" href="${rootPrefix}index.html">${escapeHtml(config.site.title)}</a>
  </header>`;
}

function footer(config, rootPrefix, currentPage = '') {
  const homeLink = currentPage === 'home'
    ? ''
    : `<a href="${rootPrefix}index.html">首页</a>`;
  const aboutAttributes = currentPage === 'about' ? ' aria-current="page"' : '';
  // 左侧是站点署名（信息），右侧是链接（操作），两种作用分处两端，不再用小标题区分
  const tagline = config.site.tagline ? ` · ${escapeHtml(config.site.tagline)}` : '';
  return `<footer class="footer">
    <p class="footer-meta"><svg class="footer-mark" viewBox="0 0 32 32" aria-hidden="true" focusable="false"><rect class="footer-mark-bg" x="0.75" y="0.75" width="30.5" height="30.5" rx="6"/><path class="footer-mark-culm" d="M18.2 27C17.8 22.8 18 20.5 18.2 19.6M18.4 17.5C18.6 14 18.8 11.4 19 9.8M19.2 7.6C19.5 5.4 19.8 4 20.1 2.8"/><path class="footer-mark-branch" d="M18.3 18.5 12.2 14.8M19.1 8.8 13.6 6.2M18.9 13.4 23.8 10.6"/><path class="footer-mark-leaf" d="M12.2 14.8C10 13.6 7.5 14 5.5 15.8C8 16.4 10.4 16 12.2 14.8Z"/><path class="footer-mark-leaf" d="M13.6 6.2C11.4 5 9 5.3 7.2 7C9.6 7.6 11.8 7.3 13.6 6.2Z"/><path class="footer-mark-leaf" d="M23.8 10.6C25.8 9.2 27.6 9.5 28.8 11.2C26.8 11.8 25.1 11.5 23.8 10.6Z"/></svg><span>${escapeHtml(config.site.title)}${tagline}</span></p>
    <nav class="links-connect" aria-label="页脚链接">
      ${homeLink}
      <a href="${rootPrefix}feed.xml">RSS 订阅</a>
      <!--email_off--><a href="mailto:${escapeHtml(config.site.email)}">邮箱</a><!--/email_off-->
      <a href="${rootPrefix}about.html"${aboutAttributes}>关于</a>
    </nav>
  </footer>`;
}

function resolveCover(article, contentDir, rootPrefix, referencedMedia, dimensionCache) {
  if (!article.cover) return null;
  const src = safeContentUrl(article.cover.src, {
    contentDir,
    rootPrefix,
    referencedMedia,
    kind: 'image',
  });
  if (!src) return null;
  const dims = resolveMediaDimensions(article.cover.src, contentDir, dimensionCache);
  return { src, alt: article.cover.alt, width: dims?.width || null, height: dims?.height || null };
}

function renderCoverImage(cover) {
  if (!cover) return '';
  const sizeAttributes = cover.width && cover.height
    ? ` width="${cover.width}" height="${cover.height}"`
    : '';
  return `<img class="post-cover" src="${escapeHtml(cover.src)}" alt="${escapeHtml(cover.alt)}"${sizeAttributes} loading="eager" fetchpriority="high" decoding="async">`;
}

function renderTocItems(headings) {
  return headings
    .map((heading) => `<li class="post-toc-item post-toc-level-${heading.level}"><a href="#${escapeHtml(heading.id)}">${escapeHtml(heading.text)}</a></li>`)
    .join('\n      ');
}

function renderPostToc(headings) {
  if (!headings || headings.length < 3) return '';
  return `<details class="post-toc">
    <summary class="post-toc-title">目录（${headings.length} 节）</summary>
    <ol class="post-toc-list">
      ${renderTocItems(headings)}
    </ol>
  </details>`;
}

function renderPostTocRail(headings) {
  if (!headings || headings.length < 3) return '';
  return `<aside class="post-toc-rail" aria-label="文章目录">
    <div class="post-toc-rail-title">目录（${headings.length} 节）</div>
    <ol class="post-toc-rail-list">
      ${renderTocItems(headings)}
    </ol>
  </aside>`;
}

function renderPostPager(prevArticle, nextArticle, rootPrefix) {
  const neighborLinks = (prevArticle || nextArticle)
    ? `<div class="post-pager-neighbors">
        ${prevArticle
          ? `<a class="post-pager-card post-pager-prev" href="../${escapeHtml(prevArticle.slug)}/"><span class="post-pager-dir">← 较新一篇</span><span class="post-pager-name">${escapeHtml(prevArticle.title)}</span></a>`
          : ''}
        ${nextArticle
          ? `<a class="post-pager-card post-pager-next" href="../${escapeHtml(nextArticle.slug)}/"><span class="post-pager-dir">较早一篇 →</span><span class="post-pager-name">${escapeHtml(nextArticle.title)}</span></a>`
          : ''}
      </div>`
    : '';
  return `<nav class="post-pager" aria-label="文章导航">
    ${neighborLinks}
    <div class="post-pager-actions">
      <a href="#top">↑ 回到顶部</a>
    </div>
  </nav>`;
}

// 文章较少时，分组跳转与标签行几乎都只对应一篇文章，只会让首页头部变挤。
const COMPACT_HOME_MAX_POSTS = 4;

function isCompactHome(posts, config) {
  const threshold = Number.isInteger(config?.content?.compactHomeMaxPosts)
    ? config.content.compactHomeMaxPosts
    : COMPACT_HOME_MAX_POSTS;
  return posts.length <= threshold;
}

function renderFilterBar(posts, language, { showTags = true } = {}) {
  if (posts.length === 0) return { filterBarHtml: '', filterEmptyHtml: '' };

  const tagCounts = new Map();
  posts.forEach((article) => {
    (article.tags || []).forEach((tag) => {
      const clean = String(tag || '').trim();
      if (!clean) return;
      const key = clean.toLowerCase();
      const existing = tagCounts.get(key);
      if (existing) existing.count += 1;
      else tagCounts.set(key, { key, label: clean, count: 1 });
    });
  });

  const sortedTags = [...tagCounts.values()].sort(
    (left, right) => (right.count - left.count) || left.label.localeCompare(right.label, language)
  );
  const tagChipsHtml = showTags && sortedTags.length > 0
    ? `<div class="tag-filter-bar" role="group" aria-label="按标签筛选">${sortedTags.map((tag) => `<button type="button" class="tag-chip" data-tag="${escapeHtml(tag.key)}" data-tag-label="${escapeHtml(tag.label)}" aria-pressed="false">#${escapeHtml(tag.label)} <span class="tag-chip-count">${tag.count}</span></button>`).join('')}</div>`
    : '';

  const filterBarHtml = `<div class="filter-bar" aria-label="筛选文章">
      <div class="post-search-wrap">
        <input type="search" id="post-search" class="post-search-input" placeholder="搜索文章标题、摘要或标签…" aria-label="搜索文章" autocomplete="off">
        <button type="button" id="post-search-clear" class="post-search-clear" aria-label="清空搜索" hidden>×</button>
      </div>
      ${tagChipsHtml}
      <div class="filter-status" id="filter-status" aria-live="polite" hidden></div>
    </div>`;

  const filterEmptyHtml = `<div class="filter-empty" id="filter-empty" hidden>
      <p>没有找到匹配的文章。</p>
      <button type="button" class="filter-reset-btn" id="filter-reset">显示全部文章</button>
    </div>`;

  return { filterBarHtml, filterEmptyHtml };
}

function buildIndex({ articles, config, siteUrl, outputDir, assetVersion }) {
  const posts = articles.filter((article) => article.slug !== config.content.aboutSlug);
  const configuredGroups = config.content.groups || [];
  const configuredKeys = new Set(configuredGroups.map((group) => group.key));
  const discoveredGroups = [...new Set(posts.map((article) => article.group))]
    .filter((group) => group && !configuredKeys.has(group))
    .sort((left, right) => left.localeCompare(right, config.site.language));
  const groups = [
    ...configuredGroups,
    ...discoveredGroups.map((group) => ({ key: group, label: group })),
  ];
  const activeGroups = groups
    .map((group) => ({
      ...group,
      items: posts.filter((article) => article.group === group.key),
    }))
    .filter((group) => group.items.length > 0);

  const compactHome = isCompactHome(posts, config);
  const groupNavHtml = !compactHome && activeGroups.length > 1
    ? `<nav class="group-nav" aria-label="文章分类">${activeGroups.map((group, index) => `<a href="#group-${index + 1}" data-group-target="group-${index + 1}">${escapeHtml(group.label)} <span class="group-count">${group.items.length}</span></a>`).join('')}</nav>`
    : '';

  const sections = activeGroups.map((group, index) => {
    return `<section class="post-group" id="group-${index + 1}">
      <h2 class="group-title">${escapeHtml(group.label)}</h2>
      <ul class="group-list">
        ${group.items.map((article) => `<li class="entry" data-title="${escapeHtml(article.title.toLowerCase())}" data-excerpt="${escapeHtml((article.excerpt || '').toLowerCase())}" data-tags="${escapeHtml(article.tags.map((tag) => tag.toLowerCase()).join(','))}" data-group="${escapeHtml(group.label.toLowerCase())}">
          <a class="entry-link" href="posts/${escapeHtml(article.slug)}/">
            <h3 class="entry-title">${escapeHtml(article.title)}</h3>
            <div class="entry-meta-row">
              <time class="entry-meta" datetime="${article.date}">${escapeHtml(formatDisplayDate(article.date))}</time>
              ${article.tags.length ? `<span class="entry-tags">${article.tags.slice(0, 3).map((tag) => `#${escapeHtml(tag)}`).join(' ')}</span>` : ''}
            </div>
            ${article.excerpt ? `<p class="entry-excerpt">${escapeHtml(article.excerpt)}</p>` : ''}
          </a>
        </li>`).join('\n')}
      </ul>
    </section>`;
  }).join('\n');

  const { filterBarHtml, filterEmptyHtml } = renderFilterBar(posts, config.site.language, { showTags: !compactHome });
  const content = sections || '<p class="empty-state">还没有发布文章。</p>';
  const head = buildHead({
    config,
    title: `${config.site.title} · ${config.site.tagline}`,
    description: config.site.description,
    canonical: absoluteUrl(siteUrl),
    rootPrefix: '',
    assetVersion,
  });
  writeFile(outputDir, 'index.html', `${head}
<body data-page="home">
  <a class="skip-link" href="#main-content">跳到正文</a>
  <div class="page">
    ${homeHeader(config, '', groupNavHtml)}
    <main id="main-content">
      ${filterBarHtml}
      <div class="entries grouped-entries" aria-label="文章列表">${content}</div>
      ${filterEmptyHtml}
    </main>
    ${footer(config, '', 'home')}
  </div>
</body>
</html>`);
}

function buildArticlePage({ article, prevArticle = null, nextArticle = null, config, contentDir, siteUrl, outputDir, assetVersion, referencedMedia, dimensionCache }) {
  const rootPrefix = '../../';
  const cover = resolveCover(article, contentDir, rootPrefix, referencedMedia, dimensionCache);
  const { html: rendered, headings } = renderMarkdown(article, contentDir, rootPrefix, referencedMedia, dimensionCache);
  const readingMinutes = estimateReadingMinutes(article.body);
  const groupLabel = resolveGroupLabel(article.group, config);
  // 标签是「去看相关文章」的导航，放在文末读完时出现，不与日期等信息混排
  const tagsMarkup = article.tags.length
    ? `<nav class="post-tags" aria-label="文章标签"><span class="post-tags-label">标签</span>${article.tags.map((tag) => `<a class="post-tag-link" href="${rootPrefix}index.html?tag=${encodeURIComponent(tag)}">#${escapeHtml(tag)}</a>`).join('')}</nav>`
    : '';
  const canonical = absoluteUrl(siteUrl, `posts/${article.slug}/`);
  const absoluteCover = resolveAbsoluteCover(cover, siteUrl);
  const head = buildHead({
    config,
    title: `${article.title} · ${config.site.title}`,
    description: article.excerpt,
    canonical,
    rootPrefix,
    assetVersion,
    type: 'article',
    cover: absoluteCover,
  });
  const hasToc = Boolean(headings && headings.length >= 3);
  const tocRailHtml = renderPostTocRail(headings);
  writeFile(outputDir, `posts/${article.slug}/index.html`, `${head}
<body data-page="post"${hasToc ? ' data-has-toc="true"' : ''}>
  <a class="skip-link" href="#main-content">跳到正文</a>
  <div class="reading-progress" aria-hidden="true"></div>
  <div class="page">
    ${subpageNav(config, rootPrefix)}
    <main id="main-content">
      <div class="post-layout${hasToc ? ' has-toc' : ''}">
        ${tocRailHtml}
        <article>
          <div class="post-shell">
            <p class="post-kicker">${escapeHtml(groupLabel)}</p>
            <h1 class="post-title">${escapeHtml(article.title)}</h1>
            <div class="post-meta-bar">
              <time class="post-meta" datetime="${article.date}">${escapeHtml(formatDisplayDate(article.date))}</time>
              <span class="post-reading-time">约 ${readingMinutes} 分钟阅读</span>
            </div>
            ${renderCoverImage(cover)}
            ${renderPostToc(headings)}
            <div class="post-content">${rendered}</div>
            ${tagsMarkup}
            ${renderPostPager(prevArticle, nextArticle, rootPrefix)}
          </div>
        </article>
      </div>
    </main>
    ${footer(config, rootPrefix, 'post')}
  </div>
</body>
</html>`);
}

function buildAboutPage({ article, config, contentDir, siteUrl, outputDir, assetVersion, referencedMedia, dimensionCache }) {
  const { html: rendered } = renderMarkdown(article, contentDir, '', referencedMedia, dimensionCache);
  const cover = resolveCover(article, contentDir, '', referencedMedia, dimensionCache);
  const head = buildHead({
    config,
    title: `${article.title} · ${config.site.title}`,
    description: article.excerpt,
    canonical: absoluteUrl(siteUrl, 'about.html'),
    rootPrefix: '',
    assetVersion,
    cover: resolveAbsoluteCover(cover, siteUrl),
  });
  writeFile(outputDir, 'about.html', `${head}
<body data-page="about">
  <a class="skip-link" href="#main-content">跳到正文</a>
  <div class="page">
    ${subpageNav(config, '')}
    <main id="main-content">
      <article>
        <div class="post-shell about-content">
          <h1 class="post-title">${escapeHtml(article.title)}</h1>
          ${renderCoverImage(cover)}
          <div class="post-content">${rendered}</div>
        </div>
      </article>
    </main>
    ${footer(config, '', 'about')}
  </div>
</body>
</html>`);
}

function buildAliasPage({ alias, article, config, siteUrl, outputDir, assetVersion }) {
  const rootPrefix = '../../';
  const target = `../${article.slug}/`;
  const canonical = absoluteUrl(siteUrl, `posts/${article.slug}/`);
  const head = buildHead({
    config,
    title: `${article.title} · ${config.site.title}`,
    description: `此文章已迁移到 ${article.title}`,
    canonical,
    rootPrefix,
    assetVersion,
  }).replace('</head>', `  <meta http-equiv="refresh" content="0; url=${escapeHtml(target)}">\n</head>`);
  writeFile(outputDir, `posts/${alias}/index.html`, `${head}
<body data-page="redirect">
  <div class="page"><main id="main-content"><div class="post-shell">
    <h1 class="post-title">文章地址已更新</h1>
    <div class="post-content"><p><a href="${escapeHtml(target)}">前往《${escapeHtml(article.title)}》</a></p></div>
  </div></main></div>
</body>
</html>`);
}

function buildLegacyPage({ config, outputDir, assetVersion }) {
  const head = buildHead({
    config,
    title: `文章跳转 · ${config.site.title}`,
    description: '正在跳转到文章的新地址。',
    canonical: '',
    rootPrefix: '',
    assetVersion,
  }).replace('</head>', `  <script defer src="runtime/legacy.js?v=${assetVersion}"></script>\n</head>`);
  writeFile(outputDir, 'post.html', `${head}
<body data-page="legacy" data-site-title="${escapeHtml(config.site.title)}">
  <a class="skip-link" href="#main-content">跳到正文</a>
  <div class="page"><main id="main-content"><div class="post-shell">
    <h1 class="post-title" id="legacy-title">正在查找文章…</h1>
    <div class="post-content" id="legacy-message"><p>旧链接仍然有效，页面会自动跳转。</p><noscript><p>请启用 JavaScript，或从<a href="index.html">首页</a>打开文章。</p></noscript></div>
  </div></main></div>
</body>
</html>`);
}

function buildNotFoundPage({ config, siteUrl, outputDir, assetVersion }) {
  const head = buildHead({
    config,
    title: `页面不存在 · ${config.site.title}`,
    description: '页面不存在，或者链接已经失效。',
    canonical: absoluteUrl(siteUrl, '404.html'),
    rootPrefix: '',
    assetVersion,
  });
  writeFile(outputDir, '404.html', `${head}
<body data-page="not-found">
  <a class="skip-link" href="#main-content">跳到正文</a>
  <div class="page">${subpageNav(config, '')}<main id="main-content"><div class="post-shell">
    <h1 class="post-title">页面不存在</h1>
    <div class="post-content"><p>这篇文章不存在，或者链接已经失效。</p><p><a href="index.html">返回首页</a></p></div>
  </div></main>${footer(config, '', 'not-found')}</div>
</body>
</html>`);
}

function buildFeeds({ articles, config, siteUrl, outputDir }) {
  const posts = articles.filter((article) => article.slug !== config.content.aboutSlug);
  const homeUrl = absoluteUrl(siteUrl) || './';
  const latest = posts.slice(0, 20);
  const rss = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0">',
    '  <channel>',
    `    <title>${escapeXml(config.site.title)}</title>`,
    `    <link>${escapeXml(homeUrl)}</link>`,
    `    <description>${escapeXml(config.site.description)}</description>`,
    `    <language>${escapeXml(config.site.language)}</language>`,
    `    <lastBuildDate>${new Date(`${latest[0]?.date || '1970-01-01'}T00:00:00.000Z`).toUTCString()}</lastBuildDate>`,
    ...latest.flatMap((article) => {
      const link = absoluteUrl(siteUrl, `posts/${article.slug}/`) || `posts/${article.slug}/`;
      return [
        '    <item>',
        `      <title>${escapeXml(article.title)}</title>`,
        `      <link>${escapeXml(link)}</link>`,
        `      <guid>${escapeXml(link)}</guid>`,
        `      <pubDate>${new Date(`${article.date}T00:00:00.000Z`).toUTCString()}</pubDate>`,
        `      <description>${escapeXml(article.excerpt)}</description>`,
        '    </item>',
      ];
    }),
    '  </channel>',
    '</rss>',
  ].join('\n');
  writeFile(outputDir, 'feed.xml', rss);

  const sitemapRoutes = ['', 'about.html', ...posts.map((article) => `posts/${article.slug}/`)];
  const sitemap = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...sitemapRoutes.map((route) => `  <url><loc>${escapeXml(absoluteUrl(siteUrl, route) || route || './')}</loc></url>`),
    '</urlset>',
  ].join('\n');
  writeFile(outputDir, 'sitemap.xml', sitemap);

  const robots = [
    'User-agent: *',
    'Allow: /',
    '',
    `Sitemap: ${absoluteUrl(siteUrl, 'sitemap.xml') || 'sitemap.xml'}`,
  ].join('\n');
  writeFile(outputDir, 'robots.txt', robots);
}

module.exports = {
  writeFile,
  formatDisplayDate,
  resolveGroupLabel,
  resolveAbsoluteCover,
  buildHead,
  homeHeader,
  subpageNav,
  footer,
  renderCoverImage,
  renderPostToc,
  renderPostTocRail,
  renderPostPager,
  buildIndex,
  buildArticlePage,
  buildAboutPage,
  buildAliasPage,
  buildLegacyPage,
  buildNotFoundPage,
  buildFeeds,
};
