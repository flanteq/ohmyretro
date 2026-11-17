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
  },
};
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
function punctuation(character: string) {
  if (character === '&') return '&amp;';
  if (character === '<') return '&lt;';
  if (character === '>') return '&gt;';
  return `&#${character.codePointAt(0)!};`;
}
function escapedPunctuation(value: string) {
  // References preserve literal pipes and prevent GFM markup and autolinks.
  return value.replace(/[!-/:-@[\]\\^_`{|}~]/g, punctuation);
}
function longRun(value: string) {
  let count = 0;
  let chunk = '';
  let result = '';
  for (const { segment } of graphemes.segment(value)) {
    if (count > 0 && count % 32 === 0) {
      result += `${escapedPunctuation(chunk)}<br>`;
      chunk = '';
    }
    chunk += segment;
    count++;
  }
  return count > 64
    ? result + escapedPunctuation(chunk)
    : escapedPunctuation(value);
}
function escaped(value: string) {
  // Only candidate long runs need grapheme segmentation. Ordinary prose avoids
  // creating a segment object for every character in a potentially large report.
  return value.replace(/\S{65,}|\r\n?|\n|[!-/:-@[\]\\^_`{|}~]/gu, (part) => {
    if (part === '\n' || part === '\r' || part === '\r\n') return '<br>';
    return part.length > 1 ? longRun(part) : punctuation(part);
  });
}
export function renderMarkdown(
  report: BoardReport,
  options: ExportOptions,
): Buffer {
  const labels = reportLabels[options.locale];
  const parts = [
    `# ${escaped(report.title)}`,
    labels.report,
    `${labels.created}: ${escaped(report.created)}`,
    `${labels.captured}: ${escaped(report.captured)}`,
    labels.phase,
  ];
  const card = (item: ReportCard, number: string, child = false): string => {
    const lines = [
      `**${child ? labels.child : labels.card} ${number}**`,
      escaped(item.text),
    ];
    if (options.includeAuthors && item.author !== undefined)
      lines.push(`${labels.author}: ${escaped(item.author)}`);
    lines.push(`${labels.votes}: ${item.votes}`);
    if (item.comments.length) {
      lines.push(`**${labels.comments}**`);
      for (const comment of item.comments) {
        if (options.includeAuthors && comment.author !== undefined)
          lines.push(`${labels.author}: ${escaped(comment.author)}`);
        lines.push(escaped(comment.text));
      }
    }
    item.children.forEach((entry, index) =>
      lines.push(card(entry, `${number}.${index + 1}`, true)),
    );
    return lines.join('<br>');
  };
  if (report.columns.length) {
    const row = (cells: string[]) => `| ${cells.join(' | ')} |`;
    const cardRows = Math.max(
      0,
      ...report.columns.map((column) => column.cards.length),
    );
    const table = [
      row(report.columns.map((column) => escaped(column.name))),
      row(report.columns.map(() => '---')),
    ];
    for (let index = 0; index < Math.max(1, cardRows); index++) {
      table.push(
        row(
          report.columns.map((column, columnIndex) => {
            const item = column.cards[index];
            return item
              ? card(item, `${columnIndex + 1}.${index + 1}`)
              : cardRows === 0
                ? labels.empty
                : '—';
          }),
        ),
      );
    }
    parts.push(table.join('\n'));
  } else {
    parts.push(labels.empty);
  }
  const result = Buffer.from(parts.join('\n\n') + '\n', 'utf8');
  if (result.length > EXPORT_LIMITS.outputBytes)
    throw new Error('EXPORT_TOO_LARGE');
  return result;
}
