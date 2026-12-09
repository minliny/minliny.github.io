'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { marked } = require('marked');
const hljs = require('highlight.js');
const sanitizeHtml = require('sanitize-html');
const { escapeHtml, decodeHtmlEntities } = require('./utils');
const { resolveMediaDimensions } = require('./assets');

let optionalKatex = null;
try {
  optionalKatex = require('katex');
} catch (_error) {
  optionalKatex = null;
}

/** Validate and normalize content-relative or external link/image URLs. */
function safeContentUrl(rawValue, context) {
  const value = String(rawValue || '').trim();
  if (!value) return null;
  if (value.startsWith('#')) return value;

  const mediaMatch = value.match(/^(?:\.\.\/)?media\/([a-f0-9]{64}\.[a-z0-9]+)$/i);
  if (mediaMatch) {
    const mediaName = mediaMatch[1];
    const sourcePath = path.join(context.contentDir, 'media', mediaName);
    if (!fs.existsSync(sourcePath) || !fs.statSync(sourcePath).isFile()) {
      throw new Error(`Referenced media does not exist: ${sourcePath}`);
    }
    context.referencedMedia.add(mediaName);
    return `${context.rootPrefix}media/${mediaName}`;
  }

  if (/^https?:\/\//i.test(value)) return value;
  if (context.kind === 'link' && /^mailto:/i.test(value)) return value;
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('//')) return null;
  if (value.includes('\\') || value.split('/').includes('..')) return null;
  return value;
}

/** Estimate reading duration in minutes from CJK character and word counts. */
function estimateReadingMinutes(markdownText) {
  const plain = String(markdownText || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ');
  const cjkCount = (plain.match(/[\u4e00-\u9fff]/g) || []).length;
  const wordCount = (plain.replace(/[\u4e00-\u9fff]/g, ' ').match(/[A-Za-z0-9_]+/g) || []).length;
  return Math.max(1, Math.round(cjkCount / 350 + wordCount / 200));
}

/**
 * Extract standalone block math (`$$ ... $$`) outside fenced code blocks so
 * formulas render in a dedicated block instead of leaking raw `$$` delimiters.
 */
function extractMathBlocks(markdown) {
  const lines = String(markdown || '').split('\n');
  const output = [];
  const mathBlocks = [];
  let fence = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!fence) {
        fence = { char: marker[0], length: marker.length };
      } else if (marker[0] === fence.char && marker.length >= fence.length && line.trim() === marker) {
        fence = null;
      }
      output.push(line);
      continue;
    }

    if (!fence && line.trim() === '$$') {
      let closingIndex = -1;
      for (let j = i + 1; j < lines.length; j += 1) {
        if (lines[j].trim() === '$$') {
          closingIndex = j;
          break;
        }
      }
      if (closingIndex !== -1) {
        const expression = lines.slice(i + 1, closingIndex).join('\n').trim();
        if (expression) {
          const token = `MOZHUMATHBLOCK${mathBlocks.length}END`;
          mathBlocks.push({ token, expression });
          output.push('', token, '');
          i = closingIndex;
          continue;
        }
      }
    }

    output.push(line);
  }

  return { markdown: output.join('\n'), mathBlocks };
}

function renderMathBlockHtml(expression) {
  if (optionalKatex) {
    try {
      const rendered = optionalKatex.renderToString(decodeHtmlEntities(expression), {
        displayMode: true,
        throwOnError: false,
        trust: false,
        output: 'html',
      });
      return `<figure class="math-block" role="math">${rendered}</figure>`;
    } catch (_error) {
      // Fallback to safe preformatted source block below.
    }
  }
  return `<figure class="math-block" role="math"><pre class="math-source"><code>${escapeHtml(decodeHtmlEntities(expression))}</code></pre></figure>`;
}

