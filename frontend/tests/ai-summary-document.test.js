import { describe, expect, it } from 'vitest';
import { h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import AiSummaryContent from '../src/components/AiSummaryContent.vue';
import {
  SUMMARY_DOCUMENT_VERSION,
  SUMMARY_MAX_CHARS,
  summaryPresentation,
  validSummaryDocument,
} from '../src/lib/ai-summary-document';

const text = (value) => ({ type: 'text', text: value });
const paragraph = (value = 'Synthetic team observation') => ({
  type: 'paragraph',
  runs: [text(value)],
});
const heading = (level, value = 'Team outcomes') => ({
  type: 'heading',
  level,
  runs: [text(value)],
});
const list = (blocks, ordered = false, start = 1) => ({
  type: 'list',
  ordered,
  start,
  items: [{ blocks }],
});
const document = (...blocks) => ({
  version: SUMMARY_DOCUMENT_VERSION,
  blocks,
});
const result = (doc, fallback = 'Readable literal fallback') => ({
  contentFormat: 'markdown',
  document: doc,
  text: fallback,
});
const render = (saved) =>
  renderToString(h(AiSummaryContent, { result: saved }));

describe('AI Summary restricted document presentation', () => {
  it('renders relative headings, duplicate sections, strong text and multiline paragraphs in source order', async () => {
    const html = await render(
      result(
        document(
          heading(1, 'Выводы'),
          { type: 'paragraph', runs: [{ type: 'strong', text: 'Важно' }] },
          paragraph('Первая строка\nВторая строка'),
          heading(2, 'Подробности'),
          heading(3, 'Следующий шаг'),
          heading(1, 'Выводы'),
        ),
      ),
    );
    expect(html).toContain('<h4>Выводы</h4>');
    expect(html).toContain('<p><strong>Важно</strong></p>');
    expect(html).toContain('<p>Первая строка\nВторая строка</p>');
    expect(html).toContain('<h5>Подробности</h5>');
    expect(html).toContain('<h6>Следующий шаг</h6>');
    expect(html.match(/<h4>Выводы<\/h4>/g)).toHaveLength(2);
    expect(html.indexOf('Важно')).toBeLessThan(html.indexOf('Подробности'));
    expect(html).not.toMatch(/<h[123]\b/);
  });

  it('preserves ordered starts, nested lists and continuation paragraphs within one item', async () => {
    const html = await render(
      result(
        document(
          list(
            [
              paragraph('First step'),
              paragraph('Continuation of the same step'),
              list([paragraph('Nested detail')]),
            ],
            true,
            7,
          ),
        ),
      ),
    );
    expect(html).toContain(
      '<ol start="7"><li><p>First step</p><p>Continuation of the same step</p><ul><li><p>Nested detail</p></li></ul></li></ol>',
    );
    expect(validSummaryDocument(document(list([paragraph()], true, 0)))).toBe(
      true,
    );
    expect(
      validSummaryDocument(document(list([paragraph()], true, 999999999))),
    ).toBe(true);
  });

  it('escapes resource syntax and HTML in every supported text run without creating elements or attributes', async () => {
    const attack =
      '<img src="https://invalid.example/a" onerror="alert(1)"> [link](javascript:alert(1)) ![image](https://invalid.example/b)';
    const html = await render(
      result(
        document(heading(1, attack), {
          type: 'paragraph',
          runs: [{ type: 'strong', text: attack }],
        }),
      ),
    );
    expect(html).toContain('&lt;img');
    expect(html).toContain('[link](javascript:alert(1))');
    expect(html).toContain('<strong>&lt;img');
    expect(html).not.toMatch(/<(?:img|a|script|iframe)\b/);
  });

  it.each([undefined, 'plain_text', 'future-format'])(
    'keeps legacy/unsupported format %s literal despite Markdown-like content and an attached document',
    async (contentFormat) => {
      const literal =
        '# Literal heading\n**Literal emphasis**\n<svg onload="x">';
      const html = await render({
        ...result(document(heading(1, 'Must not render')), literal),
        contentFormat,
      });
      expect(html).toContain('<pre class="ai-summary-text"># Literal heading');
      expect(html).toContain('**Literal emphasis**');
      expect(html).toContain('&lt;svg');
      expect(html).not.toContain('<h4>');
    },
  );

  it.each([
    null,
    { version: 'future-document', blocks: [] },
    document({ type: 'image', src: 'https://invalid.example' }),
    document({ ...paragraph(), href: 'https://invalid.example' }),
    document({ type: 'paragraph', runs: [{ type: 'link', text: 'Link' }] }),
    document({ type: 'paragraph', runs: [text('')] }),
    document(paragraph('NUL\0text')),
    document(heading(4)),
    document(heading('1')),
    document(list([heading(1)])),
    document(list([], true)),
    document({ ...list([paragraph()]), items: [] }),
    document(list([paragraph()], false, 2)),
    document(list([paragraph()], true, -1)),
    document(list([paragraph()], true, 1000000000)),
    document(list([paragraph()], true, 1.5)),
  ])('falls back as a whole for malformed or unknown AST %#', async (doc) => {
    expect(validSummaryDocument(doc)).toBe(false);
    const html = await render(result(doc, 'Literal **fallback** <script>'));
    expect(html).toContain(
      '<pre class="ai-summary-text">Literal **fallback** &lt;script&gt;</pre>',
    );
    expect(html).not.toContain('ai-summary-document');
  });

  it('bounds total nodes including document, list items and runs, and rejects only beyond the cap', () => {
    const doc = document(
      ...Array.from({ length: 2047 }, () => paragraph('x')),
      { type: 'paragraph', runs: [] },
    );
    expect(validSummaryDocument(doc)).toBe(true); // 1 + 2047 * 2 + 1
    doc.blocks.push({ type: 'paragraph', runs: [] });
    expect(validSummaryDocument(doc)).toBe(false);
    const items = document({
      type: 'list',
      ordered: false,
      start: 1,
      items: Array.from({ length: 1365 }, () => ({
        blocks: [{ type: 'paragraph', runs: [] }],
      })),
    });
    // Each item and its empty paragraph count independently.
    expect(validSummaryDocument(items)).toBe(true);
    items.blocks[0].items.push(
      ...Array.from({ length: 700 }, () => ({
        blocks: [{ type: 'paragraph', runs: [] }],
      })),
    );
    expect(validSummaryDocument(items)).toBe(false);
  });

  it('accepts three list levels and rejects a fourth rather than silently dropping content', () => {
    const nested = list([list([list([paragraph()])])]);
    expect(validSummaryDocument(document(nested))).toBe(true);
    expect(validSummaryDocument(document(list([nested])))).toBe(false);
  });

  it('caps cumulative Unicode text across runs and bounds malformed fallback without breaking emoji', () => {
    const first = '🧩'.repeat(SUMMARY_MAX_CHARS - 1);
    expect(
      validSummaryDocument(document(paragraph(first), paragraph('x'))),
    ).toBe(true);
    expect(
      validSummaryDocument(document(paragraph(first), paragraph('xy'))),
    ).toBe(false);
    const shown = summaryPresentation({ text: first + '🧩extra' });
    expect(Array.from(shown.text)).toHaveLength(SUMMARY_MAX_CHARS);
    expect(shown.text.endsWith('🧩')).toBe(true);
    expect(shown.document).toBe(null);
  });

  it('accepts empty documents and empty paragraph/heading runs', () => {
    expect(validSummaryDocument(document())).toBe(true);
    expect(
      validSummaryDocument(
        document(
          { type: 'paragraph', runs: [] },
          { type: 'heading', level: 1, runs: [] },
        ),
      ),
    ).toBe(true);
  });
});
