import { calendarAt } from '../../config/calendar';
import {
  renderSummaryMarkdown,
  renderSummaryEditMarkdown,
} from '../../ai-summary/document';
import type { BoardReport, ExportOptions, ReportCard } from './export.types';
import { EXPORT_LIMITS } from './export.types';

export const reportLabels = {
  ru: {
    report: 'Полный отчёт ретроспективы',
    aiSummary: 'ИИ-сводка',
    aiGenerated: 'Сводка создана',
    created: 'Доска создана',
    captured: 'Протокол сформирован',
    phase: 'Фаза: завершено',
    participants: 'Участники',
    noParticipants: 'нет сохранённых данных',
    participantsMayBeIncomplete: 'Состав участников может быть неполным',
    card: 'Карточка',
    child: 'Дочерняя карточка',
    author: 'Автор',
    votes: 'Голоса',
    comments: 'Комментарии',
    empty: 'Нет карточек',
    actionItems: 'Задачи',
    assignee: 'Ответственный',
    unassigned: 'Не назначен',
    due: 'Срок',
    noDue: 'Не указан',
    status: 'Статус',
    statuses: {
      open: 'Открыта',
      in_progress: 'В работе',
      done: 'Выполнена',
      cancelled: 'Отменена',
    },
  },
  en: {
    report: 'Full retrospective report',
    aiSummary: 'AI Summary',
    aiGenerated: 'Summary generated',
    created: 'Board created',
    captured: 'Report generated',
    phase: 'Phase: closed',
    participants: 'Participants',
    noParticipants: 'no saved data',
    participantsMayBeIncomplete: 'The participant list may be incomplete',
    card: 'Card',
    child: 'Child card',
    author: 'Author',
    votes: 'Votes',
    comments: 'Comments',
    empty: 'No cards',
    actionItems: 'Action items',
    assignee: 'Assignee',
    unassigned: 'Unassigned',
    due: 'Due date',
    noDue: 'Not set',
    status: 'Status',
    statuses: {
      open: 'Open',
      in_progress: 'In progress',
      done: 'Done',
      cancelled: 'Cancelled',
    },
  },
};
export function formatReportDate(value: string, timeZone = 'UTC'): string {
  const instant = new Date(value);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const get = (type: string) => parts.find((part) => part.type === type)!.value;
  return `${calendarAt(timeZone, instant.getTime()).today} ${get('hour')}:${get('minute')} ${timeZone}`;
}
export function reportParticipantLine(
  report: BoardReport,
  locale: ExportOptions['locale'],
) {
  const labels = reportLabels[locale];
  const names = report.participants
    .map((name) => name.replace(/[\r\n]+/gu, ' '))
    .join(', ');
  return `${labels.participants}: ${names || labels.noParticipants}`;
}
function escaped(value: string) {
  // Escape Markdown syntax, not ordinary punctuation. Protect entity-looking
  // input too: a card containing "&copy;" must keep those literal characters.
  return value.replace(
    /&(?=(?:#[0-9]+|#x[0-9a-f]+|[a-z][a-z0-9]+);)|[\\`*_[\]<>~|#]/giu,
    (character) => `\\${character}`,
  );
}
function line(value: string) {
  // A soft-wrapped line can accidentally begin a list or an indented code block.
  return value
    .replace(/^[ \t]/u, (character) => (character === ' ' ? '&#32;' : '&#9;'))
    .replace(/^(?:[-+](?=\s|$)|[-=]+$)/u, '\\$&')
    .replace(/^(\d{1,9})([.)])(?=\s|$)/u, '$1\\$2');
}
function paragraph(value: string) {
  return (
    value
      .replace(/\r\n?/gu, '\n')
      .split('\n')
      .map((original) => {
        const words = escaped(original).split(' ');
        const lines: string[] = [];
        let current = words.shift() ?? '';
        for (const word of words) {
          if (current && current.length + word.length + 1 > 96) {
            lines.push(line(current));
            current = word;
          } else {
            current += ' ' + word;
          }
        }
        lines.push(line(current));
        return lines.join('\n');
      })
      // Keep explicit line breaks from cards/comments; wrapping above is soft.
      .join('  \n')
  );
}
function heading(value: string) {
  return escaped(value.replace(/[\r\n]+/gu, ' '));
}
export function renderMarkdown(
  report: BoardReport,
  options: ExportOptions,
  timeZone = 'UTC',
): Buffer {
  const labels = reportLabels[options.locale];
  const parts = [
    `# ${heading(report.title)}`,
    labels.report,
    `${labels.created}: ${formatReportDate(report.created, timeZone)}`,
    `${labels.captured}: ${formatReportDate(report.captured, timeZone)}`,
    labels.phase,
    paragraph(reportParticipantLine(report, options.locale)),
  ];
  if (report.participantsMayBeIncomplete)
    parts.push(labels.participantsMayBeIncomplete);
  if (report.aiSummary)
    parts.push(
      `## ${labels.aiSummary}`,
      `${labels.aiGenerated}: ${formatReportDate(report.aiSummary.generatedAt, timeZone)}`,
      report.aiSummary.contentFormat === 'markdown' &&
        report.aiSummary.document?.version === 'summary-document-v1'
        ? (report.aiSummary.sourceFormat === 'limited_markdown_edit_v2'
            ? renderSummaryEditMarkdown
            : renderSummaryMarkdown)(report.aiSummary.document, 2)
        : paragraph(report.aiSummary.text),
    );
  const card = (item: ReportCard, number: string, child = false) => {
    parts.push(
      `${child ? '####' : '###'} ${child ? labels.child : labels.card} ${number}`,
      paragraph(item.text),
    );
    if (options.includeAuthors && item.author !== undefined)
      parts.push(`${labels.author}: ${heading(item.author)}`);
    parts.push(`${labels.votes}: ${item.votes}`);
    if (item.comments.length) {
      parts.push(`**${labels.comments}**`);
      for (const comment of item.comments) {
        if (options.includeAuthors && comment.author !== undefined)
          parts.push(`${labels.author}: ${heading(comment.author)}`);
        // Blockquotes visually distinguish comments without HTML or code blocks.
        parts.push(
          paragraph(comment.text)
            .split('\n')
            .map((entry) => `> ${entry}`)
            .join('\n'),
        );
      }
    }
    item.children.forEach((entry, index) =>
      card(entry, `${number}.${index + 1}`, true),
    );
  };
  if (report.columns.length) {
    report.columns.forEach((column, index) => {
      parts.push(`## ${heading(column.name)}`);
      if (!column.cards.length) parts.push(labels.empty);
      column.cards.forEach((item, number) =>
        card(item, `${index + 1}.${number + 1}`),
      );
    });
  } else {
    parts.push(labels.empty);
  }
  if (report.actionItems?.length) {
    parts.push(`## ${labels.actionItems}`);
    report.actionItems.forEach((item, index) => {
      parts.push(`### ${index + 1}. ${heading(item.title)}`);
      if (item.description) parts.push(paragraph(item.description));
      parts.push(
        `${labels.status}: ${labels.statuses[item.status]}`,
        `${labels.assignee}: ${heading(item.assignee ?? labels.unassigned)}`,
        `${labels.due}: ${item.dueDate ?? labels.noDue}`,
      );
    });
  }
  const result = Buffer.from(parts.join('\n\n') + '\n', 'utf8');
  if (result.length > EXPORT_LIMITS.outputBytes)
    throw new Error('EXPORT_TOO_LARGE');
  return result;
}
