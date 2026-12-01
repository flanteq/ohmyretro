import MarkdownIt from 'markdown-it';
import {
  normalizeSummaryResult,
  parseSummaryMarkdown,
  presentSummary,
  renderSummaryMarkdown,
  renderSummaryPlainText,
  SUMMARY_MARKDOWN_PROMPT_VERSION,
  SUMMARY_MARKDOWN_SCHEMA_VERSION,
  SUMMARY_DOCUMENT_LIMITS,
} from './document';
import { AI_LIMITS } from './types';

const markdown = (text: string) =>
  presentSummary(text, SUMMARY_MARKDOWN_SCHEMA_VERSION);
describe('Versioned bounded AI summary document', () => {
  it.each(['text-sections-v1', 'future-format', undefined])(
    'keeps %s literal without guessing Markdown',
    (schema) => {
      const text = '## Plain title\n**literal**\n- [link](javascript:x)';
      expect(presentSummary(text, schema)).toEqual({
        text,
        contentFormat: 'plain_text',
        document: null,
      });
    },
  );
  it('freezes interpretation from the job prompt while retaining the exact bounded source', () => {
    const text = '## Title\r\n\r\n- **Result**';
    for (const prompt of [
      SUMMARY_MARKDOWN_PROMPT_VERSION,
      'summary-markdown-v5',
      'summary-markdown-v4',
      'summary-markdown-v3',
    ])
      expect(normalizeSummaryResult(text, prompt)).toEqual({
        text,
        resultSchemaVersion: 'limited-markdown-v1',
      });
    for (const prompt of [
      'summary-sections-v1',
      'summary-sections-v2',
      'future-prompt',
    ])
      expect(normalizeSummaryResult(text, prompt)).toEqual({
        text,
        resultSchemaVersion: 'text-sections-v1',
      });
  });
  it('normalizes relative headings and produces the same readable document for every renderer', () => {
    const text =
      '## Outcome\n\nA **stable** result.\n\n### Details\n\n- First\n- **Second**\n\n3. Third\n4. Fourth';
    const value = markdown(text);
    expect(value.contentFormat).toBe('markdown');
    expect(value.document).toEqual({
      version: 'summary-document-v1',
      blocks: [
        {
          type: 'heading',
          level: 1,
          runs: [{ type: 'text', text: 'Outcome' }],
        },
        {
          type: 'paragraph',
          runs: [
            { type: 'text', text: 'A ' },
            { type: 'strong', text: 'stable' },
            { type: 'text', text: ' result.' },
          ],
        },
        {
          type: 'heading',
          level: 2,
          runs: [{ type: 'text', text: 'Details' }],
        },
        {
          type: 'list',
          ordered: false,
          start: 1,
          items: [
            {
              blocks: [
                { type: 'paragraph', runs: [{ type: 'text', text: 'First' }] },
              ],
            },
            {
              blocks: [
                {
                  type: 'paragraph',
                  runs: [{ type: 'strong', text: 'Second' }],
                },
              ],
            },
          ],
        },
        {
          type: 'list',
          ordered: true,
          start: 3,
          items: [
            {
              blocks: [
                { type: 'paragraph', runs: [{ type: 'text', text: 'Third' }] },
              ],
            },
            {
              blocks: [
                { type: 'paragraph', runs: [{ type: 'text', text: 'Fourth' }] },
              ],
            },
          ],
        },
      ],
    });
    expect(value.text).toBe(
      'Outcome\n\nA stable result.\n\nDetails\n\n- First\n- Second\n\n3. Third\n4. Fourth',
    );
    expect(renderSummaryMarkdown(value.document!, 2)).toContain('### Outcome');
    expect(renderSummaryMarkdown(value.document!, 2)).toContain('#### Details');
    expect(renderSummaryMarkdown(value.document!, 2)).toContain('**stable**');
  });
  it.each([
    'A plain section\n\nAn ordinary paragraph.',
    '## Title\n\nParagraph.',
    '### Title\n\n* A\n* B',
    '**Outcome**\n\n- A\n- **B:** C',
    '### Title\n\n1. A\n2. **B**',
  ])(
    'supports the observed minimal syntax without requiring headings: %s',
    (source) => {
      const value = markdown(source);
      expect(value.contentFormat).toBe('markdown');
      expect(value.document).not.toBeNull();
      expect(renderSummaryPlainText(value.document!)).toBe(value.text);
    },
  );
  it.each([
    '*italic* and **bold**',
    '[label](javascript:alert(1)) and **bold**',
    '![image](https://example.invalid/pixel) and **bold**',
    '<https://example.invalid/>',
    '<b>HTML</b>',
    '<script>window.location="https://example.invalid"</script>',
    '`code` and **bold**',
    '```html\n## Inside fence\n<img src=x>\n```',
    '> Quoted **text**',
    '| A | B |\n| --- | --- |\n| **x** | y |',
    '    indented code\n    with **stars**',
    '---',
    '[ref]: https://example.invalid/',
  ])(
    'preserves unsupported source literally and never creates resource nodes: %s',
    (source) => {
      const value = markdown(source);
      expect(value.document?.blocks).toEqual([
        { type: 'paragraph', runs: [{ type: 'text', text: source }] },
      ]);
      expect(value.text).toBe(source);
      const html = new MarkdownIt().render(
        renderSummaryMarkdown(value.document!),
      );
      expect(html).not.toMatch(/<(?:a|img|script|table|code|blockquote)\b/u);
    },
  );
  it('keeps entity-looking text literal and handles escaped markers and Unicode', () => {
    const value = markdown('\\# Literal &copy; &#60; **Привет 🦊**');
    expect(value.text).toBe('# Literal &copy; &#60; Привет 🦊');
    expect(value.document?.blocks[0]).toMatchObject({
      runs: [
        { type: 'text', text: '# Literal &copy; &#60; ' },
        { type: 'strong', text: 'Привет 🦊' },
      ],
    });
    const html = new MarkdownIt().render(
      renderSummaryMarkdown(value.document!),
    );
    expect(html).toContain('&amp;copy;');
    expect(html).toContain('<strong>Привет 🦊</strong>');
  });
  it('supports three nested list levels, loose items, blank items, zero and nine-digit starts', () => {
    const source = '0. First\n   - Second\n     - Third\n\n1. Last';
    const doc = markdown(source).document!;
    expect(doc.blocks[0]).toMatchObject({
      type: 'list',
      ordered: true,
      start: 0,
    });
    expect(renderSummaryPlainText(doc)).toContain('Third');
    expect(parseSummaryMarkdown(renderSummaryMarkdown(doc))).toEqual(doc);
    const last = markdown('999999999. A\n999999999. B').document!;
    const serialized = renderSummaryMarkdown(last);
    expect(serialized).toBe('999999999. A\n999999999. B');
    expect(renderSummaryPlainText(last)).toBe('999999999. A\n1000000000. B');
    expect(parseSummaryMarkdown(serialized)).toEqual(last);
    expect(markdown('-\n- A').document).not.toBeNull();
  });
  it('retains unsupported content inside a list as one literal block', () => {
    const source = '- First\n\n  > quoted';
    expect(markdown(source).text).toBe(source);
    expect(markdown(source).document?.blocks[0]).toMatchObject({
      type: 'paragraph',
    });
  });
  it('keeps explicit hard breaks and soft wraps distinct', () => {
    const source = 'Soft\nwrap  \nhard';
    const value = markdown(source);
    expect(value.text).toBe('Soft wrap\nhard');
    expect(renderSummaryMarkdown(value.document!)).toBe('Soft wrap  \nhard');
  });
  it('keeps ordinary punctuation readable while protecting literal list markers', () => {
    const value = markdown('A / B: done.\n\n1\\. literal\n\n\\- literal');
    const serialized = renderSummaryMarkdown(value.document!);
    expect(serialized).toBe('A / B: done.\n\n1\\. literal\n\n\\- literal');
    const html = new MarkdownIt().render(serialized);
    expect(html).not.toMatch(/<(?:ol|ul)\b/u);
    expect(html).toContain('<p>1. literal</p>');
  });
  it('uses raw literal fallback for parser complexity, NUL and source limits without truncation', () => {
    const deep = '- A\n  - B\n    - C\n      - D';
    const many = Array.from(
      { length: SUMMARY_DOCUMENT_LIMITS.nodes },
      () => '- A',
    ).join('\n');
    for (const source of [
      deep,
      many,
      'NUL\0text',
      'x'.repeat(AI_LIMITS.maxResultChars + 1),
    ]) {
      expect(parseSummaryMarkdown(source)).toBeNull();
      expect(markdown(source)).toEqual({
        text: source,
        contentFormat: 'plain_text',
        document: null,
      });
    }
  });
  it('does not inflate storage and bounds plaintext projection without truncation', () => {
    const source = '\\*'.repeat(AI_LIMITS.maxResultChars / 2);
    expect(
      normalizeSummaryResult(source, SUMMARY_MARKDOWN_PROMPT_VERSION).text,
    ).toBe(source);
    expect(markdown(source).text.length).toBeLessThanOrEqual(
      AI_LIMITS.maxResultChars,
    );
    const long = '999999999. ' + 'x'.repeat(AI_LIMITS.maxResultChars - 11);
    expect(markdown(long).contentFormat).toBe('markdown');
    expect(markdown(long).text.length).toBeLessThanOrEqual(
      AI_LIMITS.maxResultChars,
    );
  });
});
