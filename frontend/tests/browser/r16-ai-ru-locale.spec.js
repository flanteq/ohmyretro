import { test, expect } from '@playwright/test';
import { aiFixture, openAiViewer } from './r16-ai-summary-fixture';

test.use({ trace: 'off' });
async function settleLayout(page) {
  await page.evaluate(async () => {
    await Promise.all(
      document
        .getAnimations()
        .filter(
          (animation) => animation.effect?.getTiming().iterations !== Infinity,
        )
        .map((animation) => animation.finished.catch(() => {})),
    );
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
  });
}
for (const [language, width, theme] of [
  ['ru', 390, 'dark'],
  ['en', 1440, 'light'],
])
  test(`AI locale terminology covers profile, filters and summary confirmations in ${language} at ${width}/${theme}`, async ({
    page,
  }) => {
    const ru = language === 'ru';
    const mock = await aiFixture(page, {
      language,
      theme,
      override: {
        provider: 'openai-compatible',
        baseUrl: 'https://configured.example/v1',
        authMode: 'none',
        model: 'synthetic-model',
      },
    });
    await page.setViewportSize({ width, height: 1000 });
    await page.goto('/profile');
    await page
      .getByRole('tab', {
        name: ru ? 'ИИ-функции' : 'AI-features',
        exact: true,
      })
      .click();
    await expect(page.locator('.ai-profile')).toHaveAttribute(
      'aria-label',
      ru ? 'ИИ-настройки' : 'AI settings',
    );
    await expect(
      page.locator('.ai-settings-form:not(.ai-model-form)'),
    ).toContainText(
      ru
        ? 'Настройки подключения для ИИ-функций.'
        : 'Connection settings for AI features.',
    );
    await expect(
      page.getByRole('button', {
        name: ru
          ? 'Подключение к ИИ: Мои настройки'
          : 'AI connection: My settings',
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', {
        name: ru
          ? 'Провайдер: OpenAI-compatible'
          : 'Provider: OpenAI-compatible',
        exact: true,
      }),
    ).toBeVisible();
    await expect(page.getByLabel('Endpoint', { exact: true })).toHaveValue(
      'https://configured.example/v1',
    );
    await page
      .getByRole('button', {
        name: ru
          ? 'Удалить личные ИИ-настройки и ключ'
          : 'Delete personal AI settings and key',
        exact: true,
      })
      .click();
    const confirmation = page.locator('.confirmation-dialog');
    await expect(confirmation.getByRole('heading')).toHaveText(
      ru ? 'Удаление ИИ-настроек' : 'Delete AI settings',
    );
    await expect(confirmation).toContainText(
      ru ? 'настройки ИИ-интеграций' : 'personal AI integration settings',
    );
    await page.keyboard.press('Escape');
    await page.goto('/myboards');
    await page
      .getByRole('button', {
        name: ru ? 'Доп. фильтры' : 'More filters',
        exact: true,
      })
      .click();
    const title = ru ? 'ИИ-сводка' : 'AI Summary';
    await settleLayout(page);
    const filter = page.locator('.myboards-ai-summary-filter .choice-trigger');
    await expect(filter).toHaveAccessibleName(
      `${title}: ${ru ? 'Неважно' : 'Any'}`,
    );
    await page
      .getByRole('button', {
        name: ru ? 'Доп. фильтры' : 'More filters',
        exact: true,
      })
      .click();
    await settleLayout(page);
    const actions = page.locator('.tile-actions').getByRole('button', {
      name: ru ? 'Действия' : 'Actions',
      exact: true,
    });
    await actions.scrollIntoViewIfNeeded();
    await settleLayout(page);
    await openAiViewer(page);
    const dialog = page.locator('.ai-summary-dialog');
    await expect(dialog.getByRole('heading', { level: 2 })).toHaveText(title);
    await expect(dialog).not.toContainText(
      ru
        ? 'ИИ-сводка: проверьте выводы.'
        : 'AI summary: review its conclusions.',
    );
    await dialog
      .getByRole('button', {
        name: ru ? 'Удалить ИИ-сводку' : 'Delete AI Summary',
        exact: true,
      })
      .click();
    await expect(confirmation.getByRole('heading')).toHaveText(
      ru ? 'Удалить сохранённую ИИ-сводку?' : 'Delete the saved AI Summary?',
    );
    await expect(confirmation).toContainText(
      ru
        ? 'Сохранённая ИИ-сводка будет удалена'
        : 'The saved summary will be deleted',
    );
    await page.keyboard.press('Escape');
    await dialog
      .getByRole('button', {
        name: ru ? 'Создать заново' : 'Create again',
        exact: true,
      })
      .click();
    await expect(dialog.getByRole('heading', { level: 2 })).toHaveText(
      ru ? 'Создать ИИ-сводку?' : 'Create AI Summary?',
    );
    await expect(
      dialog.getByRole('button', {
        name: ru ? 'Передать данные и создать' : 'Send data and create',
        exact: true,
      }),
    ).toBeEnabled();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: test
        .info()
        .outputPath(`ai-locale-${language}-${width}-${theme}.png`),
      fullPage: true,
      animations: 'disabled',
    });
    expect(mock.profileMutations).toEqual([]);
    expect(mock.mutations).toEqual([]);
    expect(mock.errors).toEqual([]);
  });
