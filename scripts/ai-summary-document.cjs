'use strict';
var __importDefault =
  (this && this.__importDefault) ||
  function (mod) {
    return mod && mod.__esModule ? mod : { default: mod };
  };
Object.defineProperty(exports, '__esModule', { value: true });
exports.SUMMARY_DOCUMENT_LIMITS =
  exports.SUMMARY_PLAIN_SCHEMA_VERSION =
  exports.SUMMARY_MARKDOWN_SCHEMA_VERSION =
  exports.SUMMARY_MARKDOWN_PROMPT_VERSION =
    void 0;
exports.withinTextLimit = withinTextLimit;
exports.parseSummaryMarkdown = parseSummaryMarkdown;
exports.renderSummaryPlainText = renderSummaryPlainText;
exports.renderSummaryMarkdown = renderSummaryMarkdown;
exports.presentSummary = presentSummary;
exports.normalizeSummaryResult = normalizeSummaryResult;
const markdown_it_1 = __importDefault(require('markdown-it'));
const AI_LIMITS = { maxResultChars: 131072, maxResponseBytes: 1048576 };
const utf8Bytes = (text) => new TextEncoder().encode(text).length;
exports.SUMMARY_MARKDOWN_PROMPT_VERSION = 'summary-markdown-v6';
exports.SUMMARY_MARKDOWN_SCHEMA_VERSION = 'limited-markdown-v1';
exports.SUMMARY_PLAIN_SCHEMA_VERSION = 'text-sections-v1';
exports.SUMMARY_DOCUMENT_LIMITS = Object.freeze({
  nodes: 4096,
  listDepth: 3,
  parserNesting: 32,
  orderedStart: 999999999,
});
// HTML is tokenized only so the whole unsupported source block/paragraph can be
// retained literally. No HTML renderer, URL loader or browser parser is used.
const parser = new markdown_it_1.default({
  html: true,
  linkify: false,
  typographer: false,
  maxNesting: exports.SUMMARY_DOCUMENT_LIMITS.parserNesting,
});
// Reference definitions otherwise disappear without emitting a token. Entity
// decoding would change literal user text such as "&copy;" into another string.
parser.disable(['reference', 'entity']);
// Even rejected link schemes must become unsupported link tokens, so their
// entire original paragraph stays literal. This parser never renders or opens
// those URLs; its only consumers are the whitelist projection below.
parser.validateLink = () => true;
const editParser = new markdown_it_1.default({
  html: true,
  linkify: false,
  typographer: false,
  maxNesting: exports.SUMMARY_DOCUMENT_LIMITS.parserNesting,
});
editParser.disable(['reference']);
editParser.validateLink = () => true;
function withinTextLimit(text) {
  return (
    !text.includes('\0') &&
    [...text].length <= AI_LIMITS.maxResultChars &&
    utf8Bytes(text) <= AI_LIMITS.maxResponseBytes
  );
}
function literal(text) {
  return {
    type: 'paragraph',
    runs: text ? [{ type: 'text', text }] : [],
  };
}
function runs(token) {
  const result = [];
  let strong = false;
  for (const child of token.children ?? []) {
    if (child.type === 'strong_open' && !strong) {
      strong = true;
      continue;
    }
    if (child.type === 'strong_close' && strong) {
      strong = false;
      continue;
    }
    const value =
      child.type === 'text'
        ? child.content
        : child.type === 'softbreak'
          ? ' '
          : child.type === 'hardbreak'
            ? '\n'
            : null;
    // A paragraph containing unsupported inline markup remains fully literal,
    // including links, images, italic, code, HTML and their original delimiters.
    if (value === null) return literal(token.content).runs;
    if (!value) continue;
    const type = strong ? 'strong' : 'text';
    const previous = result[result.length - 1];
    if (previous?.type === type) previous.text += value;
    else result.push({ type, text: value });
  }
  return strong ? literal(token.content).runs : result;
}
function parseSummaryMarkdown(source) {
  return parseSummary(source, false);
}
function parseSummary(source, fixed) {
  if (!withinTextLimit(source)) return null;
  try {
    const tokens = (fixed ? editParser : parser).parse(source, {});
    const lines = source.replace(/\r\n?/gu, '\n').split('\n');
    const headingLevels = tokens
      .filter((token) => token.type === 'heading_open' && token.level === 0)
      .map((token) => Number(token.tag.slice(1)));
    const firstLevel = headingLevels.length ? Math.min(...headingLevels) : 1;
    const endOf = (start) => {
      if (tokens[start].nesting !== 1) return start + 1;
      let nesting = 1;
      for (let i = start + 1; i < tokens.length; i++) {
        nesting += tokens[i].nesting;
        if (!nesting) return i + 1;
      }
      throw new Error('Invalid summary tokens');
    };
    const raw = (token) => {
      if (!token.map) throw new Error('Unmapped summary block');
      return lines.slice(token.map[0], token.map[1]).join('\n');
    };
    const paragraph = (index) => ({
      type: 'paragraph',
      runs: runs(tokens[index + 1]),
    });
    const list = (index, depth) => {
      if (depth > exports.SUMMARY_DOCUMENT_LIMITS.listDepth)
        throw new Error('Summary list depth');
      const token = tokens[index];
      const ordered = token.type === 'ordered_list_open';
      const start = ordered ? Number(token.attrGet('start') ?? 1) : 1;
      if (
        !Number.isInteger(start) ||
        start < 0 ||
        start > exports.SUMMARY_DOCUMENT_LIMITS.orderedStart
      )
        throw new Error('Summary list start');
      const items = [];
      const end = endOf(index);
      for (let i = index + 1; i < end - 1; ) {
        if (tokens[i].type !== 'list_item_open')
          throw new Error('Unsupported summary list');
        const itemEnd = endOf(i);
        const blocks = [];
        for (let j = i + 1; j < itemEnd - 1; ) {
          const child = tokens[j];
          if (child.type === 'paragraph_open') blocks.push(paragraph(j));
          else if (
            child.type === 'bullet_list_open' ||
            child.type === 'ordered_list_open'
          )
            blocks.push(list(j, depth + 1));
          else throw new Error('Unsupported summary list block');
          j = endOf(j);
        }
        items.push({ blocks: blocks.length ? blocks : [literal('')] });
        i = itemEnd;
      }
      if (!items.length) throw new Error('Empty summary list');
      return { type: 'list', ordered, start, items };
    };
    const document = {
      version: 'summary-document-v1',
      blocks: [],
    };
    for (let i = 0; i < tokens.length; ) {
      const token = tokens[i];
      if (token.type === 'paragraph_open') document.blocks.push(paragraph(i));
      else if (token.type === 'heading_open')
        document.blocks.push(
          fixed && Number(token.tag.slice(1)) > 3
            ? literal(raw(token))
            : {
                type: 'heading',
                level: Math.min(
                  3,
                  Math.max(
                    1,
                    Number(token.tag.slice(1)) - (fixed ? 1 : firstLevel) + 1,
                  ),
                ),
                runs: runs(tokens[i + 1]),
              },
        );
      else if (
        token.type === 'bullet_list_open' ||
        token.type === 'ordered_list_open'
      ) {
        try {
          document.blocks.push(list(i, 1));
        } catch (error) {
          if (error instanceof Error && error.message === 'Summary list depth')
            throw error;
          document.blocks.push(literal(raw(token)));
        }
      } else document.blocks.push(literal(raw(token)));
      i = endOf(i);
    }
    let nodes = 1;
    let characters = 0;
    let bytes = 0;
    const count = (blocks) => {
      for (const block of blocks) {
        if (++nodes > exports.SUMMARY_DOCUMENT_LIMITS.nodes)
          throw new Error('Summary nodes');
        if (block.type === 'list') {
          for (const item of block.items) {
            if (++nodes > exports.SUMMARY_DOCUMENT_LIMITS.nodes)
              throw new Error('Summary nodes');
            count(item.blocks);
          }
        } else {
          for (const run of block.runs) {
            nodes++;
            characters += [...run.text].length;
            bytes += utf8Bytes(run.text);
            if (
              nodes > exports.SUMMARY_DOCUMENT_LIMITS.nodes ||
              characters > AI_LIMITS.maxResultChars ||
              bytes > AI_LIMITS.maxResponseBytes
            )
              throw new Error('Summary nodes');
          }
        }
      }
    };
    count(document.blocks);
    return document;
  } catch {
    return null;
  }
}
function renderSummaryPlainText(document) {
  const render = (blocks, indent = '') =>
    blocks
      .map((block) => {
        if (block.type !== 'list')
          return (
            indent +
            block.runs
              .map((run) => run.text)
              .join('')
              .replace(/\n/gu, `\n${indent}`)
          );
        return block.items
          .map((item, index) => {
            const marker = block.ordered ? `${block.start + index}. ` : '- ';
            const text = render(
              item.blocks,
              indent + ' '.repeat(marker.length),
            );
            return indent + marker + text.slice(indent.length + marker.length);
          })
          .join('\n');
      })
      .join('\n\n');
  return render(document.blocks);
}
function escapeMarkdown(text) {
  // Escape syntax and entity-looking text, keeping ordinary prose punctuation
  // readable in the Markdown source as well as its rendered presentation.
  return text.replace(
    /&(?=(?:#[0-9]+|#x[0-9a-f]+|[a-z][a-z0-9]+);)|[\\`*_[\]<>~|#]/giu,
    '\\$&',
  );
}
function protectParagraph(value) {
  return value
    .replace(
      /(^|\n)([ \t])/gu,
      (_match, prefix, space) => prefix + (space === ' ' ? '&#32;' : '&#9;'),
    )
    .replace(/(^|\n)([-+](?=\s|$)|[-=]+(?=\n|$))/gu, '$1\\$2')
    .replace(/(^|\n)(\d{1,9})([.)])(?=\s|$)/gu, '$1$2\\$3');
}
function orderedMarker(start, index) {
  const ordinal = start + index;
  // CommonMark only recognizes up to nine digits in a source list marker. The
  // renderer still counts subsequent items from the valid initial start value.
  return `${ordinal <= exports.SUMMARY_DOCUMENT_LIMITS.orderedStart ? ordinal : start}. `;
}
function renderSummaryMarkdown(document, headingOffset = 0) {
  const inline = (values) =>
    values
      .map((run) => {
        const value = escapeMarkdown(run.text).replace(/\n/gu, '  \n');
        return run.type === 'strong' ? `**${value}**` : value;
      })
      .join('');
  const render = (blocks) =>
    blocks
      .map((block) => {
        if (block.type === 'heading')
          return `${'#'.repeat(Math.max(1, Math.min(6, block.level + headingOffset)))} ${inline(block.runs)}`;
        if (block.type === 'paragraph')
          return protectParagraph(inline(block.runs));
        return block.items
          .map((item, index) => {
            const marker = block.ordered
              ? orderedMarker(block.start, index)
              : '- ';
            const content = render(item.blocks).split('\n');
            return (
              marker +
              content
                .map((line, lineIndex) =>
                  lineIndex ? ' '.repeat(marker.length) + line : line,
                )
                .join('\n')
            );
          })
          .join('\n');
      })
      .join('\n\n');
  return render(document.blocks);
}
function presentSummary(text, schemaVersion) {
  if (
    schemaVersion === exports.SUMMARY_MARKDOWN_SCHEMA_VERSION ||
    schemaVersion === 'limited-markdown-edit-v2'
  ) {
    const document =
      schemaVersion === 'limited-markdown-edit-v2'
        ? parseSummaryEditV2(text)
        : parseSummaryMarkdown(text);
    if (document) {
      const plain = renderSummaryPlainText(document);
      return {
        text: withinTextLimit(plain) ? plain : text,
        contentFormat: 'markdown',
        document,
      };
    }
  }
  return { text, contentFormat: 'plain_text', document: null };
}
function normalizeSummaryResult(text, promptVersion) {
  // Preserve the source losslessly: serializing escaped Markdown can inflate a
  // valid response beyond the established database character limit.
  return {
    text,
    resultSchemaVersion:
      promptVersion === exports.SUMMARY_MARKDOWN_PROMPT_VERSION ||
      promptVersion === 'summary-markdown-v5' ||
      promptVersion === 'summary-markdown-v4' ||
      promptVersion === 'summary-markdown-v3'
        ? exports.SUMMARY_MARKDOWN_SCHEMA_VERSION
        : exports.SUMMARY_PLAIN_SCHEMA_VERSION,
  };
}

// Editor source schemas are separate from the stable presentation node schema.
exports.SUMMARY_EDIT_SCHEMA_VERSION = 'limited-markdown-edit-v2';
function sourceFormat(schema) {
  return schema === 'limited-markdown-edit-v2'
    ? 'limited_markdown_edit_v2'
    : schema === 'limited-markdown-v1'
      ? 'limited_markdown_v1'
      : 'plain_text';
}
function sourceSchema(format) {
  if (format === 'plain_text') return 'text-sections-v1';
  if (format === 'limited_markdown_v1') return 'limited-markdown-v1';
  if (format === 'limited_markdown_edit_v2') return 'limited-markdown-edit-v2';
  throw new Error('AI_DOCUMENT_INVALID');
}
function parseSummaryEditV2(source) {
  return parseSummary(source, true);
}
function parseSummarySource(source, format) {
  if (typeof source !== 'string' || !withinTextLimit(source)) return null;
  if (format === 'limited_markdown_edit_v2') return parseSummaryEditV2(source);
  if (format === 'limited_markdown_v1') return parseSummaryMarkdown(source);
  if (format === 'plain_text')
    return {
      version: 'summary-document-v1',
      blocks: [
        {
          type: 'paragraph',
          runs: source ? [{ type: 'text', text: source }] : [],
        },
      ],
    };
  return null;
}
function normalizeSummaryDocument(value) {
  let nodes = 1,
    chars = 0,
    bytes = 0;
  const shape = (v, keys) =>
    v &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    Object.keys(v).length === keys.length &&
    keys.every((k) => Object.hasOwn(v, k));
  const fail = () => {
    throw new Error('AI_DOCUMENT_INVALID');
  };
  const count = () => {
    if (++nodes > exports.SUMMARY_DOCUMENT_LIMITS.nodes) fail();
  };
  function blocks(values, depth = 0) {
    if (!Array.isArray(values) || values.length > 4096) fail();
    return values.map((b) => {
      count();
      if (b?.type === 'list') {
        if (
          !shape(b, ['type', 'ordered', 'start', 'items']) ||
          depth >= 3 ||
          typeof b.ordered !== 'boolean' ||
          !Number.isInteger(b.start) ||
          b.start < 0 ||
          b.start > 999999999 ||
          (!b.ordered && b.start !== 1) ||
          !Array.isArray(b.items) ||
          !b.items.length ||
          b.items.length > 4096
        )
          fail();
        return {
          type: 'list',
          ordered: b.ordered,
          start: b.start,
          items: b.items.map((item) => {
            count();
            if (
              !shape(item, ['blocks']) ||
              !Array.isArray(item.blocks) ||
              !item.blocks.length
            )
              fail();
            return { blocks: blocks(item.blocks, depth + 1) };
          }),
        };
      }
      if (
        !(b?.type === 'paragraph' && shape(b, ['type', 'runs'])) &&
        !(
          b?.type === 'heading' &&
          !depth &&
          shape(b, ['type', 'level', 'runs']) &&
          [1, 2, 3].includes(b.level)
        )
      )
        fail();
      if (!Array.isArray(b.runs) || b.runs.length > 4096) fail();
      const values = [];
      for (const r of b.runs) {
        count();
        if (
          !shape(r, ['type', 'text']) ||
          !['text', 'strong'].includes(r.type) ||
          typeof r.text !== 'string' ||
          r.text.includes('\0')
        )
          fail();
        chars += [...r.text].length;
        bytes += utf8Bytes(r.text);
        if (chars > 131072 || bytes > 1048576) fail();
        if (!r.text) continue;
        const last = values[values.length - 1];
        if (last?.type === r.type) last.text += r.text;
        else values.push({ type: r.type, text: r.text });
      }
      return b.type === 'heading'
        ? { type: 'heading', level: b.level, runs: values }
        : { type: 'paragraph', runs: values };
    });
  }
  try {
    if (
      !shape(value, ['version', 'blocks']) ||
      value.version !== 'summary-document-v1'
    )
      return null;
    return { version: 'summary-document-v1', blocks: blocks(value.blocks) };
  } catch {
    return null;
  }
}
function editorMarkdown(document, headingOffset = 0) {
  const entity = (c) => `&#${c.codePointAt(0)};`;
  const inline = (values, heading = false) => {
    const text = values.map((r) => r.text).join('');
    const spaces = new Set();
    // Markdown trims boundary whitespace, including spaces beside hard breaks.
    // Preserve only that whitespace as entities; ordinary prose stays readable.
    for (const match of text.matchAll(/^[ \t]+|[ \t]+$/gmu))
      for (let i = 0; i < match[0].length; i++) spaces.add(match.index + i);
    const breaks = new Set();
    const lines = text.split('\n');
    let offset = 0;
    for (let i = 0; i < lines.length - 1; i++) {
      offset += lines[i].length;
      // An empty physical line or a heading break would split the AST block.
      if (!heading && lines[i].trim() && lines[i + 1].trim())
        breaks.add(offset);
      offset++;
    }
    offset = 0;
    const parts = values.map((r) => {
      const start = offset;
      offset += r.text.length;
      return { run: r, start, forced: new Set(), conservative: false };
    });
    const encode = (part) => {
      const { run, start, forced, conservative } = part;
      const first = run.text.length - run.text.trimStart().length;
      const last = run.text.trimEnd().length;
      const value = run.text.replace(/[\s\S]/gu, (c, at) => {
        if (
          forced.has(at) ||
          (run.type === 'strong' && (at < first || at >= last)) ||
          (conservative && /[&<>\\`*_\[\]~|#!+=\-().:\t\r\n]/u.test(c))
        )
          return entity(c);
        if (c === '\n') return breaks.has(start + at) ? '\\\n' : entity(c);
        if (c === '\r' || c === '\t' || spaces.has(start + at))
          return entity(c);
        if (c === '&')
          return /^(?:#[0-9]+|#x[0-9a-f]+|[a-z][a-z0-9]+);/iu.test(
            run.text.slice(at + 1),
          )
            ? '\\&'
            : c;
        return /[<>\\`*_\[\]~|#]/u.test(c) ? '\\' + c : c;
      });
      return run.type === 'strong' ? `**${value}**` : value;
    };
    const encoded = parts.map(encode);
    const matches = (from, to) =>
      JSON.stringify(
        runs(editParser.parseInline(encoded.slice(from, to).join(''), {})[0]),
      ) === JSON.stringify(values.slice(from, to));
    // Entity-looking whitespace and literal punctuation can change CommonMark
    // bold flanking. Protect only the affected bold run and its adjacent edges.
    for (let i = 0; i < parts.length; i++) {
      if (parts[i].run.type !== 'strong') continue;
      const from = Math.max(0, i - 1),
        to = Math.min(parts.length, i + 2);
      if (matches(from, to)) continue;
      if (i) {
        const previous = parts[i - 1].run.text;
        parts[i - 1].forced.add(previous.length - [...previous].at(-1).length);
      }
      if (i + 1 < parts.length) parts[i + 1].forced.add(0);
      const refresh = () => {
        for (let j = from; j < to; j++) {
          encoded[j] = encode(parts[j]);
        }
      };
      refresh();
      if (!matches(from, to)) {
        parts[i].conservative = true;
        refresh();
      }
    }
    return encoded.join('');
  };
  const render = (blocks) =>
    blocks
      .map((b) => {
        if (b.type === 'heading')
          return (
            '#'.repeat(Math.max(1, Math.min(6, b.level + headingOffset))) +
            ' ' +
            inline(b.runs, true)
          );
        if (b.type === 'paragraph') return protectParagraph(inline(b.runs));
        return b.items
          .map((item, index) => {
            const marker = b.ordered ? orderedMarker(b.start, index) : '- ';
            const content = render(item.blocks).split('\n');
            return (
              marker +
              content
                .map((line, i) => (i ? ' '.repeat(marker.length) + line : line))
                .join('\n')
            );
          })
          .join('\n');
      })
      .join('\n\n');
  return render(document.blocks);
}
function serializeSummaryEditV2(value) {
  const document = normalizeSummaryDocument(value);
  if (!document) return null;
  const source = editorMarkdown(document);
  if (!withinTextLimit(source)) return null;
  const parsed = normalizeSummaryDocument(parseSummaryEditV2(source));
  return parsed && JSON.stringify(parsed) === JSON.stringify(document)
    ? source
    : null;
}
exports.sourceFormat = sourceFormat;
exports.sourceSchema = sourceSchema;
exports.parseSummaryEditV2 = parseSummaryEditV2;
exports.parseSummarySource = parseSummarySource;
exports.normalizeSummaryDocument = normalizeSummaryDocument;
exports.serializeSummaryEditV2 = serializeSummaryEditV2;
// Export Markdown shares corrected escaping; plain text and PDF use the same AST.
exports.renderSummaryEditMarkdown = (document, headingOffset = 0) =>
  editorMarkdown(document, headingOffset);
