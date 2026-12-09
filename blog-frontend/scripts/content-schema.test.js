'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {
  automaticSlug,
  validateDatabaseSchema,
  validatePublishedPages,
} = require('./content-schema');
const {
  buildSnapshot,
  createManifest,
  downloadNotionImage,
  escapeMarkdownText,
  fetchDatabasePages,
  generateExcerptFromBody,
  mapWithConcurrency,
  markdownToPlainText,
  renderBlock,
  resolveContentDir,
  richTextToMarkdown,
  sanitizeUrl,
  serializeFrontmatter,
  withNotionRetry,
  writeSnapshot,
} = require('./sync-notion');
const { renderMarkdown } = require('./lib/markdown');

function databaseFixture() {
  return {
    properties: {
      '名称': { type: 'title', title: {} },
      Slug: { type: 'rich_text', rich_text: {} },
      Status: { type: 'select', select: { options: [{ name: 'Draft' }, { name: 'Published' }] } },
      Excerpt: { type: 'rich_text', rich_text: {} },
      Tags: { type: 'multi_select', multi_select: { options: [] } },
      Cover: { type: 'files', files: {} },
      Aliases: { type: 'multi_select', multi_select: { options: [] } },
    },
  };
}

function richText(value) {
  return [{ plain_text: value, annotations: {} }];
}

function pageFixture(overrides = {}) {
  const id = overrides.id || 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const value = (name, fallback) => Object.hasOwn(overrides, name) ? overrides[name] : fallback;
  const slug = value('slug', 'safe-article');
  const page = {
    id,
    created_time: value('createdTime', '2026-07-18T08:00:00.000Z'),
    last_edited_time: value('lastEditedTime', '2026-07-19T08:00:00.000Z'),
    cover: null,
    properties: {
      '名称': { type: 'title', title: richText(overrides.title || 'Safe <Article>') },
      Slug: { type: 'rich_text', rich_text: richText(slug) },
      Status: { type: 'select', select: { name: overrides.status || 'Published' } },
      Date: { type: 'date', date: { start: value('date', '2026-07-19') } },
      Excerpt: { type: 'rich_text', rich_text: richText(value('excerpt', 'Summary')) },
      Tags: { type: 'multi_select', multi_select: [{ name: 'node' }, { name: 'node' }] },
      Cover: { type: 'files', files: [] },
      Aliases: {
        type: 'multi_select',
        multi_select: (overrides.aliases || []).map((name) => ({ name })),
      },
    },
  };
  if (Object.hasOwn(overrides, 'group')) {
    page.properties.Group = {
      type: 'select',
      select: overrides.group === null ? null : { name: overrides.group },
    };
  }
  return page;
}

test('database and published page use one shared schema contract', () => {
  const databaseResult = validateDatabaseSchema(databaseFixture());
  assert.deepEqual(databaseResult.errors, []);

  const pageResult = validatePublishedPages([
    pageFixture({ aliases: ['old-safe-article', 'safe-article'] }),
  ]);
  assert.deepEqual(pageResult.errors, []);
  assert.deepEqual(pageResult.articles[0].aliases, ['old-safe-article']);
  assert.deepEqual(pageResult.articles[0].tags, ['node']);
});

test('metadata without a Notion Group leaves classification to the Git build', () => {
  const minimalDatabase = databaseFixture();
  ['Slug', 'Excerpt', 'Group', 'Tags', 'Cover', 'Aliases'].forEach((name) => {
    delete minimalDatabase.properties[name];
  });
  assert.deepEqual(validateDatabaseSchema(minimalDatabase).errors, []);

  const page = pageFixture({ slug: '', date: 'not-a-date', excerpt: '' });
  ['Slug', 'Date', 'Excerpt', 'Group', 'Tags', 'Cover', 'Aliases'].forEach((name) => {
    delete page.properties[name];
  });
  const result = validatePublishedPages([page]);
  assert.deepEqual(result.errors, []);
  assert.equal(result.articles[0].slug, automaticSlug(page.id));
  assert.equal(result.articles[0].date, '2026-07-18');
  assert.equal(result.articles[0].excerpt, '');
  assert.equal(result.articles[0].group, '');
  assert.doesNotMatch(serializeFrontmatter(result.articles[0]), /^group:/m);
});

