import { test, expect } from '@playwright/test';
import {
  aiFixture,
  aiBoard,
  consentTableValue,
  openAiViewer,
} from './r16-ai-summary-fixture';

test.use({ trace: 'off' });
for (const [language, width, theme] of [
  ['ru', 390, 'dark'],
  ['en', 1440, 'light'],
  ['ru', 320, 'dark'],
])
  test(`AI dialog UX keeps error recovery and concise consent in ${language} at ${width}/${theme}`, async ({
    page,
  }) => {
    const ru = language === 'ru';
    const mock = await aiFixture(page, {
      language,
      theme,
      result: false,
      authMode: 'bearer',
    });
    let previewCount = 0;
    await page.route('**/api/boards/*/ai-summary/preview', async (route) => {
      previewCount++;
      const body = route.request().postDataJSON();
      await route.fulfill({
        json: {
          protocol: 'ai-summary-v1',
          boardId: aiBoard,
          revision: mock.snapshot().revision,
          ...body,
          previewToken: `synthetic-dialog-preview-${previewCount}`,
          expiresAt: new Date(
            Date.now() +
              (previewCount === 1
                ? width === 320
                  ? 60_000
                  : -10_000
                : 300000),
          ).toISOString(),
          route: {
            source: 'server_default',
            provider: 'openai-compatible',
            model: 'synthetic-model',
            recipient: {
              origin: 'https://configured.example',
              basePath: '/',
              downstreamKnown: false,
            },
            transportMode: 'direct',
            authMode: 'bearer',
          },
          quota: { kind: 'dev_bypass', available: true },
          contextScope: 'cards-counts-v2',
          contextBytes: 100,
          consentVersion: 1,
          limits: {},
          warnings: [],
        },
      });
    });
    mock.failNextRead();
    await page.setViewportSize({ width, height: 1000 });
    await page.goto('/myboards');
    await openAiViewer(page);
    const dialog = page.locator('.ai-summary-dialog');
    const retry = dialog.getByRole('button', {
      name: ru ? 'Повторить' : 'Try again',
      exact: true,
    });
    await expect(
      dialog.getByRole('button', {
        name: ru ? 'Обновить состояние' : 'Refresh status',
        exact: true,
      }),
    ).toHaveCount(0);
    await expect(retry).toBeVisible();
    await retry.click();
    await expect(dialog).toContainText(
      ru
        ? 'Сохранённой ИИ-сводки пока нет.'
        : 'There is no saved AI summary yet.',
    );
    await expect(
      dialog.locator('.ai-dialog-footnote, .ai-viewer-tools'),
    ).toHaveCount(0);
    await dialog
      .getByRole('button', {
        name: ru ? 'Создать ИИ-сводку' : 'Create AI Summary',
        exact: true,
      })
      .click();
    const details = dialog.getByRole('table');
    await expect(details).toBeVisible();
    await expect(details.getByRole('rowheader')).toContainText(
      ru
        ? [
            /^Провайдер$/,
            /^Адрес сервиса$/,
            /^Данные$/,
            /^Квота$/,
            /^ИИ-профили$/,
          ]
        : [
            /^Provider$/,
            /^Service address$/,
            /^Data$/,
            /^Quota$/,
            /^AI profiles$/,
          ],
    );
    const quota = consentTableValue(details, ru ? 'Квота' : 'Quota');
    await expect(quota).toBeVisible();
    await expect(quota).toHaveText(ru ? 'Без лимита' : 'Unlimited');
    await expect(
      details.getByRole('link', {
        name: ru ? 'Создать ИИ-профиль' : 'Create an AI profile',
        exact: true,
      }),
    ).toBeVisible();
    expect(
      await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
    await expect(dialog).toContainText(
      ru
        ? 'После подтверждения запроса указанные выше данные ретроспективы будут переданы указанному сервису.'
        : 'After you confirm the request, the retrospective data listed above will be sent to the specified service.',
    );
    await expect(dialog).toContainText(
      ru
        ? 'тексты комментариев и созданные задачи не передаются.'
        : 'comment text and created tasks are not sent.',
    );
    await expect(dialog).toContainText(
      ru
        ? 'Запрос может расходовать квоту сервиса и средства владельца API-ключа.'
        : 'The request may use the service quota and the API key owner’s funds.',
    );
    await expect(dialog).toContainText(
      ru
        ? 'После создания запроса на ИИ-сводку доску нельзя переоткрыть до завершения выполнения или отмены запроса.'
        : 'After an AI Summary request is created, the board cannot be reopened until the request finishes or is cancelled.',
    );
    await expect(dialog).not.toContainText(
      ru
        ? 'Для отладки суточная квота отключена.'
        : 'The daily quota is disabled for debugging.',
    );
    if (width === 320) {
      // Expire the proof and activate the still-visible submit in a single task,
      // before the one-second clock can redraw the footer.
      await dialog.evaluate((el) => {
        document.documentElement.dataset.visualStyle = 'folio';
        const now = Date.now;
        Date.now = () => now() + 120_000;
        el.querySelector('.consent-primary button').click();
      });
      expect(mock.mutations).toEqual([]);
    }
    await expect(dialog).toContainText(
      ru
        ? 'Срок подтверждения истёк. Нажмите «Повторить», затем подтвердите передачу данных.'
        : 'Confirmation expired. Select “Try again”, then confirm sending the data.',
    );
    const actions = dialog.locator('.modal-actions');
    await expect(actions.getByRole('button')).toHaveCount(2);
    await expect(retry).toHaveClass(/button primary/);
    await retry.scrollIntoViewIfNeeded();
    await dialog.screenshot({
      path: test.info().outputPath(`expired-summary-${width}.png`),
    });
    await retry.focus();
    await page.keyboard.press('Enter');
    await expect(
      dialog.getByRole('button', {
        name: ru ? 'Передать данные и создать' : 'Send data and create',
        exact: true,
      }),
    ).toBeEnabled();
    expect(previewCount).toBe(2);
    expect(mock.mutations).toEqual([]);
    await expect(actions.getByRole('button').last()).toBeFocused();
    await dialog
      .getByRole('button', { name: ru ? 'Отмена' : 'Cancel', exact: true })
      .click();
    for (const status of ['queued', 'pending']) {
      if (status === 'queued') mock.queue();
      else mock.pending();
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(dialog.locator('.ai-job-status')).toHaveText(
        status === 'queued'
          ? ru
            ? 'В очереди'
            : 'Queued'
          : ru
            ? 'Генерация'
            : 'Generating',
      );
      const job = dialog.locator('.ai-job-state');
      await expect(job).toContainText(
        ru
          ? 'Если запрос не завершится до'
          : 'If the request has not finished by',
      );
      await expect(job).toContainText(
        ru
          ? 'Для новой попытки создайте запрос заново.'
          : 'Create a new request to try again.',
      );
      await expect(job).not.toContainText('{date}');
      await expect(dialog.locator('.ai-dialog-footnote')).toHaveCount(0);
      const typography = await dialog.evaluate((element) => {
        const name = getComputedStyle(element.querySelector('.ai-board-name'));
        const status = getComputedStyle(
          element.querySelector('.ai-job-status'),
        );
        const hints = [...element.querySelectorAll('.ai-job-state > p')].map(
          (node) => {
            const style = getComputedStyle(node);
            return [style.fontSize, style.fontWeight, style.color];
          },
        );
        const panel = element.getBoundingClientRect();
        const last = element
          .querySelector('.ai-summary-content')
          .getBoundingClientRect();
        return {
          nameSize: parseFloat(name.fontSize),
          statusSize: parseFloat(status.fontSize),
          hints,
          bottomSpace: panel.bottom - last.bottom,
          padding: parseFloat(getComputedStyle(element).paddingBottom),
        };
      });
      expect(typography.nameSize).toBeGreaterThan(typography.statusSize);
      expect(
        typography.hints.every(
          (hint) => String(hint) === String(typography.hints[0]),
        ),
      ).toBe(true);
      expect(typography.bottomSpace - typography.padding).toBeLessThanOrEqual(
        2,
      );
      await dialog.screenshot({
        path: test
          .info()
          .outputPath(`ai-job-${status}-${language}-${width}-${theme}.png`),
        animations: 'disabled',
      });
    }
    expect(mock.mutations).toEqual([]);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect(mock.errors).toEqual([]);
  });
