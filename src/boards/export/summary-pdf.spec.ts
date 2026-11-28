import PDFDocument from 'pdfkit';
import type { SummaryDocument, SummaryRun } from '../../ai-summary/document';
import { renderSummaryPdf } from './summary-pdf';

type Fragment = { x: number; y: number; font: string; text: string };
const text = (value: string): SummaryRun => ({ type: 'text', text: value });
const strong = (value: string): SummaryRun => ({ type: 'strong', text: value });
const paragraph = (
  ...runs: SummaryRun[]
): SummaryDocument['blocks'][number] => ({
  type: 'paragraph',
  runs,
});

// Read the actual uncompressed PDF text operators, including their coordinates
// and fonts. No PDFKit drawing methods are mocked or replaced.
async function render(blocks: SummaryDocument['blocks']) {
  const doc = new PDFDocument({
    size: 'A4',
    margin: 48,
    font: 'Helvetica',
    compress: false,
  });
  doc.registerFont('regular', 'Helvetica');
  doc.registerFont('bold', 'Helvetica-Bold');
  const lineWidth = doc.font('bold').fontSize(10).widthOfString('line');
  const chunks: Buffer[] = [];
  const bytes = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('error', reject);
    doc.on('end', () => resolve(Buffer.concat(chunks)));
  });
  renderSummaryPdf(doc, { version: 'summary-document-v1', blocks }, 48, 300);
  doc.end();
  const pdf = (await bytes).toString('latin1');
  const fragments: Fragment[] = [];
  for (const match of pdf.matchAll(
    /1 0 0 1 ([-\d.]+) ([-\d.]+) Tm\n\/(\S+) [\d.]+ Tf\n([\s\S]*?)ET/gu,
  )) {
    const value = [...match[4].matchAll(/<([a-f\d]+)>/giu)]
      .map((part) => Buffer.from(part[1], 'hex').toString('latin1'))
      .join('');
    if (value)
      fragments.push({
        x: Number(match[1]),
        y: Number(match[2]),
        font: match[3],
        text: value,
      });
  }
  return { pdf, fragments, lineWidth };
}

describe('Actual summary PDF multiline layout', () => {
  it('places text after multiline bold beside its last line without overlapping', async () => {
    const { fragments, lineWidth } = await render([
      paragraph(text('before '), strong('bold\nline'), text(' after.')),
    ]);
    expect(fragments.map((part) => part.text)).toEqual([
      'before ',
      'bold',
      'line',
      ' after.',
    ]);
    const [before, bold, line, after] = fragments;
    expect(bold.y).toBeCloseTo(before.y, 4);
    expect(line.y).toBeLessThan(bold.y);
    expect(line.x).toBe(48);
    expect(after.y).toBeCloseTo(line.y, 4);
    expect(after.x).toBeGreaterThanOrEqual(line.x + lineWidth - 0.01);
    expect(line.font).toBe(bold.font);
    expect(after.font).toBe(before.font);
    expect(line.font).not.toBe(after.font);
  });

  it('preserves empty lines and breaks spanning font-run boundaries', async () => {
    const { fragments } = await render([
      paragraph(strong('first\n\nsecond\n'), text('last')),
      paragraph(text('next paragraph')),
    ]);
    expect(fragments.map((part) => part.text)).toEqual([
      'first',
      'second',
      'last',
      'next paragraph',
    ]);
    const [first, second, last, next] = fragments;
    expect(first.y - second.y).toBeGreaterThan((second.y - last.y) * 1.7);
    expect(second.y).toBeGreaterThan(last.y);
    expect(last.y).toBeGreaterThan(next.y);
    expect(fragments.every((part) => part.x === 48)).toBe(true);
  });
});
