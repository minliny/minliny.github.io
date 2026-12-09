'use strict';

const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
const { Client } = require('@notionhq/client');
const {
  ROOT_DIR,
  sha256,
  decodeHtmlEntities,
  listAllResults,
  mapWithConcurrency,
} = require('./lib/utils');
const {
  maskId,
  resolvePropertyName,
  validateDatabaseSchema,
  validatePublishedPages,
} = require('./content-schema');

dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

const REQUIRED_ENV = ['NOTION_TOKEN', 'NOTION_DATABASE_ID'];
const DRY_RUN = process.argv.includes('--dry-run');
const ALLOW_EMPTY_SYNC = process.env.ALLOW_EMPTY_NOTION_SYNC === '1';
const STRICT_UNSUPPORTED_BLOCKS = process.env.STRICT_UNSUPPORTED_BLOCKS === '1';
const EXCERPT_MAX_LENGTH = 120;
const EXCERPT_MIN_SENTENCE_LENGTH = 30;
const MAX_MEDIA_BYTES = parsePositiveInteger(process.env.NOTION_MEDIA_MAX_BYTES, 15 * 1024 * 1024);
const MEDIA_TIMEOUT_MS = parsePositiveInteger(process.env.NOTION_MEDIA_TIMEOUT_MS, 20_000);
const DEFAULT_SYNC_CONCURRENCY = parsePositiveInteger(process.env.NOTION_SYNC_CONCURRENCY, 3);
const RETRYABLE_HTTP_STATUSES = new Set([429, 500, 502, 503, 504]);
const RETRYABLE_NOTION_CODES = new Set(['rate_limited', 'service_unavailable']);
const RETRYABLE_NETWORK_CODES = new Set(['ECONNRESET', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT']);
const LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'tel:']);
const MEDIA_PROTOCOLS = new Set(['http:', 'https:']);
const IMAGE_EXTENSIONS = new Map([
  ['image/avif', 'avif'],
  ['image/gif', 'gif'],
  ['image/jpeg', 'jpg'],
  ['image/png', 'png'],
  ['image/webp', 'webp'],
]);

