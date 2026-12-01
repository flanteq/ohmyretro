import { ExportService, ExportBusyError } from './export.service';
import { ExportRepository } from './export.repository';
import { disposition, exportOptions, BoardReport } from './export.types';
import { renderMarkdown, reportParticipantLine } from './report-render';
import { presentSummary } from '../../ai-summary/document';
import { stub } from '../../../test/test-types';
import { ExportController } from './export.controller';
import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import type { FrozenReport, ReportCard } from './export.types';

const report: BoardReport = {
  participants: ['Анна', 'Борис'],
  participantsMayBeIncomplete: false,
  title: '<script>Название</script> [x](https://example.invalid)',
  created: '2026-11-17T00:00:00.000Z',
  captured: '2026-11-17T01:00:00.000Z',
  phase: 'closed',
  columns: [
    { name: 'Пустая', cards: [] },
    {
      name: 'Колонка',
      cards: [
        {
          text: 'Текст\n```\n<script>alert(1)</script>\n````',
          author: 'Автор карточки',
          votes: 2,
          created: 'now',
          comments: [
            {
              text: 'Комментарий\n![image](https://example.invalid)',
              created: 'now',
              author: 'Автор комментария',
            },
          ],
          children: [
            {
              text: 'Дочерняя',
              created: 'now',
              votes: 1,
              author: 'Автор дочерней',
              children: [],
              comments: [
                {
                  text: 'Комментарий дочерней',
                  author: 'Автор дочернего комментария',
                  created: 'now',
                },
              ],
            },
          ],
        },
      ],
    },
  ],
};
const markdownOptions = exportOptions({ format: 'markdown' });
function markdown(value = report) {
  return renderMarkdown(value, markdownOptions).toString('utf8');
}
function cardWith(text: string): ReportCard {
  return { text, votes: 0, created: 'now', comments: [], children: [] };
}
function reportWith(text: string): BoardReport {
  return { ...report, columns: [{ name: 'Column', cards: [cardWith(text)] }] };
}
function literalText(value: string) {
  return value
    .replace(/\\(.)/gu, '$1')
    .replace(/&#32;/g, ' ')
    .replace(/&#9;/g, '\t')
    .replace(/ {2}\n/g, '\n');
}
describe('structured AI summary Markdown reports', () => {
  function withSummary(text: string, version = 'limited-markdown-v1') {
    return {
      ...report,
      title: 'Synthetic retro',
      columns: [],
      aiSummary: {
        ...presentSummary(text, version),
        generatedAt: '2026-11-27T09:00:00.000Z',
      },
    };
  }
  it('nests model headings under the AI section and preserves lists and strong runs', () => {
    const value = markdown(
      withSummary(
        '## Итоги\n\nТекст **важно**.\n\n- Первый пункт\n- Второй пункт\n\n### Шаги\n\n1. Проверить\n2. Обсудить',
      ),
    );
    expect(value).toContain('## ИИ-сводка');
    expect(value).toContain('### Итоги');
    expect(value).toContain('#### Шаги');
    expect(value).toContain('**важно**');
    expect(value).toMatch(/^- Первый пункт/m);
    expect(value).toMatch(/^2\. Обсудить/m);
    expect(value).not.toContain('\\#\\# Итоги');
  });
  it.each(['text-sections-v1', 'future-unknown-format'])(
    'retains the literal legacy/unknown source for %s',
    (version) => {
      const value = markdown(withSummary('## Literal\n\n**stars**', version));
      expect(value).toContain('\\#\\# Literal');
      expect(value).toContain('\\*\\*stars\\*\\*');
    },
  );
  it('keeps unsupported active syntax literal rather than embedding resources', () => {
    const value = markdown(
      withSummary(
        '## Safe\n\n<script>bad()</script>\n\n![image](https://example.invalid/image.png)\n\n[label](javascript:bad())',
      ),
    );
    expect(value).toContain('### Safe');
    expect(value).not.toMatch(/^<script>/m);
    expect(value).not.toContain('![image](');
    expect(value).not.toContain('[label](javascript:');
    expect(value).toContain('example.invalid');
  });
  it('retains a legal ordered marker when the displayed ordinal reaches ten digits', () => {
    const value = markdown(withSummary('999999999. First\n999999999. Second'));
    expect(value).toMatch(/^999999999\. First/m);
    expect(value).toMatch(/^999999999\. Second/m);
    expect(value).not.toMatch(/^1000000000\./m);
  });
});

describe('R6 safe complete report contracts', () => {
  it.each(['ru', 'en'] as const)(
    'renders readable UTC minutes and report-generation labels in %s',
    (locale) => {
      const text = renderMarkdown(
        {
          ...report,
          created: '2026-11-25T01:15:59.999+03:00',
          captured: '2026-11-25T06:50:05.362Z',
        },
        { ...markdownOptions, locale },
      ).toString('utf8');
      expect(text).toContain(
        `${locale === 'ru' ? 'Доска создана' : 'Board created'}: 2026-11-24 22:15 UTC`,
      );
      expect(text).toContain(
        `${locale === 'ru' ? 'Протокол сформирован' : 'Report generated'}: 2026-11-25 06:50 UTC`,
      );
      expect(text).not.toContain('Снимок:');
      expect(text).not.toContain('Captured:');
      expect(text).not.toContain('06:50:05');
    },
  );
  it.each(['ru', 'en'] as const)(
    'renders saved AI text literally before columns in %s without changing roster/authors',
    (locale) => {
      const hostile =
        '<img src=x onerror=x> [link](javascript:x) **bold**\n```\n&amp;';
      const value = {
        ...report,
        aiSummary: { text: hostile, generatedAt: '2026-11-26T01:02:03.000Z' },
      };
      const text = renderMarkdown(value, {
        ...markdownOptions,
        locale,
        includeAuthors: false,
      }).toString('utf8');
      const summaryHeading = locale === 'ru' ? '## ИИ-сводка' : '## AI Summary';
      expect(text).toContain(summaryHeading);
      expect(text).toContain(
        locale === 'ru'
          ? 'Сводка создана: 2026-11-26 01:02 UTC'
          : 'Summary generated: 2026-11-26 01:02 UTC',
      );
      expect(text.indexOf(summaryHeading)).toBeLessThan(
        text.indexOf('## Пустая'),
      );
      expect(literalText(text)).toContain(hostile);
      expect(text).toContain(String.raw`\<img`);
      expect(text).not.toContain('Автор карточки');
      expect(text).toContain('Анна, Борис');
    },
  );
  it('always renders saved participants with authors OFF and a conservative legacy hint', () => {
    const value = { ...report, participantsMayBeIncomplete: true };
    const text = renderMarkdown(value, {
      ...markdownOptions,
      includeAuthors: false,
    }).toString('utf8');
    expect(text).toContain('Участники: Анна, Борис');
    expect(text).toContain('Состав участников может быть неполным');
    expect(text.indexOf('Участники:')).toBeLessThan(text.indexOf('## Пустая'));
    expect(text).not.toContain('Автор карточки');
    expect(markdown()).not.toContain('Состав участников может быть неполным');
    const empty = { ...report, participants: [] };
    expect(markdown(empty)).toContain('Участники: нет сохранённых данных');
    expect(reportParticipantLine(empty, 'en')).toBe(
      'Participants: no saved data',
    );
  });
  it('preserves every long or duplicate participant name and escapes roster markup', () => {
    const participants = [
      'Анна',
      'Анна',
      '[link](javascript:x)<img>',
      'Много слов в длинном имени '.repeat(40),
      'Д'.repeat(200),
    ];
    const value = { ...report, participants };
    const roster = reportParticipantLine(value, 'ru');
    expect(roster).toBe(`Участники: ${participants.join(', ')}`);
    const text = markdown(value);
    expect(text).toContain(
      'Участники: Анна, Анна, \\[link\\](javascript:x)\\<img\\>',
    );
    expect(literalText(text).replace(/\s+/gu, ' ')).toContain(
      roster.replace(/\s+/gu, ' '),
    );
    expect(text).toContain('Д'.repeat(200));
    expect(text).not.toContain('…');
  });
  it('renders independent action items after columns with explicit assignee when idea authors are off', () => {
    const value: BoardReport = {
      ...report,
      actionItems: [
        {
          title: 'Manual <img>',
          description: 'Line one\nLine two **unsafe**',
          status: 'in_progress',
          assignee: 'Исполнитель',
          dueDate: '2026-11-18',
        },
        {
          title: 'Detached',
          description: '',
          status: 'cancelled',
          assignee: null,
          dueDate: null,
        },
      ],
    };
    const result = renderMarkdown(value, {
      ...markdownOptions,
      includeAuthors: false,
    }).toString('utf8');
    expect(result.indexOf('## Задачи')).toBeGreaterThan(
      result.indexOf('## Колонка'),
    );
    expect(result).toContain(String.raw`### 1. Manual \<img\>`);
    expect(result).toContain('Ответственный: Исполнитель');
    expect(result).toContain('Статус: В работе');
    expect(result).toContain('Срок: 2026-11-18');
    expect(result).not.toContain('Автор карточки');
    expect(result).not.toMatch(/^\|/m);
    expect(
      renderMarkdown(value, { ...markdownOptions, locale: 'en' }).toString(
        'utf8',
      ),
    ).toContain('Status: In progress');
  });
  it('defaults authors and locale and rejects unsupported/ambiguous options', () => {
    expect(exportOptions({ format: 'pdf' })).toEqual({
      format: 'pdf',
      includeAuthors: true,
      includeAiSummary: true,
      locale: 'ru',
    });
    expect(
      exportOptions({
        format: 'markdown',
        includeAuthors: false,
        locale: 'en',
      }),
    ).toEqual({
      format: 'markdown',
      includeAuthors: false,
      includeAiSummary: true,
      locale: 'en',
    });
    for (const includeAiSummary of [false, true])
      expect(exportOptions({ format: 'pdf', includeAiSummary })).toMatchObject({
        includeAiSummary,
      });
    for (const value of [
      null,
      [],
      { format: 'html' },
      { format: 'pdf', includeAuthors: 'false' },
      ...[null, 'false', 0, [], {}].map((includeAiSummary) => ({
        format: 'pdf',
        includeAiSummary,
      })),
      { format: 'pdf', locale: 'fr' },
      { format: 'pdf', anonymous: false },
    ])
      expect(() => exportOptions(value)).toThrow('VALIDATION_ERROR');
  });
  it('preserves an explicit lifecycle token while keeping export a strict read request', () => {
    expect(
      exportOptions({ format: 'markdown', expectedLifecycleGeneration: '2' }),
    ).toMatchObject({ expectedLifecycleGeneration: '2' });
    expect(exportOptions({ format: 'pdf' })).not.toHaveProperty(
      'expectedLifecycleGeneration',
    );
    for (const value of [
      { format: 'pdf', expectedLifecycleGeneration: 2 },
      { format: 'pdf', expectedLifecycleGeneration: '02' },
      { format: 'pdf', expectedLifecycleGeneration: '9223372036854775808' },
      { format: 'pdf', lifecycleGeneration: '2' },
      { format: 'pdf', commandId: 'not-an-export-command' },
    ])
      expect(() => exportOptions(value)).toThrow('VALIDATION_ERROR');
  });
  it('renders column sections with complete groups, comments, authors and metadata', () => {
    const text = markdown();
    expect(text).toContain('## Пустая\n\nНет карточек');
    expect(text).toContain('## Колонка\n\n### Карточка 2.1');
    expect(text).toContain('#### Дочерняя карточка 2.1.1');
    expect(text.match(/\*\*Комментарии\*\*/g)).toHaveLength(2);
    expect(text).toContain('> Комментарий');
    const decoded = literalText(text);
    expect(decoded).toContain(report.title);
    expect(decoded).toContain('Доска создана: 2026-11-17 00:00 UTC');
    expect(decoded).toContain('Протокол сформирован: 2026-11-17 01:00 UTC');
    expect(decoded).toContain('Фаза: завершено');
    for (const item of [
      report.columns[1].cards[0],
      report.columns[1].cards[0].children[0],
    ]) {
      expect(decoded).toContain(item.text);
      expect(decoded).toContain(`Автор: ${item.author}`);
      expect(decoded).toContain(`Голоса: ${item.votes}`);
      for (const comment of item.comments) {
        expect(decoded).toContain(comment.text.split('\n').join('\n> '));
        expect(decoded).toContain(`Автор: ${comment.author}`);
      }
    }
    expect(text).not.toContain('<br>');
    expect(text).not.toMatch(/^\|/m);
    expect(text).not.toMatch(/(?<!\\)<\/?(?:script|img|a|code|pre)\b/i);
  });
  it('keeps column and card order, including empty columns and nested children', () => {
    const text = markdown({
      ...report,
      columns: [
        { name: 'Second | <br>', cards: [cardWith('A'), cardWith('B')] },
        report.columns[1],
        report.columns[0],
      ],
    });
    expect(text.indexOf('## Second')).toBeLessThan(text.indexOf('## Колонка'));
    expect(text.indexOf('## Колонка')).toBeLessThan(text.indexOf('## Пустая'));
    expect(text.indexOf('### Карточка 1.1')).toBeLessThan(
      text.indexOf('### Карточка 1.2'),
    );
    expect(text).toContain(String.raw`## Second \| \<br\>`);
    expect(text).toContain('#### Дочерняя карточка 2.1.1');
    expect(text).toContain('## Пустая\n\nНет карточек');
    expect(markdown({ ...report, columns: [] })).toContain('Нет карточек');
  });
  it('honors authors OFF for parents, children and comments while retaining authored text', () => {
    const text = renderMarkdown(report, {
      ...markdownOptions,
      includeAuthors: false,
    }).toString('utf8');
    expect(text).not.toContain('Автор');
    expect(literalText(text)).toContain('Комментарий дочерней');
    expect(text).toContain('Голоса: 2');
    const anonymous = reportWith('Автор написал имя в тексте');
    expect(
      literalText(
        renderMarkdown(anonymous, {
          ...markdownOptions,
          includeAuthors: false,
        }).toString('utf8'),
      ),
    ).toContain('Автор написал имя в тексте');
  });
  it('preserves ordinary punctuation and escapes user markup without numeric entities', () => {
    const prose =
      'План: исправить баги, проверить! Цена — 100; готово? (Да.) a/b = c + d. https://example.test';
    const text = markdown(reportWith(prose));
    expect(text).toContain(prose);
    expect(text).not.toMatch(/&#\d+;/);
    const hostile =
      '<img src=x onerror=alert(1)> &amp; \\| `code` **bold** _em_ ~~del~~ [link](javascript:x) ![img](x) <a@b.test>\r\n| fake | row |\rnext\nlast';
    const escaped = markdown(reportWith(hostile));
    expect(escaped).toContain(String.raw`\<img`);
    expect(escaped).not.toContain('![img]');
    expect(escaped).toContain(String.raw`\&amp;`);
    expect(literalText(escaped).replace(/\s+/g, ' ')).toContain(
      hostile.replace(/\s+/g, ' '),
    );
  });
  it('soft-wraps long prose but preserves continuous identifiers and Unicode intact', () => {
    const prose =
      'Обычные слова остаются вместе и переносятся при отображении. '.repeat(
        300,
      );
    const token = 'Д'.repeat(10017);
    const text = markdown(reportWith(prose + token));
    expect(text).not.toContain('<br>');
    expect(text.replace(/\n/g, ' ')).toContain(prose + token);
    expect(text).toContain(token);
    expect(text).not.toContain('…');
    const withoutToken = text.replace(token, '');
    expect(
      Math.max(...withoutToken.split('\n').map((entry) => entry.length)),
    ).toBeLessThanOrEqual(96);
    const composed = 'е\u0301'.repeat(65);
    const family = '👩🏽‍💻'.repeat(65);
    const unicode = markdown(reportWith(`${composed} ${family}`));
    expect(unicode).toContain(composed);
    expect(unicode).toContain(family);
    expect(unicode).not.toContain('\ufffd');
  });
  it('protects block syntax on original and soft-wrapped lines and preserves indentation', () => {
    const text = markdown(
      reportWith(
        '1. not a list\n- not a list\n---\n===\n    indented\n\twith tab\n' +
          'a '.repeat(48) +
          '- soft wrap',
      ),
    );
    expect(text).toContain(String.raw`1\. not a list`);
    expect(text).toContain(String.raw`\- not a list`);
    expect(text).toContain(String.raw`\---`);
    expect(text).toContain(String.raw`\===`);
    expect(text).toContain('&#32;   indented');
    expect(text).toContain('&#9;with tab');
    expect(text).toContain('\n' + String.raw`\- soft wrap`);
  });
  it('localizes headings and comment labels in English', () => {
    const text = renderMarkdown(report, {
      ...markdownOptions,
      locale: 'en',
    }).toString('utf8');
    expect(text).toContain('### Card 2.1');
    expect(text).toContain('#### Child card 2.1.1');
    expect(text).toContain('**Comments**');
    expect(text).toContain('Votes: 2');
  });
  it('safely names UTF-8 attachments, strips controls and tolerates malformed unicode', () => {
    const header = disposition('../Ретро\r\n"X: bad/\u202e', 'pdf');
    expect(header).toMatch(
      /^attachment; filename="retro-report.pdf"; filename\*=UTF-8''/,
    );
    expect(header).not.toMatch(/[\r\n\u202e]/);
    expect(decodeURIComponent(header.split("UTF-8''")[1])).toContain('Ретро');
    expect(() => disposition('\ud800', 'markdown')).not.toThrow();
  });
  it('releases global permits once and counts only accepted attempts in a rolling minute', () => {
    const service = new ExportService(stub<ExportRepository>({}));
    const user = { sub: 'actor', name: 'Actor', type: 'guest' as const };
    let now = 100000;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const release = service.acquire();
      expect(() => service.acquire()).toThrow(ExportBusyError);
      service.accept(user);
      release();
      release();
      service.acquire()();
      service.accept(user);
      service.accept(user);
      now += 20000;
      expect(() => service.accept(user)).toThrow(ExportBusyError);
      now += 40001;
      expect(() => service.accept(user)).not.toThrow();
    } finally {
      clock.mockRestore();
    }
  });
  it('aborts active HTTP capture, clears scopes and timers, and denies new work on shutdown', async () => {
    jest.useFakeTimers();
    let captured!: AbortSignal;
    let started!: () => void;
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    const repository = stub<ExportRepository>({
      capture: (...args: Parameters<ExportRepository['capture']>) => {
        captured = args[3];
        started();
        return new Promise<FrozenReport>((_resolve, reject) => {
          captured.addEventListener(
            'abort',
            () =>
              reject(
                captured.reason instanceof Error
                  ? captured.reason
                  : new Error('EXPORT_UNAVAILABLE'),
              ),
            {
              once: true,
            },
          );
        });
      },
    });
    const service = new ExportService(repository);
    const controller = new ExportController(service);
    const request = Object.assign(new EventEmitter(), {
      auth: { user: { sub: 'actor', name: 'Actor', type: 'guest' as const } },
    });
    const response = Object.assign(new EventEmitter(), {
      destroyed: false,
      writableFinished: false,
      destroy: jest.fn<void, []>(),
    });
    response.destroy.mockImplementation(() => {
      response.destroyed = true;
      response.emit('close');
    });
    try {
      const pending = controller.download(
        '00000000-0000-4000-8000-000000000001',
        { format: 'pdf' },
        stub<Request>(request),
        stub<Response>(response),
      );
      await entered;
      expect(jest.getTimerCount()).toBe(1);
      await service.onModuleDestroy();
      await pending;
      await service.onModuleDestroy();
      expect(captured.aborted).toBe(true);
      expect(response.destroy).toHaveBeenCalledTimes(1);
      expect(request.listenerCount('aborted')).toBe(0);
      expect(response.listenerCount('close')).toBe(0);
      expect(response.listenerCount('finish')).toBe(0);
      expect(jest.getTimerCount()).toBe(0);
      expect(() => service.acquire()).toThrow('EXPORT_UNAVAILABLE');
      expect(() =>
        service.registerScope(new AbortController(), () => {}),
      ).toThrow('EXPORT_UNAVAILABLE');
      await expect(
        service.render(
          report,
          exportOptions({ format: 'markdown' }),
          new AbortController().signal,
        ),
      ).rejects.toThrow('EXPORT_UNAVAILABLE');
      await expect(
        controller.status(
          '00000000-0000-4000-8000-000000000001',
          stub<Request>(request),
          stub<Response>(response),
        ),
      ).rejects.toThrow('EXPORT_UNAVAILABLE');
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      await service.onModuleDestroy();
      jest.useRealTimers();
    }
  });
});
