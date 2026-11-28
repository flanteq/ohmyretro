import { describe, it, expect } from 'vitest';
import { getSchema } from '@tiptap/core';
import { summaryEditorExtensions } from '../src/lib/summary-editor-extensions';
import {
  summaryToEditorDocument,
  editorToSummaryDocument,
  literalSummaryDocument,
  literalEditorText,
} from '../src/lib/summary-editor-adapter';
import codec from '../../scripts/ai-summary-document.cjs';
const paragraph = (text) => ({
  type: 'paragraph',
  runs: text ? [{ type: 'text', text }] : [],
});
const document = (...blocks) => ({ version: 'summary-document-v1', blocks });
const list = (blocks, ordered = false, start = 1) => ({
  type: 'list',
  ordered,
  start,
  items: [{ blocks }],
});
const schema = getSchema(summaryEditorExtensions());
const through = (doc) => {
  const value = schema.nodeFromJSON(summaryToEditorDocument(doc));
  value.check();
  return editorToSummaryDocument(value.toJSON());
};
describe('summary editor restricted schema and shared browser codec', () => {
  it('preserves all heading levels, bold boundary whitespace, hard breaks, starts and continuation blocks', () => {
    const doc = document(
      ...[1, 2, 3].map((level) => ({
        type: 'heading',
        level,
        runs: [{ type: 'text', text: `Level ${level}` }],
      })),
      {
        type: 'paragraph',
        runs: [
          {
            type: 'text',
            text: '  Literal &copy; <img src="https://invalid.example">\t',
          },
          { type: 'strong', text: ' bold\n 🦊 ' },
          { type: 'text', text: ' end' },
        ],
      },
      list(
        [
          paragraph('One'),
          paragraph('Continuation'),
          list([paragraph('Nested'), list([paragraph('Third')], true, 0)]),
        ],
        true,
        999999999,
      ),
      list([list([paragraph('No leading paragraph')])]),
    );
    expect(through(doc)).toEqual(doc);
    const source = codec.serializeSummaryEditV2(doc);
    expect(source).not.toBeNull();
    expect(
      codec.normalizeSummaryDocument(codec.parseSummaryEditV2(source)),
    ).toEqual(codec.normalizeSummaryDocument(doc));
  });
  it('keeps legacy markup literal with exact newlines and entity-looking text', () => {
    const text = '# literal\r\n**literal**\n[link](javascript:x) &copy;\n\n';
    const doc = literalSummaryDocument(text);
    expect(through(doc)).toEqual(doc);
    expect(literalEditorText(doc)).toBe(text);
    expect(
      literalEditorText(document({ type: 'heading', level: 1, runs: [] })),
    ).toBeNull();
  });
  it('rejects resources, marks, excess depth and NUL instead of stripping content', () => {
    expect(() =>
      editorToSummaryDocument({
        type: 'doc',
        content: [{ type: 'image', attrs: { src: 'https://invalid.example' } }],
      }),
    ).toThrow();
    expect(() =>
      editorToSummaryDocument({
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'url', marks: [{ type: 'link' }] }],
          },
        ],
      }),
    ).toThrow();
    expect(() =>
      summaryToEditorDocument(
        document(list([list([list([list([paragraph('too deep')])])])])),
      ),
    ).toThrow();
    expect(() =>
      summaryToEditorDocument(literalSummaryDocument('bad\0')),
    ).toThrow();
  });
  it('does not renumber fixed v2 headings and preserves previous v1 interpretation', () => {
    expect(
      codec.parseSummarySource('### Alone', 'limited_markdown_v1').blocks[0]
        .level,
    ).toBe(1);
    expect(
      codec.parseSummarySource('### Alone', 'limited_markdown_edit_v2')
        .blocks[0].level,
    ).toBe(3);
    expect(codec.parseSummarySource('# Literal', 'plain_text')).toEqual(
      literalSummaryDocument('# Literal'),
    );
  });
});