test('a published page needs only a name and non-empty body', async () => {
  const page = pageFixture({ slug: '', excerpt: '' });
  ['Slug', 'Date', 'Excerpt', 'Group', 'Tags', 'Cover', 'Aliases'].forEach((name) => {
    delete page.properties[name];
  });
  const validation = validatePublishedPages([page]);
  assert.deepEqual(validation.errors, []);

  const client = {
    blocks: {
      children: {
        list: async () => ({
          results: [{
            id: 'paragraph-minimal',
            type: 'paragraph',
            has_children: false,
            paragraph: { rich_text: richText('只填写正文也能生成完整文章。') },
          }],
          has_more: false,
          next_cursor: null,
        }),
      },
    },
  };
  const snapshot = await buildSnapshot(client, validation.articles);
  assert.deepEqual(snapshot.errors, []);
  assert.equal(snapshot.articles[0].slug, automaticSlug(page.id));
  assert.equal(snapshot.articles[0].date, '2026-07-18');
  assert.equal(snapshot.articles[0].updatedAt, '2026-07-19T08:00:00.000Z');
  assert.equal(snapshot.articles[0].group, '');
  assert.equal(snapshot.articles[0].excerpt, '只填写正文也能生成完整文章。');
  assert.doesNotMatch(snapshot.articles[0].markdown, /^group:/m);
});

test('Draft and Published status options are required by the authoring template', () => {
  const database = databaseFixture();
  database.properties.Status.select.options = [{ name: 'Published' }];
  assert.match(validateDatabaseSchema(database).errors.join('\n'), /must define a "Draft"/);
});

test('published query does not depend on a Date database property', async () => {
  let receivedQuery;
  const client = {
    databases: {
      query: async (query) => {
        receivedQuery = query;
        return { results: [], has_more: false, next_cursor: null };
      },
    },
  };

  await fetchDatabasePages(client);
  assert.equal(receivedQuery.filter.property, 'Status');
  assert.equal(receivedQuery.filter.select.equals, 'Published');
  assert.equal(Object.hasOwn(receivedQuery, 'sorts'), false);
});

test('a legacy Notion Group select is read without requiring configured options', () => {
  const database = databaseFixture();
  database.properties.Group = { type: 'select', select: { options: [] } };
  assert.deepEqual(validateDatabaseSchema(database).errors, []);
  assert.deepEqual(validateDatabaseSchema(database).warnings, []);

  const result = validatePublishedPages([pageFixture({ group: '研究札记' })]);
  assert.deepEqual(result.errors, []);
  assert.equal(result.articles[0].group, '研究札记');
  assert.match(serializeFrontmatter(result.articles[0]), /^group: "研究札记"$/m);

  const emptyResult = validatePublishedPages([pageFixture({ group: null })]);
  assert.deepEqual(emptyResult.errors, []);
  assert.equal(emptyResult.articles[0].group, '');
  assert.doesNotMatch(serializeFrontmatter(emptyResult.articles[0]), /^group:/m);
});

