const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const ROOT_DIR = path.resolve(__dirname, '..');
const BUILD_SCRIPT = path.join(ROOT_DIR, 'scripts', 'build-site.js');
const VALIDATE_SCRIPT = path.join(ROOT_DIR, 'scripts', 'validate-dist.js');

test('build sanitizes article HTML and keeps the publishing boundary clean', (t) => {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mozhu-build-test-'));
  t.after(() => fs.rmSync(temporaryRoot, { recursive: true, force: true }));
  const contentDir = path.join(temporaryRoot, 'content');
  const outputDir = path.join(temporaryRoot, 'dist');
  fs.cpSync(path.join(ROOT_DIR, 'content', 'fixtures'), contentDir, { recursive: true });
  fs.writeFileSync(path.join(contentDir, 'posts', 'unsafe-html.md'), `---
notionId: fixture-unsafe-html
title: Unsafe HTML test
date: 2026-04-27
updatedAt: 2026-04-27T00:00:00.000Z
excerpt: Security regression fixture
group: tech
tags: []
cover: ""
aliases: []
---

<script>alert('xss')</script>

[unsafe](javascript:alert(1))

![unsafe](data:image/svg+xml,<svg onload=alert(1)>)
`, 'utf8');

  const build = spawnSync(process.execPath, [BUILD_SCRIPT, '--content', contentDir, '--output', outputDir], {
    cwd: ROOT_DIR,
    encoding: 'utf8',
  });
  assert.equal(build.status, 0, build.stderr || build.stdout);
  const article = fs.readFileSync(path.join(outputDir, 'posts', 'unsafe-html', 'index.html'), 'utf8');
  const content = article.match(/<div class="post-content">([\s\S]*?)<\/div>/)?.[1] || '';
  assert.doesNotMatch(content, /<script/i);
  assert.doesNotMatch(content, /javascript:/i);
  assert.doesNotMatch(content, /onload=/i);
  assert.doesNotMatch(article, /node_modules|package-lock\.json|\.env/);
});

test('SITE_URL is consistent across discovery metadata and output validation', (t) => {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mozhu-site-url-test-'));
  t.after(() => fs.rmSync(temporaryRoot, { recursive: true, force: true }));
  const contentDir = path.join(ROOT_DIR, 'content', 'fixtures');
  const outputDir = path.join(temporaryRoot, 'dist');
  const siteUrl = 'https://canonical.example.test/blog';

  const build = spawnSync(process.execPath, [
    BUILD_SCRIPT,
    '--content', contentDir,
    '--output', outputDir,
    '--site-url', siteUrl,
  ], {
    cwd: ROOT_DIR,
    encoding: 'utf8',
  });
  assert.equal(build.status, 0, build.stderr || build.stdout);

  const home = fs.readFileSync(path.join(outputDir, 'index.html'), 'utf8');
  const article = fs.readFileSync(path.join(outputDir, 'posts', 'hello-world', 'index.html'), 'utf8');
  const feed = fs.readFileSync(path.join(outputDir, 'feed.xml'), 'utf8');
  const sitemap = fs.readFileSync(path.join(outputDir, 'sitemap.xml'), 'utf8');
  const robots = fs.readFileSync(path.join(outputDir, 'robots.txt'), 'utf8');
  const manifest = JSON.parse(fs.readFileSync(path.join(outputDir, 'content-manifest.json'), 'utf8'));

  assert.match(home, /<link rel="canonical" href="https:\/\/canonical\.example\.test\/blog\/">/);
  assert.match(home, /<meta property="og:url" content="https:\/\/canonical\.example\.test\/blog\/">/);
  assert.match(article, /<link rel="canonical" href="https:\/\/canonical\.example\.test\/blog\/posts\/hello-world\/">/);
  assert.match(article, /<meta property="og:url" content="https:\/\/canonical\.example\.test\/blog\/posts\/hello-world\/">/);
  assert.match(article, /<!--email_off--><a href="mailto:wsf430mike@gmail\.com">邮箱<\/a><!--\/email_off-->/);
  assert.match(feed, /<link>https:\/\/canonical\.example\.test\/blog\/<\/link>/);
  assert.match(feed, /<guid>https:\/\/canonical\.example\.test\/blog\/posts\/hello-world\/<\/guid>/);
  assert.match(sitemap, /<loc>https:\/\/canonical\.example\.test\/blog\/posts\/hello-world\/<\/loc>/);
  assert.match(robots, /Sitemap: https:\/\/canonical\.example\.test\/blog\/sitemap\.xml/);
  assert.equal(manifest.siteUrl, siteUrl);

  const validation = spawnSync(process.execPath, [VALIDATE_SCRIPT, '--output', outputDir], {
    cwd: ROOT_DIR,
    env: { ...process.env, SITE_URL: siteUrl },
    encoding: 'utf8',
  });
  assert.equal(validation.status, 0, validation.stderr || validation.stdout);

  const mismatch = spawnSync(process.execPath, [VALIDATE_SCRIPT, '--output', outputDir], {
    cwd: ROOT_DIR,
    env: { ...process.env, SITE_URL: 'https://wrong.example.test' },
    encoding: 'utf8',
  });
  assert.equal(mismatch.status, 1);
  assert.match(`${mismatch.stdout}\n${mismatch.stderr}`, /does not (?:use|match) SITE_URL/);
});

