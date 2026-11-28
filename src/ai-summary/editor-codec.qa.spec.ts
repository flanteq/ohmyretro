import {
  normalizeSummaryDocument,
  parseSummaryEditV2,
  parseSummaryMarkdown,
  parseSummarySource,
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

describe('Independent source codec preservation', () => {
  it('retains the historical relative heading and literal entity behavior', () => {
    expect(parseSummaryMarkdown('## Second\n\n### Third\n\n&copy;')).toEqual(
      document(
        { type: 'heading', level: 1, runs: [text('Second')] },
        { type: 'heading', level: 2, runs: [text('Third')] },
        paragraph(text('&copy;')),
      ),
    );
  });

  it.each([2, 3])('keeps a sole level %i heading fixed in edit v2', (level) => {
    expect(parseSummaryEditV2(`${'#'.repeat(level)} Kept`)).toEqual(
      document({ type: 'heading', level, runs: [text('Kept')] }),
    );
  });

  const literals = [
    ' leading space',
    '\tleading tab',
    '  two spaces\nand\tinside',
    '&copy; &#32; &#x9; &unknown;',
    '**literal stars** _italic_ `code` \\ slash',
    '<img src="https://invalid.example/a" onerror="throw 1">',
    '[link](javascript:alert(1)) ![image](https://invalid.example/a)',
    '```\ncode\n```',
    '> quote\n- list\n1. ordinal\n---\n===',
    'line one\nline two\nконец 🙂',
    '# literal heading\n+ plus\n0) zero',
  ];
  it.each(literals)(
    'roundtrips literal text %j without interpreting it',
    (value) => {
      const expected = document(paragraph(text(value)));
      const source = serializeSummaryEditV2(expected);
      expect(typeof source).toBe('string');
      expect(parseSummaryEditV2(source!)).toEqual(expected);
    },
  );

  it.each([
    ' bold ',
    '\tbold\t',
    ' bold\nline ',
    '🙂 strong &copy; ** literal',
  ])('preserves bold boundary whitespace and literal content %j', (value) => {
    const expected = document(
      paragraph(text('before'), strong(value), text('after')),
    );
    const source = serializeSummaryEditV2(expected);
    expect(typeof source).toBe('string');
    expect(parseSummaryEditV2(source!)).toEqual(expected);
  });

  it.each([0, 9, 999999999])(
    'retains ordered start %i, multiple item paragraphs and empty items',
    (start) => {
      const expected = document(
        list(
          true,
          start,
          [paragraph(text('first')), paragraph(text('second paragraph'))],
          [paragraph(text('next'))],
          [paragraph()],
        ),
      );
      const source = serializeSummaryEditV2(expected);
      expect(typeof source).toBe('string');
      expect(parseSummaryEditV2(source!)).toEqual(expected);
    },
  );

  it('retains mixed lists through depth three and marker-width changes', () => {
    const expected = document(
      list(
        true,
        9,
        [
          paragraph(text('nine')),
          list(false, 1, [
            paragraph(text('middle')),
            list(true, 0, [paragraph(strong('deep'))]),
          ]),
        ],
        [paragraph(text('ten')), paragraph(text('ten continuation'))],
      ),
    );
    const source = serializeSummaryEditV2(expected);
    expect(typeof source).toBe('string');
    expect(parseSummaryEditV2(source!)).toEqual(expected);
  });

  it('normalizes only empty/adjacent runs without deleting paragraph text or levels', () => {
    expect(
      normalizeSummaryDocument(
        document({
          type: 'heading',
          level: 3,
          runs: [text(''), text(' '), text('kept'), strong(' x '), strong('y')],
        }),
      ),
    ).toEqual(
      document({
        type: 'heading',
        level: 3,
        runs: [text(' kept'), strong(' x y')],
      }),
    );
  });

  it('treats historical plain text as literal and v1 as relative headings', () => {
    const source = '## literal\r\n\r\n**not bold** &copy;';
    expect(parseSummarySource(source, 'plain_text')).toEqual(
      document(paragraph(text(source))),
    );
    expect(parseSummarySource('## relative', 'limited_markdown_v1')).toEqual(
      document({ type: 'heading', level: 1, runs: [text('relative')] }),
    );
  });

  it('rejects over-depth, NUL, invalid list starts and escaping expansion instead of truncating', () => {
    const deep = list(false, 1, [paragraph(text('d'))]);
    const four = document(
      list(false, 1, [list(false, 1, [list(false, 1, [deep])])]),
    );
    for (const value of [
      four,
      document(paragraph(text('a\0b'))),
      document(list(true, -1, [paragraph(text('x'))])),
      document(paragraph(text('*'.repeat(131072)))),
    ])
      expect(serializeSummaryEditV2(value)).toBeNull();
    expect(parseSummaryEditV2('a\0b')).toBeNull();
  });

  it('either preserves meaningful spacer paragraphs or explicitly refuses serialization', () => {
    const expected = document(
      paragraph(text('a')),
      paragraph(),
      paragraph(text('b')),
    );
    const source = serializeSummaryEditV2(expected);
    if (source !== null) expect(parseSummaryEditV2(source)).toEqual(expected);
  });
});
