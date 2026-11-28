import type { SummaryDocument, SummaryRun } from '../../ai-summary/document';

// Draw only server-normalized text nodes. No HTML, paths, links or external
// resources are interpreted here; PDFKit remains the sole layout engine.
export function renderSummaryPdf(
  doc: PDFKit.PDFDocument,
  document: SummaryDocument,
  left = 48,
  width = doc.page.width - 96,
) {
  const size = 10;
  const lineGap = 3;
  const bottom = () => doc.page.height - doc.page.margins.bottom;
  const reserve = (height: number) => {
    if (doc.y + height > bottom()) doc.addPage();
  };
  const lineHeight = () => {
    doc.font('regular').fontSize(size);
    return doc.currentLineHeight(true) + lineGap;
  };
  const rich = (
    runs: SummaryRun[],
    x: number,
    available: number,
    fontSize = size,
    allBold = false,
    gap = 6,
  ) => {
    doc.font(allBold ? 'bold' : 'regular').fontSize(fontSize);
    const lines: SummaryRun[][] = [[]];
    runs.forEach((run) => {
      run.text.split('\n').forEach((text, index) => {
        if (index) lines.push([]);
        if (text) lines[lines.length - 1].push({ type: run.type, text });
      });
    });
    // End PDFKit's continued chain at each explicit break. Reusing it across
    // a newline and font change can place the next run over the last line.
    if (lines.length > 1 && !lines[lines.length - 1].length) lines.pop();
    lines.forEach((line) => {
      reserve(doc.currentLineHeight(true) + lineGap);
      doc.x = x;
      if (!line.length) doc.y += doc.currentLineHeight(true) + lineGap;
      line.forEach((run, index) => {
        doc.font(allBold || run.type === 'strong' ? 'bold' : 'regular');
        doc.text(run.text, {
          width: available,
          lineGap,
          paragraphGap: 0,
          continued: index < line.length - 1,
        });
      });
    });
    doc.y += gap;
    doc.x = x;
  };
  const draw = (
    block: SummaryDocument['blocks'][number],
    x: number,
    available: number,
  ) => {
    if (block.type === 'paragraph') {
      rich(block.runs, x, available);
      return;
    }
    if (block.type === 'heading') {
      const fontSize = [14, 12, 11][block.level - 1];
      doc.font('bold').fontSize(fontSize);
      const value = block.runs.map((run) => run.text).join('');
      const headingHeight = doc.heightOfString(value, {
        width: available,
        lineGap,
        paragraphGap: 0,
      });
      // Keep an ordinary heading with at least the first following body line.
      const followingLine = lineHeight();
      reserve(headingHeight + followingLine + 6);
      rich(block.runs, x, available, fontSize, true);
      return;
    }
    doc.font('regular').fontSize(size);
    const finalMarker = block.ordered
      ? `${block.start + block.items.length - 1}.`
      : '•';
    const markerWidth = doc.widthOfString(finalMarker);
    const indent = Math.max(14, markerWidth + 8);
    const contentX = x + indent;
    const contentWidth = available - indent;
    block.items.forEach((item, index) => {
      const minimum = lineHeight();
      reserve(minimum);
      const y = doc.y;
      const marker = block.ordered ? `${block.start + index}.` : '•';
      doc.text(marker, x, y, {
        width: markerWidth,
        align: 'right',
        lineBreak: false,
      });
      doc.x = contentX;
      doc.y = y;
      if (item.blocks[0]?.type === 'list') doc.y += minimum;
      item.blocks.forEach((child) => draw(child, contentX, contentWidth));
      doc.x = x;
    });
    doc.y += 3;
  };
  try {
    document.blocks.forEach((block) => draw(block, left, width));
  } finally {
    doc.x = left;
    doc.font('regular').fontSize(size);
  }
}