test('build preserves legacy groups and reads a missing group from site.config', (t) => {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mozhu-groups-test-'));
  t.after(() => fs.rmSync(temporaryRoot, { recursive: true, force: true }));
  const contentDir = path.join(temporaryRoot, 'content');
  const outputDir = path.join(temporaryRoot, 'dist');
  fs.cpSync(path.join(ROOT_DIR, 'content', 'fixtures'), contentDir, { recursive: true });
  fs.writeFileSync(path.join(contentDir, 'posts', 'research-note.md'), `---
notionId: fixture-research-note
title: Research note
date: 2026-04-28
updatedAt: 2026-04-28T00:00:00.000Z
excerpt: Dynamic group regression fixture
group: 研究札记
tags: []
cover: ""
aliases: []
---

Research body.
`, 'utf8');
  fs.writeFileSync(path.join(contentDir, 'posts', 'default-note.md'), `---
notionId: fixture-default-note
title: Default note
date: 2026-04-27
updatedAt: 2026-04-27T00:00:00.000Z
excerpt: Default group regression fixture
tags: []
cover: ""
aliases: []
---

Default body.
`, 'utf8');

  const build = spawnSync(process.execPath, [BUILD_SCRIPT, '--content', contentDir, '--output', outputDir], {
    cwd: ROOT_DIR,
    encoding: 'utf8',
  });
  assert.equal(build.status, 0, build.stderr || build.stdout);
  const home = fs.readFileSync(path.join(outputDir, 'index.html'), 'utf8');
  const posts = JSON.parse(fs.readFileSync(path.join(outputDir, 'posts.json'), 'utf8'));
  const config = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'site.config.json'), 'utf8'));
  assert.match(home, /<h2 class="group-title">研究札记<\/h2>/);
  assert.match(home, /href="posts\/research-note\/"/);
  assert.match(home, /href="posts\/default-note\/"/);
  assert.equal(posts.find((post) => post.slug === 'research-note').group, '研究札记');
  assert.equal(posts.find((post) => post.slug === 'default-note').group, config.content.defaultGroup);
});

test('build does not require a specially configured Notion about article', (t) => {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mozhu-about-test-'));
  t.after(() => fs.rmSync(temporaryRoot, { recursive: true, force: true }));
  const contentDir = path.join(temporaryRoot, 'content');
  const outputDir = path.join(temporaryRoot, 'dist');
  fs.cpSync(path.join(ROOT_DIR, 'content', 'fixtures'), contentDir, { recursive: true });
  fs.rmSync(path.join(contentDir, 'posts', 'about.md'));

  const build = spawnSync(process.execPath, [BUILD_SCRIPT, '--content', contentDir, '--output', outputDir], {
    cwd: ROOT_DIR,
    encoding: 'utf8',
  });
  assert.equal(build.status, 0, build.stderr || build.stdout);
  const about = fs.readFileSync(path.join(outputDir, 'about.html'), 'utf8');
  assert.match(about, /<h1 class="post-title">关于 Minliny<\/h1>/);
  assert.match(about, /做有意思的事情/);
});

test('build bundles and minifies assets, boots theme synchronously, and eliminates heavy SVG filters', (t) => {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mozhu-perf-test-'));
  t.after(() => fs.rmSync(temporaryRoot, { recursive: true, force: true }));
  const outputDir = path.join(temporaryRoot, 'dist');

  const build = spawnSync(process.execPath, [
    BUILD_SCRIPT,
    '--content', path.join(ROOT_DIR, 'content', 'fixtures'),
    '--output', outputDir,
  ], {
    cwd: ROOT_DIR,
    encoding: 'utf8',
  });
  assert.equal(build.status, 0, build.stderr || build.stdout);

  const home = fs.readFileSync(path.join(outputDir, 'index.html'), 'utf8');
  const legacy = fs.readFileSync(path.join(outputDir, 'post.html'), 'utf8');
  const config = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'site.config.json'), 'utf8'));

  assert.match(home, new RegExp(`<p class="bio">${config.site.tagline}</p>`));
  assert.match(home, /<link id="font-stylesheet" href="[^"]+" rel="stylesheet" media="print">/);
  assert.doesNotMatch(home, /Noto\+Sans\+SC/);
  assert.match(home, /<script src="theme\.js\?v=[a-f0-9]+"><\/script>/);
  assert.ok(home.indexOf('theme.js') < home.indexOf('style.css'));
  assert.match(home, /<script defer blocking="render" src="runtime\/app\.js\?v=[a-f0-9]+"><\/script>/);
  assert.doesNotMatch(home, /chrome\/background\.js/);
  assert.match(legacy, /<script defer src="runtime\/legacy\.js\?v=[a-f0-9]+"><\/script>/);

  const cssOut = fs.readFileSync(path.join(outputDir, 'style.css'), 'utf8');
  const cssSource = fs.readFileSync(path.join(ROOT_DIR, 'style.css'), 'utf8');
  assert.ok(cssOut.length < cssSource.length, 'minified style.css should be smaller than source');
  assert.doesNotMatch(cssOut, /feTurbulence/);
  assert.doesNotMatch(cssOut, /invert\(1\)\s*hue-rotate/);
  assert.doesNotMatch(cssOut, /data:image\/png;base64,/);

  for (const rel of ['theme.js', 'runtime/app.js', 'runtime/legacy.js']) {
    const code = fs.readFileSync(path.join(outputDir, rel), 'utf8');
    new vm.Script(code, { filename: rel });
  }
  const appOut = fs.readFileSync(path.join(outputDir, 'runtime/app.js'), 'utf8');
  assert.doesNotMatch(appOut, /<animateTransform/);
  assert.doesNotMatch(appOut, /bf-near/);
});

