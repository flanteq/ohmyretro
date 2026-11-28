import MarkdownIt from 'markdown-it';
import {
  parseSummaryEditV2,
  serializeSummaryEditV2,
  renderSummaryEditMarkdown,
  type SummaryDocument,
} from './document';
import { renderMarkdown } from '../boards/export/report-render';

describe('Edited-document viewer and report semantics', () => {
  const document: SummaryDocument = {
    version: 'summary-document-v1',
    blocks: [
      {
        type: 'heading',
        level: 2,
        runs: [{ type: 'text', text: 'Fixed second level' }],
      },
      {
        type: 'paragraph',
        runs: [
          { type: 'text', text: 'before' },
          { type: 'strong', text: ' bold ' },
          {
            type: 'text',
            text: 'after\n<img src="https://example.invalid"> &copy;',
          },
        ],
      },
    ],
  };
  it('keeps strong boundaries and literal markup identical in editor and exported Markdown', () => {
    const source = serializeSummaryEditV2(document);
    expect(source).not.toBeNull();
    expect(parseSummaryEditV2(source!)).toEqual(document);
    const markdown = renderSummaryEditMarkdown(document, 2),
      html = new MarkdownIt().render(markdown);
    expect(markdown).toContain('#### Fixed second level');
    expect(html).toContain('before<strong> bold </strong>after<br>');
    expect(html).toContain('&lt;img');
    expect(html).not.toContain('<img');
    expect(html).toContain('&amp;copy;');
  });
  it.each([
    ['ru', 'Отредактировано', 'Сводка создана'],
    ['en', 'Edited', 'Summary generated'],
  ] as const)(
    'exports the effective edited report in %s without an editing notice or changing its generation date',
    (locale, marker, dateLabel) => {
      const report = {
        title: 'Synthetic',
        created: '2026-11-28T00:00:00Z',
        captured: '2026-11-28T02:00:00Z',
        phase: 'closed' as const,
        participants: [],
        participantsMayBeIncomplete: false,
        columns: [],
        aiSummary: {
          text: 'unused fallback',
          document,
          contentFormat: 'markdown' as const,
          sourceFormat: 'limited_markdown_edit_v2',
          generatedAt: '2026-11-28T01:00:00Z',
          edited: true,
        },
      };
      const output = renderMarkdown(
        report,
        { format: 'markdown', locale, includeAuthors: false },
        'UTC',
      ).toString();
      expect(output).not.toContain(marker);
      expect(output).toContain(`${dateLabel}: 2026-11-28 01:00 UTC`);
      expect(output).not.toContain('unused fallback');
    },
  );
});