/** Render article Markdown into sanitized HTML and extract heading metadata for TOC. */
function renderMarkdown(article, contentDir, rootPrefix, referencedMedia, dimensionCache) {
  const renderer = new marked.Renderer();
  const headings = [];

  renderer.code = (code, infoString) => {
    const rawCode = typeof code === 'object' ? String(code.text || '') : String(code || '');
    const requestedLanguage = typeof infoString === 'object'
      ? String(infoString.lang || '')
      : String(infoString || '').trim().split(/\s+/)[0];
    const language = requestedLanguage && hljs.getLanguage(requestedLanguage)
      ? requestedLanguage
      : 'plaintext';
    const highlighted = hljs.highlight(rawCode, { language }).value;
    const langAttribute = language !== 'plaintext' ? ` data-lang="${escapeHtml(language)}"` : '';
    return `<div class="code-block"${langAttribute}><button class="copy-btn" type="button" data-default-label="复制" aria-label="复制代码">复制</button><pre><code class="hljs language-${escapeHtml(language)}">${highlighted}</code></pre></div>`;
  };

  renderer.heading = (text, level) => {
    const renderedText = typeof text === 'object' ? String(text.text || '') : String(text || '');
    const headingLevel = typeof text === 'object' ? Number(text.depth || level) : Number(level);
    if (headingLevel === 2 || headingLevel === 3) {
      const id = `sec-${headings.length + 1}`;
      const plainText = decodeHtmlEntities(renderedText.replace(/<[^>]+>/g, '')).trim();
      headings.push({ level: headingLevel, id, text: plainText });
      return `<h${headingLevel} id="${id}">${renderedText}</h${headingLevel}>\n`;
    }
    return `<h${headingLevel}>${renderedText}</h${headingLevel}>\n`;
  };

  renderer.table = (header, body) => {
    return `<div class="table-wrap"><table><thead>${header}</thead><tbody>${body}</tbody></table></div>\n`;
  };

  renderer.link = (href, title, text) => {
    const safeHref = safeContentUrl(href, {
      contentDir,
      rootPrefix,
      referencedMedia,
      kind: 'link',
    });
    if (!safeHref) return text;
    const titleAttribute = title ? ` title="${escapeHtml(title)}"` : '';
    const externalAttributes = /^https?:\/\//i.test(safeHref)
      ? ' target="_blank" rel="noopener noreferrer"'
      : '';
    return `<a href="${escapeHtml(safeHref)}"${titleAttribute}${externalAttributes}>${text}</a>`;
  };

  renderer.image = (href, title, text) => {
    const safeSrc = safeContentUrl(href, {
      contentDir,
      rootPrefix,
      referencedMedia,
      kind: 'image',
    });
    if (!safeSrc) return '';
    const titleAttribute = title ? ` title="${escapeHtml(title)}"` : '';
    const dims = resolveMediaDimensions(href, contentDir, dimensionCache);
    const sizeAttributes = dims ? ` width="${dims.width}" height="${dims.height}"` : '';
    return `<img src="${escapeHtml(safeSrc)}" alt="${escapeHtml(text || '')}"${titleAttribute}${sizeAttributes} loading="lazy" decoding="async">`;
  };

  const extracted = extractMathBlocks(article.body);
  let rendered = marked.parse(extracted.markdown, {
    renderer,
    gfm: true,
    breaks: false,
    pedantic: false,
  });

  for (const block of extracted.mathBlocks) {
    const mathHtml = renderMathBlockHtml(block.expression);
    rendered = rendered
      .replace(`<p>${block.token}</p>`, mathHtml)
      .replace(block.token, mathHtml);
  }

  const html = sanitizeHtml(rendered, {
    allowedTags: [
      ...sanitizeHtml.defaults.allowedTags,
      'img', 'h1', 'h2', 'del', 'figure', 'figcaption', 'button', 'div', 'span',
    ],
    allowedAttributes: {
      a: ['href', 'name', 'target', 'rel', 'title'],
      img: ['src', 'alt', 'title', 'loading', 'decoding', 'width', 'height'],
      code: ['class'],
      div: ['class', 'data-lang'],
      figure: ['class', 'role'],
      pre: ['class'],
      span: ['class'],
      button: ['class', 'type', 'aria-label', 'data-default-label'],
      h1: ['id'],
      h2: ['id'],
      h3: ['id'],
      h4: ['id'],
      h5: ['id'],
      h6: ['id'],
      th: ['scope'],
      td: ['colspan', 'rowspan'],
    },
    allowedSchemes: ['http', 'https', 'mailto'],
    allowProtocolRelative: false,
    enforceHtmlBoundary: true,
  });

  // Protect mailto links against Cloudflare Email Obfuscation rewriting so HTML hashes remain stable.
  const protectedHtml = html.replace(
    /<a\b[^>]*\bhref\s*=\s*["']mailto:[^"']*["'][^>]*>[\s\S]*?<\/a>/gi,
    (match) => `<!--email_off-->${match}<!--/email_off-->`
  );

  return { html: protectedHtml, headings };
}

module.exports = {
  safeContentUrl,
  estimateReadingMinutes,
  extractMathBlocks,
  renderMarkdown,
};
