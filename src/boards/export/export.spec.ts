import { ExportService, ExportBusyError } from './export.service';
import { ExportRepository } from './export.repository';
import { disposition, exportOptions, BoardReport } from './export.types';
import { renderMarkdown } from './report-render';
import { stub } from '../../../test/test-types';
import { ExportController } from './export.controller';
import { EventEmitter } from 'node:events';
import type { Request, Response } from 'express';
import type { FrozenReport, ReportCard } from './export.types';

const report: BoardReport = {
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
function tableRows(value: string) {
  return value.split('\n').filter((line) => line.startsWith('|'));
}
function literalText(value: string) {
  return value
    .replace(/<br>/g, '\n')
    .replace(/&#(\d+);/g, (_match: string, code: string) =>
      String.fromCodePoint(Number(code)),
    )
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}
describe('R6 safe complete report contracts', () => {
  it('defaults authors and locale and rejects unsupported/ambiguous options', () => {
    expect(exportOptions({ format: 'pdf' })).toEqual({
      format: 'pdf',
      includeAuthors: true,
      locale: 'ru',
    });
    expect(
      exportOptions({
        format: 'markdown',
        includeAuthors: false,
        locale: 'en',
      }),
    ).toEqual({ format: 'markdown', includeAuthors: false, locale: 'en' });
    for (const value of [
      null,
      [],
      { format: 'html' },
      { format: 'pdf', includeAuthors: 'false' },
      { format: 'pdf', locale: 'fr' },
      { format: 'pdf', anonymous: false },
    ])
      expect(() => exportOptions(value)).toThrow('VALIDATION_ERROR');
  });
  it('renders one GFM table with complete groups, comments, authors and metadata', () => {
    const text = markdown();
    const rows = tableRows(text);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toBe('| Пустая | Колонка |');
    expect(rows[1]).toBe('| --- | --- |');
    expect(rows[2]).toContain('| — | **Карточка 2.1**<br>');
    expect(rows[2]).toContain('**Дочерняя карточка 2.1.1**');
    expect(rows[2].match(/\*\*Комментарии\*\*/g)).toHaveLength(2);
    const decoded = literalText(text);
    expect(decoded).toContain(report.title);
    expect(decoded).toContain(`Доска создана: ${report.created}`);
    expect(decoded).toContain(`Снимок: ${report.captured}`);
    expect(decoded).toContain('Фаза: завершено');
    for (const item of [
      report.columns[1].cards[0],
      report.columns[1].cards[0].children[0],
    ]) {
      expect(decoded).toContain(item.text);
      expect(decoded).toContain(`Автор: ${item.author}`);
      expect(decoded).toContain(`Голоса: ${item.votes}`);
      for (const comment of item.comments) {
        expect(decoded).toContain(comment.text);
        expect(decoded).toContain(`Автор: ${comment.author}`);
      }
    }
    expect(text).not.toContain('`');
    expect(text).not.toMatch(/<\/?(?:script|img|a|code|pre)\b/i);
  });
  it('keeps column order and aligns unequal top-level card counts without extra child rows', () => {
    const text = markdown({
      ...report,
      columns: [
        { name: 'Second | <br>', cards: [cardWith('A'), cardWith('B')] },
        report.columns[1],
        report.columns[0],
      ],
    });
    const rows = tableRows(text);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toBe('| Second &#124; &lt;br&gt; | Колонка | Пустая |');
    for (const row of rows) expect(row.split('|')).toHaveLength(5);
    expect(rows[2]).toContain('**Карточка 1.1**<br>A<br>Голоса: 0');
    expect(rows[3]).toBe('| **Карточка 1.2**<br>B<br>Голоса: 0 | — | — |');
  });
  it('retains headers and an empty label row when all columns have no cards', () => {
    const text = markdown({
      ...report,
      columns: [
        { name: 'A', cards: [] },
        { name: 'B', cards: [] },
      ],
    });
    expect(tableRows(text)).toEqual([
      '| A | B |',
      '| --- | --- |',
      '| Нет карточек | Нет карточек |',
    ]);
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
  it('escapes table delimiters, HTML, Markdown and extended autolinks as literal text', () => {
    const hostile =
      '<img src=x onerror=alert(1)> &amp; \\| `code` **bold** _em_ ~~del~~ [link](javascript:x) ![img](x) <a@b.test> www.example.test https://example.test mail@example.test\r\n| fake | row |\rnext\nlast';
    const text = markdown(reportWith(hostile));
    const row = tableRows(text)[2];
    expect(row.split('|')).toHaveLength(3);
    expect(text).toContain('&lt;img');
    expect(literalText(row)).toContain(' &amp; ');
    expect(text).toContain('&#92;&#124;');
    expect(text).toContain('&#96;code&#96;');
    expect(text).toContain('www&#46;example&#46;test');
    expect(text).toContain('https&#58;&#47;&#47;example&#46;test');
    expect(text).toContain('mail&#64;example&#46;test');
    expect(text).not.toContain('`');
    expect(text).not.toContain('![img]');
    expect(text).not.toContain('<img');
    expect(literalText(row)).toContain(hostile.replace(/\r\n?|\n/g, '\n'));
    expect(text.match(/<[^>]*>/g)?.every((tag) => tag === '<br>')).toBe(true);
  });
  it('preserves long prose and every symbol of long tokens while adding safe line breaks', () => {
    const prose =
      'Обычные слова остаются вместе и переносятся при отображении. '.repeat(
        300,
      );
    const token = 'Д'.repeat(10017);
    const text = markdown(reportWith(prose + token));
    expect(text).toContain(prose.replace(/\./g, '&#46;'));
    expect(text).toContain('Д'.repeat(32) + '<br>' + 'Д'.repeat(32));
    expect(text).not.toContain('Д'.repeat(33));
    expect(literalText(text).replace(/\n/g, '')).toContain(prose + token);
    expect(text).not.toContain('…');
  });
  it('breaks only runs above 64 graphemes and keeps composed and ZWJ characters intact', () => {
    const composed = 'е\u0301';
    const family = '👩🏽‍💻';
    const text = markdown(
      reportWith(
        `${'x'.repeat(64)} ${composed.repeat(64)} ${composed.repeat(65)} ${family.repeat(65)}`,
      ),
    );
    expect(text).toContain('x'.repeat(64));
    expect(text).toContain(composed.repeat(64) + ' ');
    expect(text).toContain(
      composed.repeat(32) + '<br>' + composed.repeat(32) + '<br>' + composed,
    );
    expect(text).toContain(
      family.repeat(32) + '<br>' + family.repeat(32) + '<br>' + family,
    );
    expect(literalText(text).replace(/\n/g, '')).toContain(composed.repeat(65));
    expect(literalText(text).replace(/\n/g, '')).toContain(family.repeat(65));
    expect(text).not.toContain('\ufffd');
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
