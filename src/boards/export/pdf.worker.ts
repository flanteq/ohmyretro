import { parentPort, workerData } from 'node:worker_threads';
import { join } from 'node:path';
import PDFDocument from 'pdfkit';
import type { BoardReport, ExportOptions, ReportCard } from './export.types';
import { EXPORT_LIMITS } from './export.types';
import { renderSummaryPdf } from './summary-pdf';
import {
  formatReportDate,
  reportLabels,
  reportParticipantLine,
} from './report-render';

// This entry point is compiled alongside the server. Production never executes TS
// or browser HTML and never accepts font/file/URL paths from the report input.
if (parentPort) {
  const port = parentPort;
  const { report, options, timeZone } = workerData as {
    report: BoardReport;
    options: ExportOptions;
    timeZone: string;
  };
  let document: PDFKit.PDFDocument | undefined;
  try {
    const labels = reportLabels[options.locale];
    const fonts = join(process.cwd(), 'assets/report-fonts');
    const doc = (document = new PDFDocument({
      size: 'A4',
      margin: 48,
      bufferPages: false,
      font: join(fonts, 'NotoSans-Regular.ttf'),
      info: {
        Title: report.title,
        Creator: 'OhMyRetro',
        Producer: 'OhMyRetro',
      },
    }));
    doc.registerFont('regular', join(fonts, 'NotoSans-Regular.ttf'));
    doc.registerFont('bold', join(fonts, 'NotoSans-Bold.ttf'));
    let pages = 1,
      bytes = 0;
    const chunks: Buffer[] = [];
    let failed = false;
    const fail = (code: string) => {
      if (failed) return;
      failed = true;
      port.postMessage({ error: code });
      doc.destroy();
    };
    doc.on('pageAdded', () => {
      if (++pages > EXPORT_LIMITS.pages) throw new Error('EXPORT_TOO_LARGE');
    });
    doc.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > EXPORT_LIMITS.outputBytes) fail('EXPORT_TOO_LARGE');
      else if (!failed) chunks.push(chunk);
    });
    doc.on('error', () => fail('EXPORT_UNAVAILABLE'));
    doc.on('end', () => {
      if (failed) return;
      const result = Uint8Array.from(Buffer.concat(chunks, bytes));
      port.postMessage({ bytes: result }, [result.buffer]);
      port.close();
    });
    const text = (value: string, bold = false, indent = 0, size = 10) => {
      doc.font(bold ? 'bold' : 'regular').fontSize(size);
      doc.text(value, 48 + indent, doc.y, {
        width: doc.page.width - 96 - indent,
        lineGap: 3,
        paragraphGap: 5,
      });
    };
    text(report.title, true, 0, 20);
    text(labels.report, true, 0, 12);
    text(`${labels.created}: ${formatReportDate(report.created, timeZone)}`);
    text(`${labels.captured}: ${formatReportDate(report.captured, timeZone)}`);
    text(labels.phase);
    text(reportParticipantLine(report, options.locale));
    if (report.participantsMayBeIncomplete)
      text(labels.participantsMayBeIncomplete);
    doc.moveDown();
    if (report.aiSummary) {
      text(labels.aiSummary, true, 0, 16);
      text(
        `${labels.aiGenerated}: ${formatReportDate(report.aiSummary.generatedAt, timeZone)}`,
      );
      if (
        report.aiSummary.contentFormat === 'markdown' &&
        report.aiSummary.document?.version === 'summary-document-v1'
      )
        renderSummaryPdf(doc, report.aiSummary.document);
      else text(report.aiSummary.text);
      doc.moveDown();
    }
    const card = (item: ReportCard, number: string, child = false) => {
      const indent = child ? 18 : 0;
      text(`${child ? labels.child : labels.card} ${number}`, true, indent, 12);
      text(item.text, false, indent);
      if (item.author !== undefined)
        text(`${labels.author}: ${item.author}`, false, indent, 9);
      text(`${labels.votes}: ${item.votes}`, false, indent, 9);
      if (item.comments.length) {
        text(labels.comments, true, indent + 10, 10);
        item.comments.forEach((comment) => {
          if (comment.author !== undefined)
            text(`${labels.author}: ${comment.author}`, false, indent + 10, 9);
          text(comment.text, false, indent + 10, 10);
        });
      }
      doc.moveDown(0.4);
      item.children.forEach((entry, index) =>
        card(entry, `${number}.${index + 1}`, true),
      );
    };
    report.columns.forEach((column, index) => {
      text(column.name, true, 0, 16);
      if (!column.cards.length) text(labels.empty);
      column.cards.forEach((item, number) =>
        card(item, `${index + 1}.${number + 1}`),
      );
      doc.moveDown();
    });
    if (report.actionItems?.length) {
      text(labels.actionItems, true, 0, 16);
      report.actionItems.forEach((item, index) => {
        text(`${index + 1}. ${item.title}`, true, 0, 12);
        if (item.description) text(item.description);
        text(`${labels.status}: ${labels.statuses[item.status]}`);
        text(`${labels.assignee}: ${item.assignee ?? labels.unassigned}`);
        text(`${labels.due}: ${item.dueDate ?? labels.noDue}`);
        doc.moveDown();
      });
    }
    doc.end();
  } catch (error) {
    port.postMessage({
      error:
        error instanceof Error && error.message === 'EXPORT_TOO_LARGE'
          ? 'EXPORT_TOO_LARGE'
          : 'EXPORT_UNAVAILABLE',
    });
    document?.destroy();
    port.close();
  }
}
