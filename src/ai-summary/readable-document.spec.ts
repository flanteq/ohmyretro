import MarkdownIt from 'markdown-it';
import {
  normalizeSummaryDocument,
  parseSummaryEditV2,
  parseSummaryMarkdown,
  renderSummaryEditMarkdown,
  serializeSummaryEditV2,
} from '../../scripts/ai-summary-document.cjs';

const text = (value: string) => ({ type: 'text', text: value });
const strong = (value: string) => ({ type: 'strong', text: value });
const paragraph = (...runs: ReturnType<typeof text>[]) => ({
  type: 'paragraph',
  runs,
});
const document = (...blocks: unknown[]) => ({
  version: 'summary-document-v1',
  blocks,
});
const list = (ordered: boolean, start: number, ...items: unknown[][]) => ({
  type: 'list',
  ordered,
  start,
  items: items.map((blocks) => ({ blocks })),
});
function roundtrip(value: unknown): string {
  const source = serializeSummaryEditV2(value);
  expect(typeof source).toBe('string');
  const parsed = parseSummaryEditV2(source!);
  expect(parsed).toEqual(normalizeSummaryDocument(value));
  expect(serializeSummaryEditV2(parsed)).toBe(source);
  return source!;
}

describe('Readable checked editor Markdown', () => {
  const first =
    'Частые поздние правки проверенного UI требовали повторного замораживания файлов, сборки и ожидания браузерных проверок, что усиливало нагрузку и задержки';
  const second =
    ' отмечены проблемы с частой сменой UI, требующей новых снимков и манифестов, а также повторные прогоны после мелких правок замороженного кандидата';

  it('rewrites the reported saved v2 example with readable periods, a hard break and literal stars', () => {
    const oldSource = `\\- ${first}&#46;  &#10;&#42;В дополнение к этому&#42;${second}&#46;`;
    const expected = document(
      paragraph(text(`- ${first}.  \n*В дополнение к этому*${second}.`)),
    );
    expect(parseSummaryEditV2(oldSource)).toEqual(expected);
    const source = roundtrip(expected);
    expect(source).toBe(
      `\\- ${first}.&#32;&#32;\\\n\\*В дополнение к этому\\*${second}.`,
    );
    expect(source).not.toMatch(/&#(?:46|10|42);/u);
  });

  it('keeps a real list and plain punctuation distinct from a literal list marker', () => {
    const value = document(
      list(false, 1, [
        paragraph(text(`${first}.\n*В дополнение к этому*${second}.`)),
      ]),
      paragraph(text('UI v2.1 (ready)! a + b = c; check: done.')),
    );
    expect(roundtrip(value)).toBe(
      `- ${first}.\\\n  \\*В дополнение к этому\\*${second}.\n\nUI v2.1 (ready)! a + b = c; check: done.`,
    );
  });

  it('uses ordinary bold delimiters without entities for ordinary bold boundaries', () => {
    expect(
      roundtrip(
        document(
          paragraph(text('Before '), strong('bold.'), text(' after.')),
          paragraph(text('before'), strong('bold'), text('after')),
        ),
      ),
    ).toBe('Before **bold.** after.\n\nbefore**bold**after');
  });

  it.each([
    ['before', ' bold ', 'after'],
    ['🙂', '\tbold\t', '🧩'],
    ['before', '*literal*', 'after'],
    ['(', 'bold!', ')'],
    ['a', 'line one\nline two', 'b'],
    ['before ', ' bold ', ' after.'],
    ['', '\nstrong\n', ''],
    ['a', '**', 'b'],
  ])('preserves bold flanking for %j / %j / %j', (before, bold, after) => {
    const source = roundtrip(
      document(paragraph(text(before), strong(bold), text(after))),
    );
    expect(source).not.toContain('&#46;');
  });

  it.each([
    '# heading\n## second\n### third',
    '- bullet\n+ plus\n1. ordinal\n0) zero\n---\n===',
    '> quote\n```\ncode\n```\n~~~',
    '**literal** _italic_ `code` \\ slash [ref][x]',
    'first\n\nthird\n',
    '\nfirst\nsecond',
    ' leading\n\ttab\ntrailing  ',
    'CR\rLF\r\nkept',
    '&copy; &#10; &#x2a; &unknown; & ordinary',
  ])('roundtrips literal syntax and exceptional whitespace %j', (value) => {
    roundtrip(document(paragraph(text(value))));
  });

  it('retains fixed heading levels, nested lists, ordinal widths and hard breaks', () => {
    const source = roundtrip(
      document(
        { type: 'heading', level: 2, runs: [text('Heading. (kept)')] },
        list(
          true,
          9,
          [
            paragraph(text('Nine.\nContinuation.')),
            paragraph(text('Second paragraph.')),
            list(false, 1, [
              paragraph(strong('Nested.')),
              list(true, 0, [paragraph(text('Zero.\nAnother line.'))]),
            ]),
          ],
          [paragraph(text('Ten.'))],
          [paragraph()],
        ),
      ),
    );
    expect(source).toContain('## Heading. (kept)');
    expect(source).toContain('9. Nine.\\\n   Continuation.');
    expect(source).toContain('0. Zero.\\\n');
    expect(source).toContain('10. Ten.');
    expect(source).not.toMatch(/&#(?:46|10);/u);
  });

  it('keeps multiline headings in one heading rather than creating another block', () => {
    const source = roundtrip(
      document({ type: 'heading', level: 3, runs: [text('First.\nSecond.')] }),
    );
    expect(source).toBe('### First.&#10;Second.');
  });

  it('exports literal entities and resource syntax without HTML or resource elements', () => {
    const attack =
      '<img src="https://invalid.example/a" onerror="alert(1)"> [link](javascript:alert(1)) ![image](https://invalid.example/b) &#10; &copy;';
    const value = document(
      paragraph(text(attack + '\nNext.')),
      paragraph(strong(attack)),
    );
    const source = roundtrip(value);
    const markdown = renderSummaryEditMarkdown(
      normalizeSummaryDocument(value)!,
    );
    expect(markdown).toBe(source);
    expect(parseSummaryEditV2(markdown)).toEqual(
      normalizeSummaryDocument(value),
    );
    const html = new MarkdownIt({ html: true }).render(markdown);
    expect(html).not.toMatch(/<(?:a|img|script|iframe)\b/iu);
    expect(html).toContain('&lt;img');
    expect(html).toContain('&amp;#10;');
    expect(html).toContain('&amp;copy;');
    expect(html).toContain('Next.');
  });

  it('keeps historical v1 and entity-heavy v2 decoding unchanged', () => {
    expect(parseSummaryMarkdown('## Relative\n\n&#46; &#10; &#42;')).toEqual(
      document(
        { type: 'heading', level: 1, runs: [text('Relative')] },
        paragraph(text('&#46; &#10; &#42;')),
      ),
    );
    expect(parseSummaryEditV2('## Fixed\n\n&#46; &#10; &#42;')).toEqual(
      document(
        { type: 'heading', level: 2, runs: [text('Fixed')] },
        paragraph(text('. \n *')),
      ),
    );
  });

  it('still rejects source expansion, NUL and unrepresentable spacer paragraphs', () => {
    expect(
      serializeSummaryEditV2(document(paragraph(text('*'.repeat(131072))))),
    ).toBeNull();
    expect(
      serializeSummaryEditV2(document(paragraph(text('a\0b')))),
    ).toBeNull();
    expect(
      serializeSummaryEditV2(
        document(paragraph(text('a')), paragraph(), paragraph(text('b'))),
      ),
    ).toBeNull();
  });
});