test('build embeds intrinsic dimensions for local media images and fetchpriority for covers', (t) => {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mozhu-media-dims-'));
  t.after(() => fs.rmSync(temporaryRoot, { recursive: true, force: true }));
  const contentDir = path.join(temporaryRoot, 'content');
  const outputDir = path.join(temporaryRoot, 'dist');
  fs.cpSync(path.join(ROOT_DIR, 'content', 'fixtures'), contentDir, { recursive: true });

  // Minimal valid 320x180 PNG header + IHDR + IEND (hashed for content-addressed media)
  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(320, 0);
  ihdrData.writeUInt32BE(180, 4);
  ihdrData[8] = 8;
  ihdrData[9] = 2;
  const pngBuffer = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from([0x00, 0x00, 0x00, 0x0d]),
    Buffer.from('IHDR', 'ascii'),
    ihdrData,
    Buffer.alloc(4),
    Buffer.from([0x00, 0x00, 0x00, 0x00]),
    Buffer.from('IEND', 'ascii'),
    Buffer.alloc(4),
  ]);
  const hash = crypto.createHash('sha256').update(pngBuffer).digest('hex');
  const mediaName = `${hash}.png`;
  fs.mkdirSync(path.join(contentDir, 'media'), { recursive: true });
  fs.writeFileSync(path.join(contentDir, 'media', mediaName), pngBuffer);
  fs.writeFileSync(path.join(contentDir, 'posts', 'media-post.md'), `---
notionId: fixture-media-post
title: Media dimensions test
date: 2026-05-01
updatedAt: 2026-05-01T00:00:00.000Z
excerpt: Image dimensions fixture
group: tech
tags: []
cover: ../media/${mediaName}
aliases: []
---

![Inline picture](../media/${mediaName})
`, 'utf8');

  const build = spawnSync(process.execPath, [BUILD_SCRIPT, '--content', contentDir, '--output', outputDir], {
    cwd: ROOT_DIR,
    encoding: 'utf8',
  });
  assert.equal(build.status, 0, build.stderr || build.stdout);
  const article = fs.readFileSync(path.join(outputDir, 'posts', 'media-post', 'index.html'), 'utf8');
  assert.match(article, /<img class="post-cover"[^>]*width="320" height="180"[^>]*fetchpriority="high"/);
  assert.match(article, /<div class="post-content"><p><img[^>]*width="320" height="180" loading="lazy" decoding="async"\s*\/?><\/p>/);
});

