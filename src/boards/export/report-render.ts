import type { BoardReport, ExportOptions, ReportCard } from './export.types';
import { EXPORT_LIMITS } from './export.types';

export const reportLabels = {
  ru: {
    report: 'Полный отчёт ретроспективы',
    created: 'Доска создана',
    captured: 'Снимок',
    phase: 'Фаза: завершено',
    card: 'Карточка',
    child: 'Дочерняя карточка',
    author: 'Автор',
    votes: 'Голоса',
    comments: 'Комментарии',
    empty: 'Нет карточек',
    actionItems: 'Решения',
    assignee: 'Ответственный',
    unassigned: 'Не назначен',
    due: 'Срок',
    noDue: 'Не указан',
    status: 'Статус',
    statuses: {
      open: 'Открыто',
      in_progress: 'В работе',
      done: 'Выполнено',
      cancelled: 'Отменено',
    },
  },
  en: {
    report: 'Full retrospective report',
    created: 'Board created',
    captured: 'Captured',
    phase: 'Phase: closed',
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
): Buffer {
  const labels = reportLabels[options.locale];
  const parts = [
    `# ${heading(report.title)}`,
    labels.report,
    `${labels.created}: ${escaped(report.created)}`,
    `${labels.captured}: ${escaped(report.captured)}`,
    labels.phase,
  ];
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