function parsePositiveInteger(value, fallback) {
  const parsed = Number.parseInt(String(value || ''), 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function resolveContentDir(value = process.env.CONTENT_DIR) {
  const resolved = value
    ? path.resolve(ROOT_DIR, value)
    : path.join(ROOT_DIR, '.content', 'notion');
  const filesystemRoot = path.parse(resolved).root;
  const relativeToProject = path.relative(ROOT_DIR, resolved);

  if (
    resolved === filesystemRoot
    || resolved === ROOT_DIR
    || relativeToProject.startsWith(`..${path.sep}`)
    || path.isAbsolute(relativeToProject)
  ) {
    throw new Error(`Unsafe CONTENT_DIR: ${resolved}`);
  }
  return resolved;
}

function ensureEnv() {
  const missing = REQUIRED_ENV.filter((name) => !process.env[name]);
  if (missing.length > 0) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableNotionError(error) {
  if (!error || typeof error !== 'object') return false;
  const status = Number(error.status ?? error.statusCode);
  if (RETRYABLE_HTTP_STATUSES.has(status)) return true;
  if (RETRYABLE_NOTION_CODES.has(error.code)) return true;
  const netCode = error.code || error.cause?.code;
  return RETRYABLE_NETWORK_CODES.has(netCode);
}

function retryAfterMs(error) {
  const rawHeader = typeof error?.headers?.get === 'function'
    ? error.headers.get('retry-after')
    : error?.headers?.['retry-after'] ?? error?.headers?.['Retry-After'];
  if (!rawHeader) return null;
  const seconds = Number(rawHeader);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const dateMs = Date.parse(String(rawHeader));
  if (!Number.isNaN(dateMs)) return Math.max(0, dateMs - Date.now());
  return null;
}

/** Retry transient Notion API failures (429 / 5xx / network) with exponential backoff. */
async function withNotionRetry(operation, options = {}) {
  const maxRetries = Number.isInteger(options.maxRetries) && options.maxRetries >= 0 ? options.maxRetries : 3;
  const baseDelayMs = Number.isFinite(options.baseDelayMs) && options.baseDelayMs >= 0 ? options.baseDelayMs : 500;
  const maxDelayMs = Number.isFinite(options.maxDelayMs) && options.maxDelayMs >= 0 ? options.maxDelayMs : 10_000;
  const sleep = options.sleep || defaultSleep;

  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (attempt >= maxRetries || !isRetryableNotionError(error)) {
        throw error;
      }
      const headerDelay = retryAfterMs(error);
      const exponentialDelay = Math.min(maxDelayMs, baseDelayMs * (2 ** attempt));
      const delayMs = headerDelay !== null ? Math.min(maxDelayMs, headerDelay) : exponentialDelay;
      await sleep(delayMs);
    }
  }
}

function yamlString(value) {
  return JSON.stringify(String(value ?? ''));
}

function appendYamlArray(lines, name, values) {
  if (!values || values.length === 0) {
    lines.push(`${name}: []`);
    return;
  }
  lines.push(`${name}:`);
  values.forEach((value) => lines.push(`  - ${yamlString(value)}`));
}

function serializeFrontmatter(article) {
  const lines = [
    '---',
    `notionId: ${yamlString(article.notionId)}`,
    `title: ${yamlString(article.title)}`,
    `date: ${yamlString(article.date)}`,
    `excerpt: ${yamlString(article.excerpt)}`,
  ];
  const legacyGroup = String(article.group || '').trim();
  if (legacyGroup) lines.push(`group: ${yamlString(legacyGroup)}`);
  appendYamlArray(lines, 'tags', article.tags);
  lines.push(`cover: ${yamlString(article.cover || '')}`);
  appendYamlArray(lines, 'aliases', article.aliases);
  lines.push(`updatedAt: ${yamlString(article.updatedAt)}`, '---', '');
  return lines.join('\n');
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeMarkdownText(value) {
  return escapeHtml(value)
    .replace(/\\/g, '\\\\')
    .replace(/([`*_[\]{}()#+.!|>-])/g, '\\$1');
}

function escapeImageAlt(value) {
  return escapeHtml(value).replace(/\\/g, '\\\\').replace(/([\[\]])/g, '\\$1');
}

function inlineCode(value) {
  const text = String(value ?? '');
  const longestFence = Math.max(0, ...(text.match(/`+/g) || []).map((match) => match.length));
  const fence = '`'.repeat(Math.max(1, longestFence + 1));
  const padding = /^`|`$|^\s|\s$/.test(text) ? ' ' : '';
  return `${fence}${padding}${text}${padding}${fence}`;
}

function codeFence(value) {
  const text = String(value ?? '');
  const longestFence = Math.max(0, ...(text.match(/`+/g) || []).map((match) => match.length));
  return '`'.repeat(Math.max(3, longestFence + 1));
}

function sanitizeUrl(value, allowedProtocols, options = {}) {
  const raw = String(value || '').trim();
  if (!raw || /[\u0000-\u001f\u007f]/.test(raw)) return '';

  if (options.allowRelative && (/^#/.test(raw) || /^(?:\.\.\/|\.\/|\/(?!\/))/.test(raw))) {
    return raw;
  }

  try {
    const parsed = new URL(raw);
    return allowedProtocols.has(parsed.protocol) ? raw : '';
  } catch (_error) {
    return '';
  }
}

function markdownDestination(url) {
  const encoded = String(url).replace(/[<>\\\s]/g, (character) => encodeURIComponent(character));
  return `<${encoded}>`;
}

function incrementCounter(counter, key) {
  counter.set(key, (counter.get(key) || 0) + 1);
}

function plainTextFromRichText(richText) {
  return (richText || []).map((item) => item.plain_text || '').join('');
}

function hasEmphasisAnnotations(item) {
  return Boolean(
    !item?.annotations?.code
    && (item?.annotations?.bold || item?.annotations?.italic || item?.annotations?.strikethrough)
  );
}

function wrapEmphasis(text, annotations, useHtml) {
  let result = text;
  if (annotations?.bold) {
    result = useHtml ? `<strong>${result}</strong>` : `**${result}**`;
  }
  if (annotations?.italic) {
    result = useHtml ? `<em>${result}</em>` : `*${result}*`;
  }
  if (annotations?.strikethrough) {
    result = useHtml ? `<del>${result}</del>` : `~~${result}~~`;
  }
  return result;
}

function richTextToMarkdown(richText, context) {
  const items = richText || [];
  return items.map((item, index) => {
    const rawText = item.plain_text || '';
    if (!rawText) return '';

    const href = item.href || item.text?.link?.url;
    const safeHref = href ? sanitizeUrl(href, LINK_PROTOCOLS, { allowRelative: true }) : '';
    if (href && !safeHref) {
      incrementCounter(context.unsafeUrlCounts, 'rich_text_link');
    }

    if (item.annotations?.code) {
      const code = inlineCode(rawText);
      return safeHref ? `[${code}](${markdownDestination(safeHref)})` : code;
    }

    const isEmphasized = hasEmphasisAnnotations(item);
    if (!isEmphasized && !safeHref) {
      return escapeMarkdownText(rawText);
    }

    const [, leading, core, trailing] = rawText.match(/^(\s*)([\s\S]*?)(\s*)$/);
    if (!core) {
      return escapeMarkdownText(rawText);
    }

    let text = escapeMarkdownText(core);
    if (isEmphasized) {
      const prev = items[index - 1];
      const next = items[index + 1];
      const hasBoundaryPunctuation = /^[\p{P}\p{S}]|[\p{P}\p{S}]$/u.test(core);
      const touchesAdjacentEmphasis = (
        (!leading && hasEmphasisAnnotations(prev) && !/\s$/.test(prev.plain_text || ''))
        || (!trailing && hasEmphasisAnnotations(next) && !/^\s/.test(next.plain_text || ''))
      );
      text = wrapEmphasis(text, item.annotations, hasBoundaryPunctuation || touchesAdjacentEmphasis);
    }

    if (safeHref) {
      text = `[${text}](${markdownDestination(safeHref)})`;
    }
    return `${leading}${text}${trailing}`;
  }).join('');
}

async function fetchDatabasePages(client, options = {}) {
  const statusPropertyName = typeof options?.statusPropertyName === 'string' && options.statusPropertyName.trim()
    ? options.statusPropertyName.trim()
    : 'Status';
  const retryOptions = options && Object.hasOwn(options, 'retryOptions')
    ? options.retryOptions
    : options;

  return listAllResults((start_cursor) => withNotionRetry(() => client.databases.query({
    database_id: process.env.NOTION_DATABASE_ID,
    filter: {
      property: statusPropertyName,
      select: { equals: 'Published' },
    },
    start_cursor,
    page_size: 100,
  }), retryOptions));
}

async function fetchBlockChildren(client, blockId, retryOptions) {
  const children = await listAllResults((start_cursor) => withNotionRetry(() => client.blocks.children.list({
    block_id: blockId,
    start_cursor,
    page_size: 100,
  }), retryOptions));

  for (const child of children) {
    if (child.has_children) {
      child.children = await fetchBlockChildren(client, child.id, retryOptions);
    }
  }
  return children;
}

function createMediaStore() {
  return {
    files: new Map(),
    bySourceUrl: new Map(),
    inFlight: new Map(),
  };
}

function imageSourceFromBlock(block) {
  if (block.type !== 'image') return null;
  if (block.image?.type === 'external' && block.image.external?.url) {
    return { kind: 'external', url: block.image.external.url };
  }
  if (block.image?.type === 'file' && block.image.file?.url) {
    return { kind: 'notion-file', url: block.image.file.url };
  }
  return null;
}

async function fetchImagePayload(sourceUrl, options) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') throw new Error('This Node.js runtime does not provide fetch()');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs || MEDIA_TIMEOUT_MS);
  let response;
  try {
    response = await fetchImpl(sourceUrl, {
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'user-agent': 'MoZhu_Blog content sync' },
    });
  } catch (error) {
    const wrapped = error.name === 'AbortError'
      ? new Error(`media download timed out after ${options.timeoutMs || MEDIA_TIMEOUT_MS}ms`)
      : new Error(`media download failed: ${error.message}`);
    wrapped.retryable = true;
    throw wrapped;
  } finally {
    clearTimeout(timeout);
  }

  if (!response.ok) {
    const httpError = new Error(`media download returned HTTP ${response.status}`);
    if (RETRYABLE_HTTP_STATUSES.has(response.status)) {
      httpError.retryable = true;
      httpError.status = response.status;
      httpError.headers = response.headers;
    }
    throw httpError;
  }
  if (!sanitizeUrl(response.url || sourceUrl, MEDIA_PROTOCOLS)) {
    throw new Error('media download redirected to a disallowed protocol');
  }

  const contentType = String(response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const extension = IMAGE_EXTENSIONS.get(contentType);
  if (!extension) {
    throw new Error(`unsupported image Content-Type "${contentType || 'missing'}"`);
  }

  const maxBytes = options.maxBytes || MAX_MEDIA_BYTES;
  const declaredLength = Number.parseInt(response.headers.get('content-length') || '0', 10);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new Error(`image exceeds ${maxBytes} byte limit`);
  }

  let buffer;
  try {
    buffer = Buffer.from(await response.arrayBuffer());
  } catch (error) {
    const streamError = new Error(`media download stream failed: ${error.message}`);
    streamError.retryable = true;
    throw streamError;
  }
  if (buffer.length > maxBytes) throw new Error(`image exceeds ${maxBytes} byte limit`);
  return { buffer, contentType, extension };
}

async function downloadNotionImage(url, mediaStore, options = {}) {
  const sourceUrl = sanitizeUrl(url, MEDIA_PROTOCOLS);
  if (!sourceUrl) throw new Error('Notion media URL does not use an allowed HTTP(S) protocol');
  if (mediaStore.bySourceUrl.has(sourceUrl)) return mediaStore.bySourceUrl.get(sourceUrl);

  const inFlight = mediaStore.inFlight || (mediaStore.inFlight = new Map());
  if (inFlight.has(sourceUrl)) return inFlight.get(sourceUrl);

  const maxRetries = Number.isInteger(options.maxRetries) && options.maxRetries >= 0 ? options.maxRetries : 2;
  const baseDelayMs = Number.isFinite(options.baseDelayMs) && options.baseDelayMs >= 0 ? options.baseDelayMs : 500;
  const maxDelayMs = Number.isFinite(options.maxDelayMs) && options.maxDelayMs >= 0 ? options.maxDelayMs : 5000;
  const sleep = options.sleep || defaultSleep;

  const task = (async () => {
    let payload;
    for (let attempt = 0; ; attempt += 1) {
      try {
        payload = await fetchImagePayload(sourceUrl, options);
        break;
      } catch (error) {
        if (!error.retryable || attempt >= maxRetries) {
          throw error;
        }
        const headerDelay = retryAfterMs(error);
        const exponentialDelay = Math.min(maxDelayMs, baseDelayMs * (2 ** attempt));
        await sleep(headerDelay !== null ? Math.min(maxDelayMs, headerDelay) : exponentialDelay);
      }
    }

    const { buffer, contentType, extension } = payload;
    const hash = sha256(buffer);
    const fileName = `${hash}.${extension}`;
    const publicPath = `../media/${fileName}`;
    if (!mediaStore.files.has(fileName)) {
      mediaStore.files.set(fileName, { buffer, contentType, hash, fileName });
    }
    mediaStore.bySourceUrl.set(sourceUrl, publicPath);
    return publicPath;
  })();

  inFlight.set(sourceUrl, task);
  try {
    return await task;
  } finally {
    inFlight.delete(sourceUrl);
  }
}

function unsupportedBlockComment(type, context) {
  incrementCounter(context.unsupportedCounts, type);
  return `<!-- unsupported notion block: ${type} -->`;
}

function normalizeParagraph(text) {
  return text.replace(/\n{3,}/g, '\n\n').trim();
}

function markdownToPlainText(value) {
  let text = String(value || '')
    .replace(/<!--[^]*?-->/g, ' ')
    .replace(/^\s*(`{3,}|~{3,})[^\n]*\n[^]*?^\s*\1\s*$/gm, ' ')
    .replace(/^\s*\$\$\s*$[^]*?^\s*\$\$\s*$/gm, ' ')
    .replace(/^\s*#{1,6}\s+.*$/gm, ' ')
    .replace(/!\[([^\]]*)\]\((?:<[^>]*>|[^)]*)\)/g, ' $1 ')
    .replace(/\[([^\]]+)\]\((?:<[^>]*>|[^)]*)\)/g, ' $1 ')
    .replace(/<https?:\/\/[^>]+>/gi, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/^\s*(?:[-*_]\s*){3,}$/gm, ' ')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*(?:[-+*]|\d+[.)])\s+/gm, '')
    .replace(/^\s*\[[ xX]\]\s+/gm, '')
    .replace(/(`+)([^]*?)\1/g, '$2')
    .replace(/\\([\\`*_[\]{}()#+.!|>-])/g, '$1')
    .replace(/[*_~]+/g, ' ');

  text = decodeHtmlEntities(text)
    .replace(/<\/?(?:strong|em|del|s)>/gi, '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[\t\r\n ]+/g, ' ')
    .replace(/\s+([,.;:!?，。；：！？])/g, '$1')
    .trim();
  return text;
}

function truncateExcerpt(value, maxLength = EXCERPT_MAX_LENGTH) {
  const characters = Array.from(String(value || '').trim());
  if (characters.length <= maxLength) return characters.join('');

  const candidate = characters.slice(0, maxLength).join('');
  let sentenceEnd = -1;
  for (const match of candidate.matchAll(/[。！？!?；;]/g)) {
    if (match.index + 1 >= EXCERPT_MIN_SENTENCE_LENGTH) sentenceEnd = match.index + 1;
  }
  if (sentenceEnd > 0) return candidate.slice(0, sentenceEnd).trim();

  const availableLength = Math.max(1, maxLength - 1);
  let hardCut = characters.slice(0, availableLength).join('').trimEnd();
  const finalSpace = hardCut.lastIndexOf(' ');
  if (finalSpace >= EXCERPT_MIN_SENTENCE_LENGTH) hardCut = hardCut.slice(0, finalSpace).trimEnd();
  return `${hardCut}…`;
}

function generateExcerptFromBody(body, options = {}) {
  const plainText = markdownToPlainText(body);
  const fallback = markdownToPlainText(options.fallback || '');
  const source = plainText || fallback;
  if (!source) throw new Error('article body does not contain text that can be used for an excerpt');
  return truncateExcerpt(source, options.maxLength || EXCERPT_MAX_LENGTH);
}

function prefixLines(value, prefix) {
  return String(value || '').split('\n').map((line) => `${prefix}${line}`).join('\n');
}

async function renderChildren(children, context, depth = 0) {
  const chunks = [];
  for (const child of children || []) {
    const rendered = await renderBlock(child, context, depth);
    if (rendered) chunks.push(rendered);
  }
  return chunks.join('\n\n').trim();
}

function formatTableCell(cell, context) {
  return richTextToMarkdown(cell, context)
    .replace(/\r?\n/g, '<br>')
    .replace(/(?<!\\)\|/g, '\\|')
    .trim();
}

async function renderBlock(block, context, depth = 0) {
  const indent = '  '.repeat(depth);
  switch (block.type) {
    case 'paragraph':
      return normalizeParagraph(richTextToMarkdown(block.paragraph.rich_text, context));
    case 'heading_1':
    case 'heading_2':
    case 'heading_3': {
      const level = block.type === 'heading_1' ? '#' : block.type === 'heading_2' ? '##' : '###';
      const heading = `${level} ${richTextToMarkdown(block[block.type].rich_text, context)}`;
      const childText = await renderChildren(block.children, context, depth);
      return [heading, childText].filter(Boolean).join('\n\n');
    }
    case 'quote': {
      const mainText = normalizeParagraph(richTextToMarkdown(block.quote.rich_text, context));
      const childText = await renderChildren(block.children, context, 0);
      const combined = [mainText, childText].filter(Boolean).join('\n\n');
      return prefixLines(combined, '> ');
    }
    case 'divider':
      return '---';
    case 'code': {
      const rawLanguage = block.code.language && block.code.language !== 'plain text' ? block.code.language : '';
      const language = /^[a-z0-9_+.-]+$/i.test(rawLanguage) ? rawLanguage : '';
      const code = plainTextFromRichText(block.code.rich_text);
      const fence = codeFence(code);
      return `${fence}${language}\n${code}\n${fence}`;
    }
    case 'callout': {
      const mainText = normalizeParagraph(richTextToMarkdown(block.callout.rich_text, context));
      const childText = await renderChildren(block.children, context, 0);
      const combined = [mainText, childText].filter(Boolean).join('\n\n') || 'Callout';
      return prefixLines(combined, '> ');
    }
    case 'table': {
      const rawRows = (block.children || [])
        .filter((child) => child.type === 'table_row')
        .map((row) => (row.table_row?.cells || []).map((cell) => formatTableCell(cell, context)));
      const columnCount = Math.max(0, ...rawRows.map((row) => row.length));
      if (rawRows.length === 0 || columnCount === 0) {
        return unsupportedBlockComment('table_empty', context);
      }
      const rows = rawRows.map((row) => {
        const padded = [...row];
        while (padded.length < columnCount) padded.push('');
        return `| ${padded.join(' | ')} |`;
      });
      const separator = `| ${Array(columnCount).fill('---').join(' | ')} |`;
      return [rows[0], separator, ...rows.slice(1)].join('\n');
    }
    case 'table_row':
      return unsupportedBlockComment('table_row_orphan', context);
    case 'image': {
      const source = imageSourceFromBlock(block);
      const alt = escapeImageAlt(plainTextFromRichText(block.image.caption) || 'image');
      if (!source) return unsupportedBlockComment('image_missing_source', context);

      if (source.kind === 'notion-file') {
        const localPath = await downloadNotionImage(source.url, context.mediaStore);
        return `![${alt}](${markdownDestination(localPath)})`;
      }

      const safeUrl = sanitizeUrl(source.url, MEDIA_PROTOCOLS);
      if (!safeUrl) {
        incrementCounter(context.unsafeUrlCounts, 'image');
        return unsupportedBlockComment('image_unsafe_url', context);
      }
      return `![${alt}](${markdownDestination(safeUrl)})`;
    }
    case 'bookmark':
    case 'link_preview': {
      const url = block[block.type]?.url;
      const safeUrl = sanitizeUrl(url, LINK_PROTOCOLS);
      if (!safeUrl) {
        incrementCounter(context.unsafeUrlCounts, block.type);
        return unsupportedBlockComment(`${block.type}_unsafe_url`, context);
      }
      return `[${escapeMarkdownText(safeUrl)}](${markdownDestination(safeUrl)})`;
    }
    case 'bulleted_list_item': {
      const text = richTextToMarkdown(block.bulleted_list_item.rich_text, context) || ' ';
      const childText = await renderChildren(block.children, context, depth + 1);
      return [`${indent}- ${text}`, childText].filter(Boolean).join('\n');
    }
    case 'numbered_list_item': {
      const text = richTextToMarkdown(block.numbered_list_item.rich_text, context) || ' ';
      const childText = await renderChildren(block.children, context, depth + 1);
      return [`${indent}1. ${text}`, childText].filter(Boolean).join('\n');
    }
    case 'to_do': {
      const checked = block.to_do.checked ? 'x' : ' ';
      const text = richTextToMarkdown(block.to_do.rich_text, context) || ' ';
      const childText = await renderChildren(block.children, context, depth + 1);
      return [`${indent}- [${checked}] ${text}`, childText].filter(Boolean).join('\n');
    }
    case 'toggle': {
      const summary = richTextToMarkdown(block.toggle.rich_text, context) || '详情';
      const childText = await renderChildren(block.children, context, depth + 1);
      return [`**${summary}**`, childText].filter(Boolean).join('\n\n');
    }
    case 'equation': {
      const expression = escapeHtml(block.equation?.expression || '');
      if (!expression) return unsupportedBlockComment('equation_empty', context);
      return `$$\n${expression}\n$$`;
    }
    default: {
      const comment = unsupportedBlockComment(block.type || 'unknown', context);
      const childText = await renderChildren(block.children, context, depth + 1);
      return [comment, childText].filter(Boolean).join('\n\n');
    }
  }
}

async function materializeCover(coverSource, mediaStore) {
  if (!coverSource) return '';
  if (coverSource.kind === 'notion-file') {
    return downloadNotionImage(coverSource.url, mediaStore);
  }

  const safeUrl = sanitizeUrl(coverSource.url, MEDIA_PROTOCOLS);
  if (!safeUrl) throw new Error('cover URL does not use an allowed HTTP(S) protocol');
  return safeUrl;
}

async function buildArticle(client, article, context, options = {}) {
  const [blocks, cover] = await Promise.all([
    fetchBlockChildren(client, article.notionId, options.retryOptions),
    materializeCover(article.coverSource, context.mediaStore),
  ]);
  const body = (await renderChildren(blocks, context)).trim();
  if (!body) throw new Error('article body is empty');
  const excerpt = article.excerpt || generateExcerptFromBody(body, { fallback: article.title });
  if (!article.excerpt) context.generatedExcerptCount += 1;
  const normalizedArticle = {
    ...article,
    excerpt,
    cover,
  };
  delete normalizedArticle.coverSource;
  const markdown = `${serializeFrontmatter(normalizedArticle)}${body}${body ? '\n' : ''}`;
  return {
    ...normalizedArticle,
    markdown,
    hash: sha256(markdown),
    path: `posts/${normalizedArticle.slug}.md`,
  };
}

async function buildSnapshot(client, articles, options = {}) {
  const context = {
    mediaStore: createMediaStore(),
    unsupportedCounts: new Map(),
    unsafeUrlCounts: new Map(),
    generatedExcerptCount: 0,
  };
  const concurrency = options.concurrency ?? DEFAULT_SYNC_CONCURRENCY;
  const results = await mapWithConcurrency(articles, concurrency, async (article) => {
    try {
      return { ok: true, article: await buildArticle(client, article, context, options) };
    } catch (error) {
      return { ok: false, error: `Page ${maskId(article.notionId)}: content export failed: ${error.message}` };
    }
  });

  const builtArticles = [];
  const errors = [];
  for (const item of results) {
    if (item.ok) builtArticles.push(item.article);
    else errors.push(item.error);
  }

  builtArticles.sort((left, right) => right.date.localeCompare(left.date) || left.slug.localeCompare(right.slug));
  return { ...context, articles: builtArticles, errors };
}

function createManifest(snapshot) {
  const media = [...snapshot.mediaStore.files.values()]
    .map((file) => ({
      path: `media/${file.fileName}`,
      hash: file.hash,
      bytes: file.buffer.length,
      contentType: file.contentType,
    }))
    .sort((left, right) => left.path.localeCompare(right.path));

  return {
    schemaVersion: 1,
    source: 'notion',
    generatedAt: new Date().toISOString(),
    count: snapshot.articles.length,
    mediaCount: media.length,
    articles: snapshot.articles.map((article) => ({
      id: article.notionId,
      notionId: article.notionId,
      slug: article.slug,
      aliases: article.aliases,
      hash: article.hash,
      updatedAt: article.updatedAt,
      path: article.path,
    })),
    media,
  };
}

function writeSnapshot(contentDir, snapshot, manifest) {
  const parentDir = path.dirname(contentDir);
  fs.mkdirSync(parentDir, { recursive: true });
  const stageDir = fs.mkdtempSync(path.join(parentDir, `.${path.basename(contentDir)}-stage-`));
  const backupDir = path.join(parentDir, `.${path.basename(contentDir)}-backup-${process.pid}-${Date.now()}`);
  let movedExisting = false;
  let promoted = false;

  try {
    const postsDir = path.join(stageDir, 'posts');
    const mediaDir = path.join(stageDir, 'media');
    fs.mkdirSync(postsDir, { recursive: true });
    fs.mkdirSync(mediaDir, { recursive: true });

    snapshot.articles.forEach((article) => {
      fs.writeFileSync(path.join(stageDir, article.path), article.markdown, 'utf8');
    });
    snapshot.mediaStore.files.forEach((file) => {
      fs.writeFileSync(path.join(mediaDir, file.fileName), file.buffer);
    });
    fs.writeFileSync(path.join(stageDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    if (fs.existsSync(contentDir)) {
      fs.renameSync(contentDir, backupDir);
      movedExisting = true;
    }
    fs.renameSync(stageDir, contentDir);
    promoted = true;

    if (movedExisting) {
      try {
        fs.rmSync(backupDir, { recursive: true, force: true });
      } catch (error) {
        console.warn(`Snapshot published, but old snapshot cleanup failed: ${error.message}`);
      }
    }
  } catch (error) {
    if (!promoted && movedExisting && !fs.existsSync(contentDir) && fs.existsSync(backupDir)) {
      fs.renameSync(backupDir, contentDir);
    }
    throw error;
  } finally {
    if (fs.existsSync(stageDir)) fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

function printCounterSummary(label, counter) {
  if (counter.size === 0) {
    console.log(`${label}: none`);
    return;
  }
  const summary = [...counter.entries()]
    .sort((left, right) => left[0].localeCompare(right[0]))
    .map(([key, count]) => `${key}=${count}`)
    .join(', ');
  console.log(`${label}: ${summary}`);
}

function throwCollectedErrors(label, errors) {
  if (errors.length === 0) return;
  throw new Error(`${label} (${errors.length}):\n${errors.map((error) => `- ${error}`).join('\n')}`);
}

async function main() {
  ensureEnv();
  const contentDir = resolveContentDir();
  console.log(`Starting stateless Notion snapshot${DRY_RUN ? ' (dry-run)' : ''}...`);
  console.log(`Content directory: ${contentDir}`);
  console.log(`Strict unsupported blocks: ${STRICT_UNSUPPORTED_BLOCKS ? 'enabled' : 'disabled'}`);

  const client = new Client({ auth: process.env.NOTION_TOKEN });
  const database = await withNotionRetry(
    () => client.databases.retrieve({ database_id: process.env.NOTION_DATABASE_ID })
  );
  const databaseValidation = validateDatabaseSchema(database);
  databaseValidation.warnings.forEach((warning) => console.warn(`Schema warning: ${warning}`));
  throwCollectedErrors('Database schema validation failed', databaseValidation.errors);

  const statusPropertyName = resolvePropertyName(database.properties, 'Status');
  const pages = await fetchDatabasePages(client, { statusPropertyName });
  if (pages.length === 0 && !ALLOW_EMPTY_SYNC) {
    throw new Error('No published Notion pages found. Set ALLOW_EMPTY_NOTION_SYNC=1 only for an intentional empty snapshot.');
  }

  const pageValidation = validatePublishedPages(pages);
  throwCollectedErrors('Published content validation failed', pageValidation.errors);
  console.log(`Published pages validated: ${pages.length}`);

  const snapshot = await buildSnapshot(client, pageValidation.articles);
  console.log(`Excerpts generated from article bodies: ${snapshot.generatedExcerptCount}`);
  printCounterSummary('Unsupported block summary', snapshot.unsupportedCounts);
  printCounterSummary('Blocked URL summary', snapshot.unsafeUrlCounts);
  if (STRICT_UNSUPPORTED_BLOCKS && snapshot.unsupportedCounts.size > 0) {
    snapshot.errors.push('Unsupported Notion blocks are present while STRICT_UNSUPPORTED_BLOCKS=1.');
  }
  throwCollectedErrors('Content snapshot generation failed', snapshot.errors);

  const manifest = createManifest(snapshot);
  if (DRY_RUN) {
    console.log(`Dry run complete. articles=${manifest.count} media=${manifest.mediaCount} writes=0`);
    return;
  }

  writeSnapshot(contentDir, snapshot, manifest);
  console.log(`Notion snapshot published. articles=${manifest.count} media=${manifest.mediaCount}`);
  console.log(`Manifest: ${path.join(contentDir, 'manifest.json')}`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(`Notion sync failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = {
  buildArticle,
  buildSnapshot,
  createManifest,
  fetchDatabasePages,
  generateExcerptFromBody,
  downloadNotionImage,
  escapeMarkdownText,
  mapWithConcurrency,
  markdownToPlainText,
  renderBlock,
  resolveContentDir,
  richTextToMarkdown,
  sanitizeUrl,
  serializeFrontmatter,
  withNotionRetry,
  writeSnapshot,
};