test('build generates accessible navigation, TOC, table wrapper, pager, and two-switch theme UI', (t) => {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mozhu-ux-test-'));
  t.after(() => fs.rmSync(temporaryRoot, { recursive: true, force: true }));
  const contentDir = path.join(temporaryRoot, 'content');
  const outputDir = path.join(temporaryRoot, 'dist');
  fs.cpSync(path.join(ROOT_DIR, 'content', 'fixtures'), contentDir, { recursive: true });
  fs.writeFileSync(path.join(contentDir, 'posts', 'long-guide.md'), `---
notionId: fixture-long-guide
title: Long Guide With Table and TOC
date: 2026-05-02
updatedAt: 2026-05-02T00:00:00.000Z
excerpt: Structured long guide fixture
group: tech
tags:
  - guide
  - ux
cover: ""
aliases: []
---

## First Section

Some introductory prose.

### Nested Subsection

| Key | Value |
| --- | --- |
| A | 1 |

\`\`\`js
console.log('hi');
\`\`\`

## Second Section

Closing notes.

## 关于"有没有用" & '测试'

Quoted heading body.
`, 'utf8');

  const build = spawnSync(process.execPath, [BUILD_SCRIPT, '--content', contentDir, '--output', outputDir], {
    cwd: ROOT_DIR,
    encoding: 'utf8',
  });
  assert.equal(build.status, 0, build.stderr || build.stdout);

  const home = fs.readFileSync(path.join(outputDir, 'index.html'), 'utf8');
  const faviconOut = fs.readFileSync(path.join(outputDir, 'favicon.svg'), 'utf8');
  assert.match(faviconOut, /fill="#f5f0eb" stroke="#d6d3d1"/);
  assert.match(faviconOut, /stroke="#272421"/);
  assert.doesNotMatch(faviconOut, /#c2410c/);
  assert.match(home, /<link rel="icon" type="image\/svg\+xml" href="favicon\.svg\?v=[a-f0-9]{8}">/);
  assert.match(home, /Noto\+Serif\+SC:wght@400;600&/);
  assert.match(home, /href="https:\/\/fonts\.googleapis\.cn\/css2\?[^"]*display=fallback"/);
  assert.match(home, /font-src https:\/\/fonts\.gstatic\.cn;/);
  assert.doesNotMatch(home, /fonts\.googleapis\.com|fonts\.gstatic\.com/);
  assert.match(home, /<h1 class="site-brand"><a class="logo" href="index\.html">Minliny<\/a><\/h1>/);
  assert.match(home, /<nav class="site-nav" aria-label="主导航">/);
  // 文章不多时首页为紧凑头部：不渲染分组跳转与标签行
  assert.doesNotMatch(home, /<nav class="group-nav"/);
  assert.doesNotMatch(home, /class="tag-filter-bar"/);
  assert.match(home, /<a class="entry-link" href="posts\/long-guide\/">/);
  assert.match(home, /<p class="footer-meta"><svg class="footer-mark"[^>]*>[\s\S]*?<\/svg><span>Minliny · /);
  assert.match(home, /<nav class="links-connect" aria-label="页脚链接">/);

  const guide = fs.readFileSync(path.join(outputDir, 'posts', 'long-guide', 'index.html'), 'utf8');
  assert.match(guide, /<link rel="icon" type="image\/svg\+xml" href="\.\.\/\.\.\/favicon\.svg\?v=[a-f0-9]{8}">/);
  assert.match(guide, /<body data-page="post" data-has-toc="true">/);
  assert.match(guide, /<div class="reading-progress" aria-hidden="true"><\/div>/);
  assert.match(guide, /<div class="post-layout has-toc">/);
  assert.match(guide, /<aside class="post-toc-rail" aria-label="文章目录">/);
  assert.match(guide, /<p class="post-kicker">技术<\/p>/);
  assert.match(guide, /<nav class="post-tags" aria-label="文章标签">/);
  assert.match(guide, /<span class="post-reading-time">约 \d+ 分钟阅读<\/span>/);
  assert.match(guide, /<details class="post-toc">/);
  assert.match(guide, /href="#sec-1"/);
  assert.match(guide, /<a href="#sec-4">关于&quot;有没有用&quot; &amp; &#39;测试&#39;<\/a>/);
  assert.doesNotMatch(guide, /&amp;quot;|&amp;amp;|&amp;#39;/);
  assert.match(guide, /<div class="table-wrap"><table>/);
  assert.match(guide, /<div class="code-block" data-lang="js"><button class="copy-btn" type="button" data-default-label="复制" aria-label="复制代码">复制<\/button>/);
  assert.match(guide, /<nav class="post-pager" aria-label="文章导航">/);
  assert.match(guide, /class="post-pager-card post-pager-next"/);
  assert.match(guide, /<a href="#top">↑ 回到顶部<\/a>/);

  const shortPost = fs.readFileSync(path.join(outputDir, 'posts', 'hello-world', 'index.html'), 'utf8');
  assert.match(shortPost, /<body data-page="post">/);
  assert.doesNotMatch(shortPost, /data-has-toc="true"/);
  assert.doesNotMatch(shortPost, /post-toc-rail/);

  const appOut = fs.readFileSync(path.join(outputDir, 'runtime/app.js'), 'utf8');
  const themeOut = fs.readFileSync(path.join(outputDir, 'theme.js'), 'utf8');
  const cssOut = fs.readFileSync(path.join(outputDir, 'style.css'), 'utf8');
  assert.match(appOut, /data-theme-action="tone"/);
  assert.match(appOut, /data-theme-action="ink"/);
  assert.match(appOut, /post-toc-rail/);
  assert.match(appOut, /scrollIntoView/);
  assert.match(appOut, /clearTimeout/);
  assert.match(appOut, /preserveAspectRatio="xMaxYMin meet"/);
  assert.match(appOut, /class="ink-layer/);
  assert.match(appOut, /animationDelay/);
  assert.doesNotMatch(appOut, /feGaussianBlur/);
  assert.doesNotMatch(appOut, /<animateTransform/);
  assert.doesNotMatch(appOut, /offsetWidth/);
  assert.match(themeOut, /prefers-color-scheme:\s*dark/);
  assert.match(cssOut, /--code-bg:/);
  assert.match(cssOut, /--ink-color:/);
  assert.doesNotMatch(cssOut, /backdrop-filter/);
  assert.doesNotMatch(cssOut, /mix-blend-mode/);
  assert.doesNotMatch(cssOut, /600ms/);
  assert.match(cssOut, /html\.theme-switching/);
  assert.match(cssOut, /touch-action:manipulation/);
  assert.match(cssOut, /--syntax-keyword:#9e3b24/);
  assert.match(cssOut, /::selection/);
  assert.match(cssOut, /text-wrap:balance/);
  assert.match(cssOut, /animation-timeline:scroll\(root\)/);
  assert.match(cssOut, /\.code-block pre\{padding:38px 16px 14px/);
  assert.match(cssOut, /bambooSwayNear/);
  assert.doesNotMatch(cssOut, /#5a3010/);
  assert.match(cssOut, /\.table-wrap/);
  assert.match(cssOut, /\.mode-btn-tone/);
  assert.match(cssOut, /scroll-behavior:auto/);
  assert.doesNotMatch(cssOut, /entryFadeIn/);
  assert.match(cssOut, /--content-w:880px/);
  assert.match(cssOut, /--content-w:960px/);
  assert.match(cssOut, /--article-w:840px/);
  assert.match(cssOut, /--article-w:980px/);
  assert.match(cssOut, /mask-image:linear-gradient\(to left/);
  assert.match(cssOut, /html\.theme-booting \*:not\(\.ink-layer\)/);
  assert.doesNotMatch(cssOut, /@view-transition/);
  assert.match(cssOut, /\.post-toc-rail/);
  assert.match(cssOut, /\.post-toc-rail-list\{[^}]*list-style:none/);
  assert.doesNotMatch(cssOut, /bamboo-ring/);
});

test('about page resolves local cover og:image, defaults to local content/about.md, and legacy page avoids hardcoded title', (t) => {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mozhu-about-cover-'));
  t.after(() => fs.rmSync(temporaryRoot, { recursive: true, force: true }));
  const contentDir = path.join(temporaryRoot, 'content');
  const outputDir = path.join(temporaryRoot, 'dist');
  fs.cpSync(path.join(ROOT_DIR, 'content', 'fixtures'), contentDir, { recursive: true });

  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(240, 0);
  ihdrData.writeUInt32BE(120, 4);
  ihdrData[8] = 8;
  ihdrData[9] = 2;
  const pngBuffer = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from([0x00, 0x00, 0x00, 0x0d]),
    Buffer.from('IHDR', 'ascii'),
    ihdrData,
    Buffer.alloc(4),
    Buffer.from([0x00, 0x00, 0x00, 0x00]),
    Buffer.from('IEND', 'ascii'),
    Buffer.alloc(4),
  ]);
  const hash = crypto.createHash('sha256').update(pngBuffer).digest('hex');
  const mediaName = `${hash}.png`;
  fs.mkdirSync(path.join(contentDir, 'media'), { recursive: true });
  fs.writeFileSync(path.join(contentDir, 'media', mediaName), pngBuffer);
  fs.writeFileSync(path.join(contentDir, 'posts', 'about.md'), `---
notionId: fixture-about
title: 关于
date: 2026-04-24
updatedAt: 2026-04-24T00:00:00.000Z
excerpt: 关于页面封面测试
group: notes
tags: []
cover: ../media/${mediaName}
aliases: []
---

带有本地封面的关于页正文。
`, 'utf8');

  const siteUrl = 'https://blog.example.test';
  const build = spawnSync(process.execPath, [BUILD_SCRIPT, '--content', contentDir, '--output', outputDir, '--site-url', siteUrl], {
    cwd: ROOT_DIR,
    encoding: 'utf8',
  });
  assert.equal(build.status, 0, build.stderr || build.stdout);
  const about = fs.readFileSync(path.join(outputDir, 'about.html'), 'utf8');
  assert.match(about, new RegExp(`<meta property="og:image" content="https://blog\\.example\\.test/media/${mediaName}">`));

  const legacyHtml = fs.readFileSync(path.join(outputDir, 'post.html'), 'utf8');
  assert.match(legacyHtml, /data-site-title="Minliny"/);
  const legacyJs = fs.readFileSync(path.join(outputDir, 'runtime', 'legacy.js'), 'utf8');
  assert.doesNotMatch(legacyJs, /文章不存在 · Minliny/);
});

test('groupOverrides assigns groups by notionId or slug while preserving fallback', (t) => {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mozhu-group-override-'));
  t.after(() => fs.rmSync(temporaryRoot, { recursive: true, force: true }));
  const contentDir = path.join(temporaryRoot, 'content');
  const outputDir = path.join(temporaryRoot, 'dist');
  fs.cpSync(path.join(ROOT_DIR, 'content', 'fixtures'), contentDir, { recursive: true });
  fs.writeFileSync(path.join(contentDir, 'posts', 'no-group.md'), `---
notionId: id-override-target
title: Overridden by ID
date: 2026-05-03
updatedAt: 2026-05-03T00:00:00.000Z
excerpt: Override fixture
tags: []
cover: ""
aliases: []
---

Body.
`, 'utf8');

  const config = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'site.config.json'), 'utf8'));
  config.content.groupOverrides = { 'id-override-target': 'life' };
  const tempConfigPath = path.join(temporaryRoot, 'site.config.json');
  fs.writeFileSync(tempConfigPath, JSON.stringify(config, null, 2), 'utf8');

  const build = spawnSync(process.execPath, [BUILD_SCRIPT, '--content', contentDir, '--output', outputDir], {
    cwd: ROOT_DIR,
    env: { ...process.env, SITE_CONFIG_PATH: tempConfigPath },
    encoding: 'utf8',
  });
  assert.equal(build.status, 0, build.stderr || build.stdout);
  const posts = JSON.parse(fs.readFileSync(path.join(outputDir, 'posts.json'), 'utf8'));
  assert.equal(posts.find((post) => post.slug === 'no-group').group, 'life');
});

test('block math renders safely and homepage/post include search and tag filter controls', (t) => {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mozhu-math-filter-'));
  t.after(() => fs.rmSync(temporaryRoot, { recursive: true, force: true }));
  const contentDir = path.join(temporaryRoot, 'content');
  const outputDir = path.join(temporaryRoot, 'dist');
  fs.cpSync(path.join(ROOT_DIR, 'content', 'fixtures'), contentDir, { recursive: true });
  fs.writeFileSync(path.join(contentDir, 'posts', 'math-note.md'), `---
notionId: fixture-math-note
title: Math and Filter Note
date: 2026-05-04
updatedAt: 2026-05-04T00:00:00.000Z
excerpt: Math rendering test
group: tech
tags:
  - math
  - search-demo
cover: ""
aliases: []
---

$$
E = mc^2 <script>alert(1)</script>
$$

\`\`\`markdown
$$
not-a-math-block
$$
\`\`\`
`, 'utf8');

  const build = spawnSync(process.execPath, [BUILD_SCRIPT, '--content', contentDir, '--output', outputDir], {
    cwd: ROOT_DIR,
    encoding: 'utf8',
  });
  assert.equal(build.status, 0, build.stderr || build.stdout);

  const home = fs.readFileSync(path.join(outputDir, 'index.html'), 'utf8');
  assert.match(home, /class="filter-bar"/);
  assert.match(home, /id="post-search"/);
  assert.doesNotMatch(home, /class="tag-chip"/);

  const article = fs.readFileSync(path.join(outputDir, 'posts', 'math-note', 'index.html'), 'utf8');
  assert.match(article, /<figure class="math-block" role="math">/);
  assert.match(article, /E = mc\^2/);
  assert.doesNotMatch(article, /<script>alert/);
  assert.match(article, /<a class="post-tag-link" href="\.\.\/\.\.\/index\.html\?tag=math">#math<\/a>/);
  assert.match(article, /not-a-math-block/);
});

test('mailto links in markdown and local about.md are wrapped with email_off and about changes alter buildHash', (t) => {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mozhu-email-buildhash-'));
  t.after(() => fs.rmSync(temporaryRoot, { recursive: true, force: true }));
  const contentDir = path.join(temporaryRoot, 'content');
  const outOne = path.join(temporaryRoot, 'dist-one');
  const outTwo = path.join(temporaryRoot, 'dist-two');
  fs.cpSync(path.join(ROOT_DIR, 'content', 'fixtures'), contentDir, { recursive: true });
  fs.rmSync(path.join(contentDir, 'posts', 'about.md'));

  const buildOne = spawnSync(process.execPath, [BUILD_SCRIPT, '--content', contentDir, '--output', outOne], {
    cwd: ROOT_DIR,
    encoding: 'utf8',
  });
  assert.equal(buildOne.status, 0, buildOne.stderr || buildOne.stdout);
  const aboutDefault = fs.readFileSync(path.join(outOne, 'about.html'), 'utf8');
  assert.match(aboutDefault, /<!--email_off--><a href="mailto:wsf430mike@gmail\.com">联系邮箱<\/a><!--\/email_off-->/);

  fs.writeFileSync(path.join(contentDir, 'posts', 'about.md'), `---
notionId: fixture-about
title: 关于
date: 2026-04-24
updatedAt: 2026-04-24T00:00:00.000Z
excerpt: 测试邮箱与 buildHash
group: notes
tags: []
cover: ""
aliases: []
---

[发邮件](mailto:test@example.com)
`, 'utf8');

  const buildTwo = spawnSync(process.execPath, [BUILD_SCRIPT, '--content', contentDir, '--output', outTwo], {
    cwd: ROOT_DIR,
    encoding: 'utf8',
  });
  assert.equal(buildTwo.status, 0, buildTwo.stderr || buildTwo.stdout);
  const manifestOne = JSON.parse(fs.readFileSync(path.join(outOne, 'content-manifest.json'), 'utf8'));
  const manifestTwo = JSON.parse(fs.readFileSync(path.join(outTwo, 'content-manifest.json'), 'utf8'));
  assert.notEqual(manifestOne.buildHash, manifestTwo.buildHash);
  const aboutCustom = fs.readFileSync(path.join(outTwo, 'about.html'), 'utf8');
  assert.match(aboutCustom, /<!--email_off--><a href="mailto:test@example\.com">发邮件<\/a><!--\/email_off-->/);
});

test('home header shows group nav and tag chips only once there are enough posts', (t) => {
  const { buildIndex } = require('./lib/templates');
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mozhu-compact-home-'));
  t.after(() => fs.rmSync(temporaryRoot, { recursive: true, force: true }));
  const config = {
    site: { title: 'T', tagline: 'tag', description: 'd', language: 'zh-CN', email: 'a@b.c' },
    content: {
      aboutSlug: 'about',
      groups: [{ key: 'tech', label: '技术' }, { key: 'notes', label: '随笔' }],
    },
  };
  const makePosts = (count) => Array.from({ length: count }, (_, index) => ({
    slug: `post-${index}`,
    title: `Post ${index}`,
    date: '2026-01-01',
    tags: ['math'],
    excerpt: 'e',
    group: index % 2 ? 'notes' : 'tech',
  }));
  const render = (count) => {
    const outputDir = path.join(temporaryRoot, String(count));
    buildIndex({ articles: makePosts(count), config, siteUrl: '', outputDir, assetVersion: 'v' });
    return fs.readFileSync(path.join(outputDir, 'index.html'), 'utf8');
  };

  const compact = render(4);
  assert.doesNotMatch(compact, /class="group-nav"/);
  assert.doesNotMatch(compact, /class="tag-chip"/);
  assert.match(compact, /id="post-search"/);

  const full = render(5);
  assert.match(full, /<nav class="group-nav" aria-label="文章分类">/);
  assert.match(full, /class="tag-chip" data-tag="math"/);
});

test('background mounts synchronously with negative wall-clock animationDelay per ink layer', () => {
  const source = fs.readFileSync(path.join(ROOT_DIR, 'chrome', 'background.js'), 'utf8');
  let rafCalled = false;
  let overlay = null;
  const layerMap = {
    '.ink-far': { style: {} },
    '.ink-mid': { style: {} },
    '.ink-near': { style: {} },
  };
  const fakeWindow = {
    BlogChromeRegistry: {},
    BlogTheme: { getTheme: () => 'day' },
    requestAnimationFrame: () => {
      rafCalled = true;
    },
    addEventListener: () => {},
  };
  const fakeDocument = {
    hidden: false,
    documentElement: { classList: { toggle: () => {} } },
    body: {
      insertAdjacentHTML: (_pos, html) => {
        if (html.includes('id="leaves-overlay"')) {
          overlay = {
            querySelector: (selector) => layerMap[selector] || null,
          };
        }
      },
    },
    getElementById: (id) => (id === 'leaves-overlay' ? overlay : null),
    addEventListener: () => {},
  };

  vm.runInNewContext(source, {
    window: fakeWindow,
    document: fakeDocument,
    Date,
    Object,
  });

  fakeWindow.BlogChromeRegistry.background.mountBackground('day');

  assert.equal(rafCalled, false);
  assert.ok(overlay, 'leaves-overlay should mount synchronously');

  const expectedPeriods = { '.ink-far': 14000, '.ink-mid': 10500, '.ink-near': 8500 };
  for (const [selector, period] of Object.entries(expectedPeriods)) {
    const delayStr = layerMap[selector].style.animationDelay;
    assert.match(delayStr, /^-\d+(\.\d+)?ms$/);
    const delayMs = Number.parseFloat(delayStr);
    assert.ok(delayMs <= 0 && delayMs > -period, `${selector} delay ${delayStr} out of (-${period}, 0]`);
  }
});

test('theme toggle suppresses transitions synchronously, avoids body theme classes, and animates via WAAPI without offsetWidth', () => {
  const vm = require('node:vm');
  const themeSource = fs.readFileSync(path.join(ROOT_DIR, 'theme.js'), 'utf8');
  const navSource = fs.readFileSync(path.join(ROOT_DIR, 'chrome', 'nav.js'), 'utf8');

  function makeClassList(initial = []) {
    const set = new Set(initial);
    return {
      add: (...names) => names.forEach((n) => set.add(n)),
      remove: (...names) => names.forEach((n) => set.delete(n)),
      toggle: (name, force) => {
        if (force === undefined) {
          if (set.has(name)) {
            set.delete(name);
            return false;
          }
          set.add(name);
          return true;
        }
        if (force) set.add(name);
        else set.delete(name);
        return Boolean(force);
      },
      contains: (name) => set.has(name),
      snapshot: () => [...set],
    };
  }

  let bodyClassTouched = false;
  const bodyClassList = makeClassList();
  const wrappedBodyClassList = {
    add: (...args) => { bodyClassTouched = true; bodyClassList.add(...args); },
    remove: (...args) => { bodyClassTouched = true; bodyClassList.remove(...args); },
    toggle: (...args) => { bodyClassTouched = true; return bodyClassList.toggle(...args); },
    contains: (name) => bodyClassList.contains(name),
  };

  let offsetWidthRead = false;
  const animations = [];
  function makeIcon(selector) {
    return {
      selector,
      animate: (keyframes, options) => {
        const record = { selector, keyframes, options, canceled: false };
        const anim = { cancel: () => { record.canceled = true; } };
        animations.push(record);
        return anim;
      },
    };
  }
  const sunIcon = makeIcon('.theme-icon-sun');
  const moonIcon = makeIcon('.theme-icon-moon');
  const clickListeners = new Map();
  const toneButton = {
    dataset: { themeAction: 'tone' },
    classList: makeClassList(),
    attributes: {},
    setAttribute: function (k, v) { this.attributes[k] = v; },
    removeAttribute: function (k) { delete this.attributes[k]; },
    querySelector: (sel) => (sel === '.theme-icon-moon' ? moonIcon : sel === '.theme-icon-sun' ? sunIcon : null),
    addEventListener: (type, fn) => { clickListeners.set(type, fn); },
  };
  Object.defineProperty(toneButton, 'offsetWidth', {
    get: () => {
      offsetWidthRead = true;
      return 34;
    },
  });

  const rafQueue = [];
  let nextRafId = 1;
  const docElement = { classList: makeClassList() };
  const fakeWindow = {
    BlogChromeRegistry: {},
    localStorage: { getItem: () => 'day', setItem: () => {} },
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: (cb) => {
      const id = nextRafId++;
      rafQueue.push({ id, cb });
      return id;
    },
    cancelAnimationFrame: (id) => {
      const idx = rafQueue.findIndex((item) => item.id === id);
      if (idx !== -1) rafQueue.splice(idx, 1);
    },
    setTimeout: () => 1,
    clearTimeout: () => {},
    addEventListener: () => {},
  };
  const fakeDocument = {
    readyState: 'complete',
    documentElement: docElement,
    body: { classList: wrappedBodyClassList, insertAdjacentHTML: () => {} },
    getElementById: () => null,
    querySelector: (sel) => (sel === '.mode-indicator' ? {} : null),
    querySelectorAll: (sel) => {
      if (sel === '.mode-btn' || sel === '[data-theme-action="tone"]') return [toneButton];
      return [];
    },
    addEventListener: () => {},
  };

  const context = {
    window: fakeWindow,
    document: fakeDocument,
    localStorage: fakeWindow.localStorage,
    console,
    Set,
    WeakMap,
  };
  vm.runInNewContext(themeSource, context);
  vm.runInNewContext(navSource, context);

  // Flush initial finishBoot rAFs
  while (rafQueue.length > 0) rafQueue.shift().cb();
  assert.equal(docElement.classList.contains('theme-booting'), false);
  assert.equal(docElement.classList.contains('day'), true);

  fakeWindow.BlogChromeRegistry.nav.initThemeToggle();
  const onClick = clickListeners.get('click');
  assert.ok(onClick);

  // Day -> Night click
  onClick();
  assert.equal(docElement.classList.contains('night'), true);
  assert.equal(docElement.classList.contains('day'), false);
  assert.equal(docElement.classList.contains('theme-switching'), true);
  assert.equal(bodyClassTouched, false);
  assert.equal(offsetWidthRead, false);
  assert.equal(animations.length, 1);
  assert.equal(animations[0].selector, '.theme-icon-moon');
  assert.equal(animations[0].options.duration, 460);

  // One rAF tick keeps theme-switching; second clears it
  assert.equal(rafQueue.length, 1);
  rafQueue.shift().cb();
  assert.equal(docElement.classList.contains('theme-switching'), true);
  assert.equal(rafQueue.length, 1);
  rafQueue.shift().cb();
  assert.equal(docElement.classList.contains('theme-switching'), false);

  // Night -> Day click
  onClick();
  assert.equal(docElement.classList.contains('day'), true);
  assert.equal(docElement.classList.contains('night'), false);
  assert.equal(animations.length, 2);
  assert.equal(animations[1].selector, '.theme-icon-sun');
});