test('empty Excerpt is derived deterministically from plain article text', () => {
  const body = [
    '# 自动化工具小结',
    '',
    '这是 **正文** 第一段，包含 [参考链接](<https://example.test/path>) 和 <em>HTML</em>。',
    '',
    '```js',
    'const secret = "code is not summary";',
    '```',
    '',
    '- 第二段补充说明。',
  ].join('\n');
  const excerpt = generateExcerptFromBody(body);

  assert.equal(excerpt, '这是 正文 第一段，包含 参考链接 和 HTML。 第二段补充说明。');
  assert.equal(generateExcerptFromBody(body), excerpt);
  assert.doesNotMatch(excerpt, /[#*`<>\[\]]|https?:\/\//);
  assert.equal(markdownToPlainText('&lt;strong&gt;安全文本&lt;/strong&gt;'), '安全文本');
  assert.throws(() => generateExcerptFromBody('<!-- unsupported notion block: child_database -->'), /does not contain text/);
  assert.equal(
    generateExcerptFromBody('<!-- unsupported notion block: child_database -->', { fallback: '仅代码文章' }),
    '仅代码文章'
  );
});

test('generated excerpts prefer a complete sentence and hard-limit long text', () => {
  const sentence = '前半部分用于提供足够上下文，并说明自动发布流程如何从正文提取摘要。';
  const excerpt = generateExcerptFromBody(`${sentence}${'后续内容'.repeat(30)}`);
  const hardCut = generateExcerptFromBody('没有句号的连续正文'.repeat(30));

  assert.equal(excerpt, sentence);
  assert.ok(Array.from(hardCut).length <= 120);
  assert.match(hardCut, /…$/);
});

test('an existing Excerpt remains an optional author override', async () => {
  const validation = validatePublishedPages([pageFixture({ excerpt: '保留已有的人工摘要。' })]);
  const client = {
    blocks: {
      children: {
        list: async () => ({
          results: [{
            id: 'paragraph-1',
            type: 'paragraph',
            has_children: false,
            paragraph: { rich_text: richText('正文内容不会覆盖人工摘要。') },
          }],
          has_more: false,
          next_cursor: null,
        }),
      },
    },
  };

  const snapshot = await buildSnapshot(client, validation.articles);
  assert.deepEqual(snapshot.errors, []);
  assert.equal(snapshot.articles[0].excerpt, '保留已有的人工摘要。');
  assert.equal(snapshot.generatedExcerptCount, 0);
});

test('published metadata validation collects errors across all pages', () => {
  const result = validatePublishedPages([
    pageFixture({ id: '11111111-1111-1111-1111-111111111111', slug: 'Bad Slug', group: 'other' }),
    pageFixture({ id: '22222222-2222-2222-2222-222222222222', slug: 'second', createdTime: 'not-a-date' }),
    pageFixture({ id: '33333333-3333-3333-3333-333333333333', slug: 'third', status: 'Draft' }),
  ]);

  assert.ok(result.errors.length >= 3);
  assert.match(result.errors.join('\n'), /invalid Slug/);
  assert.match(result.errors.join('\n'), /invalid date/);
  assert.match(result.errors.join('\n'), /must be "Published"/);
});

test('published pages still require a non-empty body', async () => {
  const result = validatePublishedPages([pageFixture()]);
  const client = {
    blocks: {
      children: {
        list: async () => ({ results: [], has_more: false, next_cursor: null }),
      },
    },
  };
  const snapshot = await buildSnapshot(client, result.articles);
  assert.match(snapshot.errors.join('\n'), /article body is empty/);
});

test('slug and alias routes must be globally unique', () => {
  const result = validatePublishedPages([
    pageFixture({ id: '11111111-1111-1111-1111-111111111111', slug: 'first', aliases: ['legacy'] }),
    pageFixture({ id: '22222222-2222-2222-2222-222222222222', slug: 'legacy' }),
  ]);
  assert.match(result.errors.join('\n'), /Route "legacy" is claimed by multiple published pages/);
});

test('Markdown text is escaped and unsafe protocols are rejected', () => {
  assert.equal(escapeMarkdownText('<script>*x*</script>'), '&lt;script&gt;\\*x\\*&lt;/script&gt;');
  assert.equal(sanitizeUrl('javascript:alert(1)', new Set(['https:'])), '');
  assert.equal(sanitizeUrl('https://example.com/a', new Set(['https:'])), 'https://example.com/a');

  const context = { unsafeUrlCounts: new Map() };
  const markdown = richTextToMarkdown([{
    plain_text: '<img src=x>',
    href: 'javascript:alert(1)',
    annotations: {},
  }], context);
  assert.equal(markdown, '&lt;img src=x&gt;');
  assert.equal(context.unsafeUrlCounts.get('rich_text_link'), 1);

  const safeContext = { unsafeUrlCounts: new Map() };
  const spacedLink = richTextToMarkdown([{
    plain_text: 'read',
    href: 'https://example.com/a b',
    annotations: {},
  }], safeContext);
  assert.equal(spacedLink, '[read](<https://example.com/a%20b>)');
  assert.throws(() => resolveContentDir('/private/tmp/not-a-project-content-dir'), /Unsafe CONTENT_DIR/);
});

test('Notion image downloads are content-addressed and deduplicated', async () => {
  const mediaStore = { files: new Map(), bySourceUrl: new Map() };
  const bytes = Buffer.from('fake-png');
  let fetchCount = 0;
  const fetchImpl = async () => {
    fetchCount += 1;
    return {
      ok: true,
      status: 200,
      url: 'https://files.example.test/image.png',
      headers: new Headers({ 'content-type': 'image/png', 'content-length': String(bytes.length) }),
      arrayBuffer: async () => bytes,
    };
  };

  const first = await downloadNotionImage('https://files.example.test/image.png', mediaStore, { fetchImpl });
  const second = await downloadNotionImage('https://files.example.test/image.png', mediaStore, { fetchImpl });
  assert.equal(first, second);
  assert.match(first, /^\.\.\/media\/[a-f0-9]{64}\.png$/);
  assert.equal(fetchCount, 1);
  assert.equal(mediaStore.files.size, 1);
});

test('snapshot output replaces old state and emits schemaVersion 1 manifest', async (t) => {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mozhu-content-test-'));
  t.after(() => fs.rmSync(temporaryRoot, { recursive: true, force: true }));
  const outputDir = path.join(temporaryRoot, 'notion');
  fs.mkdirSync(outputDir, { recursive: true });
  fs.writeFileSync(path.join(outputDir, 'stale.txt'), 'stale', 'utf8');

  const client = {
    blocks: {
      children: {
        list: async () => ({
          results: [{
            id: 'block-1',
            type: 'paragraph',
            has_children: false,
            paragraph: { rich_text: richText('<b>safe</b>') },
          }],
          has_more: false,
          next_cursor: null,
        }),
      },
    },
  };
  const validation = validatePublishedPages([pageFixture({ excerpt: '' })]);
  const snapshot = await buildSnapshot(client, validation.articles);
  const manifest = createManifest(snapshot);
  writeSnapshot(outputDir, snapshot, manifest);

  assert.equal(fs.existsSync(path.join(outputDir, 'stale.txt')), false);
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.count, 1);
  assert.equal(snapshot.generatedExcerptCount, 1);
  assert.equal(manifest.articles[0].path, 'posts/safe-article.md');
  assert.match(fs.readFileSync(path.join(outputDir, 'posts/safe-article.md'), 'utf8'), /&lt;b&gt;safe&lt;\/b&gt;/);
  assert.match(fs.readFileSync(path.join(outputDir, 'posts/safe-article.md'), 'utf8'), /excerpt: "safe"/);
  assert.doesNotThrow(() => JSON.parse(fs.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8')));

  const frontmatter = serializeFrontmatter(snapshot.articles[0]);
  assert.match(frontmatter, /notionId:/);
  assert.match(frontmatter, /tags:/);
  assert.match(frontmatter, /cover: ""/);
  assert.match(frontmatter, /aliases: \[\]/);
  assert.match(frontmatter, /updatedAt:/);
});

test('renderBlock renders Notion tables and nested children for quote, callout, and headings', async () => {
  const context = {
    mediaStore: { files: new Map(), bySourceUrl: new Map(), inFlight: new Map() },
    unsupportedCounts: new Map(),
    unsafeUrlCounts: new Map(),
  };

  const tableMarkdown = await renderBlock({
    type: 'table',
    children: [
      {
        type: 'table_row',
        table_row: { cells: [richText('列1'), richText('列2')] },
      },
      {
        type: 'table_row',
        table_row: {
          cells: [
            [{ plain_text: 'a|b', annotations: { code: true } }],
            richText('line1\nline2'),
          ],
        },
      },
    ],
  }, context);
  assert.equal(tableMarkdown, '| 列1 | 列2 |\n| --- | --- |\n| `a\\|b` | line1<br>line2 |');

  const quoteMarkdown = await renderBlock({
    type: 'quote',
    quote: { rich_text: richText('主引文') },
    children: [
      { id: 'q-child', type: 'paragraph', has_children: false, paragraph: { rich_text: richText('嵌套段落') } },
    ],
  }, context);
  assert.equal(quoteMarkdown, '> 主引文\n> \n> 嵌套段落');

  const calloutMarkdown = await renderBlock({
    type: 'callout',
    callout: { rich_text: richText('提示标题') },
    children: [
      { id: 'c-child', type: 'bulleted_list_item', has_children: false, bulleted_list_item: { rich_text: richText('提示细节') } },
    ],
  }, context);
  assert.equal(calloutMarkdown, '> 提示标题\n> \n> - 提示细节');

  const headingMarkdown = await renderBlock({
    type: 'heading_2',
    heading_2: { rich_text: richText('可折叠标题') },
    children: [
      { id: 'h-child', type: 'paragraph', has_children: false, paragraph: { rich_text: richText('折叠内容') } },
    ],
  }, context);
  assert.equal(headingMarkdown, '## 可折叠标题\n\n折叠内容');
});

test('withNotionRetry retries transient 429 errors and fails fast on 401', async () => {
  let retryAttempts = 0;
  const slept = [];
  const result = await withNotionRetry(async () => {
    retryAttempts += 1;
    if (retryAttempts < 3) {
      const error = new Error('rate limited');
      error.status = 429;
      error.headers = { 'retry-after': '1' };
      throw error;
    }
    return 'ok';
  }, { sleep: async (ms) => { slept.push(ms); } });

  assert.equal(result, 'ok');
  assert.equal(retryAttempts, 3);
  assert.deepEqual(slept, [1000, 1000]);

  let authAttempts = 0;
  await assert.rejects(
    withNotionRetry(async () => {
      authAttempts += 1;
      const error = new Error('unauthorized');
      error.status = 401;
      throw error;
    }, { sleep: async () => {} }),
    /unauthorized/
  );
  assert.equal(authAttempts, 1);
});

test('buildSnapshot fetches concurrently and preserves deterministic date/slug order', async () => {
  const pages = [
    pageFixture({ id: '11111111-1111-1111-1111-111111111111', slug: 'zeta', createdTime: '2026-07-01T00:00:00.000Z' }),
    pageFixture({ id: '22222222-2222-2222-2222-222222222222', slug: 'beta', createdTime: '2026-07-02T00:00:00.000Z' }),
    pageFixture({ id: '33333333-3333-3333-3333-333333333333', slug: 'alpha', createdTime: '2026-07-02T00:00:00.000Z' }),
  ];
  const validation = validatePublishedPages(pages);
  let active = 0;
  let peak = 0;
  const client = {
    blocks: {
      children: {
        list: async ({ block_id }) => {
          active += 1;
          peak = Math.max(peak, active);
          await new Promise((resolve) => setTimeout(resolve, 10));
          active -= 1;
          return {
            results: [{
              id: `p-${block_id}`,
              type: 'paragraph',
              has_children: false,
              paragraph: { rich_text: richText(`Body for ${block_id}`) },
            }],
            has_more: false,
            next_cursor: null,
          };
        },
      },
    },
  };

  const snapshot = await buildSnapshot(client, validation.articles, { concurrency: 2 });
  assert.deepEqual(snapshot.errors, []);
  assert.equal(peak, 2);
  assert.deepEqual(snapshot.articles.map((item) => item.slug), ['alpha', 'beta', 'zeta']);
  const mapped = await mapWithConcurrency([1, 2, 3], 2, async (n) => n * 10);
  assert.deepEqual(mapped, [10, 20, 30]);
});

test('downloadNotionImage retries transient 503/network failures and fails fast on 404', async () => {
  const bytes = Buffer.from('retry-png');
  let attempts = 0;
  const slept = [];
  const mediaStore = { files: new Map(), bySourceUrl: new Map(), inFlight: new Map() };
  const result = await downloadNotionImage('https://files.example.test/flaky.png', mediaStore, {
    sleep: async (ms) => { slept.push(ms); },
    fetchImpl: async () => {
      attempts += 1;
      if (attempts === 1) {
        const netErr = new Error('socket hang up');
        netErr.code = 'ECONNRESET';
        throw netErr;
      }
      if (attempts === 2) {
        return { ok: false, status: 503, headers: new Headers() };
      }
      return {
        ok: true,
        status: 200,
        url: 'https://files.example.test/flaky.png',
        headers: new Headers({ 'content-type': 'image/png', 'content-length': String(bytes.length) }),
        arrayBuffer: async () => bytes,
      };
    },
  });
  assert.match(result, /^\.\.\/media\/[a-f0-9]{64}\.png$/);
  assert.equal(attempts, 3);
  assert.equal(slept.length, 2);

  let notFoundAttempts = 0;
  await assert.rejects(
    downloadNotionImage('https://files.example.test/missing.png', mediaStore, {
      sleep: async () => {},
      fetchImpl: async () => {
        notFoundAttempts += 1;
        return { ok: false, status: 404, headers: new Headers() };
      },
    }),
    /HTTP 404/
  );
  assert.equal(notFoundAttempts, 1);
});

test('bilingual property names validate and extract identically to canonical English keys', () => {
  const bilingualDatabase = {
    properties: {
      '名称': { type: 'title', title: {} },
      'Slug（文章路径）': { type: 'rich_text', rich_text: {} },
      'Status（状态）': { type: 'select', select: { options: [{ name: 'Draft' }, { name: 'Published' }] } },
      'Excerpt（摘要）': { type: 'rich_text', rich_text: {} },
      'Group（分组）': { type: 'select', select: { options: [{ name: 'tech' }, { name: 'notes' }] } },
      'Tags（标签）': { type: 'multi_select', multi_select: { options: [] } },
      'Cover（封面）': { type: 'url', url: {} },
      'Aliases（旧路径）': { type: 'multi_select', multi_select: { options: [] } },
      'Date（日期）': { type: 'date', date: {} },
    },
  };
  assert.deepEqual(validateDatabaseSchema(bilingualDatabase).errors, []);

  const bilingualPage = {
    id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
    created_time: '2026-12-09T08:00:00.000Z',
    last_edited_time: '2026-12-09T09:00:00.000Z',
    cover: null,
    properties: {
      '名称': { type: 'title', title: richText('双语字段测试') },
      'Slug（文章路径）': { type: 'rich_text', rich_text: richText('bilingual-schema-test') },
      'Status（状态）': { type: 'select', select: { name: 'Published' } },
      'Excerpt（摘要）': { type: 'rich_text', rich_text: richText('双语字段测试摘要') },
      'Group（分组）': { type: 'select', select: { name: 'tech' } },
      'Tags（标签）': { type: 'multi_select', multi_select: [{ name: 'site' }] },
      'Cover（封面）': { type: 'url', url: 'https://example.com/cover.png' },
      'Aliases（旧路径）': { type: 'multi_select', multi_select: [{ name: 'legacy-bilingual-path' }] },
      'Date（日期）': { type: 'date', date: { start: '2026-12-09' } },
    },
  };
  const pageResult = validatePublishedPages([bilingualPage]);
  assert.deepEqual(pageResult.errors, []);
  assert.equal(pageResult.articles[0].title, '双语字段测试');
  assert.equal(pageResult.articles[0].slug, 'bilingual-schema-test');
  assert.equal(pageResult.articles[0].group, 'tech');
  assert.deepEqual(pageResult.articles[0].tags, ['site']);
  assert.equal(pageResult.articles[0].excerpt, '双语字段测试摘要');
  assert.deepEqual(pageResult.articles[0].aliases, ['legacy-bilingual-path']);
  assert.deepEqual(pageResult.articles[0].coverSource, { kind: 'external', url: 'https://example.com/cover.png' });
});

test('fetchDatabasePages filters using a resolved bilingual Status property name', async () => {
  let receivedQuery;
  const client = {
    databases: {
      query: async (query) => {
        receivedQuery = query;
        return { results: [], has_more: false, next_cursor: null };
      },
    },
  };

  await fetchDatabasePages(client, { statusPropertyName: 'Status（状态）' });
  assert.equal(receivedQuery.filter.property, 'Status（状态）');
  assert.equal(receivedQuery.filter.select.equals, 'Published');
});

test('duplicate matching properties fail schema and page validation explicitly', () => {
  const duplicateDatabase = databaseFixture();
  duplicateDatabase.properties['Status（状态）'] = {
    type: 'select',
    select: { options: [{ name: 'Draft' }, { name: 'Published' }] },
  };
  assert.match(
    validateDatabaseSchema(duplicateDatabase).errors.join('\n'),
    /Multiple database properties match "Status": Status, Status（状态）/
  );

  const duplicatePage = pageFixture();
  duplicatePage.properties['Status（状态）'] = { type: 'select', select: { name: 'Published' } };
  assert.match(
    validatePublishedPages([duplicatePage]).errors.join('\n'),
    /multiple properties match "Status": Status, Status（状态）/
  );
});

test('Notion emphasis with boundary spaces, CJK punctuation, adjacent spans, and strikethrough render cleanly', () => {
  const context = { unsafeUrlCounts: new Map() };
  const renderInlineBody = (body) => renderMarkdown(
    { body },
    path.resolve(__dirname, '..'),
    '',
    new Set(),
    new Map()
  ).html;

  const spacedBold = richTextToMarkdown([
    { plain_text: '通过 ', annotations: {} },
    { plain_text: 'Notion Automation + Cloudflare Worker + GitHub Actions ', annotations: { bold: true } },
    { plain_text: 'repository_dispatch', annotations: { code: true } },
    { plain_text: '   ', annotations: { bold: true } },
    { plain_text: ' 搭建', annotations: {} },
  ], context);
  assert.equal(
    spacedBold,
    '通过 **Notion Automation \\+ Cloudflare Worker \\+ GitHub Actions** `repository_dispatch`    搭建'
  );
  const spacedHtml = renderInlineBody(spacedBold);
  assert.match(spacedHtml, /<strong>Notion Automation \+ Cloudflare Worker \+ GitHub Actions<\/strong> <code>repository_dispatch<\/code>/);
  assert.doesNotMatch(spacedHtml, /\*\*/);

  const cjkPunctuationBold = richTextToMarkdown([
    { plain_text: 'Webhook 只负责', annotations: {} },
    { plain_text: '「发信号」', annotations: { bold: true } },
    { plain_text: '，不把', annotations: {} },
  ], context);
  const cjkHtml = renderInlineBody(cjkPunctuationBold);
  assert.match(cjkHtml, /Webhook 只负责<strong>「发信号」<\/strong>，不把/);
  assert.doesNotMatch(cjkHtml, /\*\*/);
  assert.equal(markdownToPlainText(cjkPunctuationBold), 'Webhook 只负责「发信号」，不把');

  const adjacentBold = richTextToMarkdown([
    { plain_text: 'foo', annotations: { bold: true } },
    { plain_text: 'bar', annotations: { bold: true } },
  ], context);
  const adjacentHtml = renderInlineBody(adjacentBold);
  assert.match(adjacentHtml, /<strong>foo<\/strong><strong>bar<\/strong>/);
  assert.doesNotMatch(adjacentHtml, /\*\*/);

  const strikeMd = richTextToMarkdown([
    { plain_text: '「已废弃」', annotations: { strikethrough: true } },
  ], context);
  assert.match(renderInlineBody(`~~foo~~ 与 ${strikeMd}`), /<del>foo<\/del> 与 <del>「已废弃」<\/del>/);
});
