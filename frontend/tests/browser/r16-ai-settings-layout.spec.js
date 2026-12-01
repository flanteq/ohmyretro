import { test, expect } from '@playwright/test';
import { aiFixture } from './r16-ai-summary-fixture';

for (const width of [390, 1440])
  for (const theme of ['light', 'dark'])
    test(`AI settings deletion has no stretched hit area and key actions align at ${width}/${theme}`, async ({
      page,
    }) => {
      const mock = await aiFixture(page, {
        theme,
        override: {
          provider: 'openai-compatible',
          baseUrl: 'https://own.example/v1',
          authMode: 'bearer',
          model: 'saved-alias',
        },
      });
      await page.setViewportSize({ width, height: 1100 });
      await page.goto('/profile');
      await page.getByRole('tab', { name: 'ИИ-функции', exact: true }).click();
      const remove = page.getByRole('button', {
        name: 'Удалить личные ИИ-настройки и ключ',
        exact: true,
      });
      await expect(remove).toBeVisible();
      await remove.scrollIntoViewIfNeeded();
      const button = await remove.boundingBox();
      const form = await page
        .locator('.ai-settings-form')
        .first()
        .boundingBox();
      expect(button.width).toBeLessThan(form.width - 12);
      // This point was inside the stretched destructive button before the fix.
      await page.mouse.click(
        form.x + form.width - 5,
        button.y + button.height / 2,
      );
      await expect(page.locator('.confirmation-dialog')).toHaveCount(0);
      expect(mock.profileMutations).toEqual([]);
      await remove.click();
      const confirmation = page.locator('.confirmation-dialog');
      await expect(confirmation).toBeVisible();
      await expect(confirmation.getByRole('heading')).toHaveText(
        'Удаление ИИ-настроек',
      );
      await expect(confirmation.locator('.confirmation-message')).toContainText(
        'сохранённый API-ключ',
      );
      await expect(confirmation.locator('.confirmation-message')).toContainText(
        'с учётом действующей квоты',
      );
      await confirmation
        .getByRole('button', { name: 'Не удалять', exact: true })
        .click();
      await expect(confirmation).toHaveCount(0);
      await expect(remove).toBeFocused();
      expect(mock.profileMutations).toEqual([]);

      const endpoint = page.getByLabel('Endpoint', { exact: true });
      const replace = page.getByRole('button', {
        name: 'Заменить ключ',
        exact: true,
      });
      const keyRemove = page.getByRole('button', {
        name: 'Удалить ключ',
        exact: true,
      });
      const connection = page
        .locator('.profile-preference-field')
        .filter({ hasText: 'Соединение' })
        .locator('.choice-trigger');
      const endpointBox = await endpoint.boundingBox();
      const replaceBox = await replace.boundingBox();
      const keyRemoveBox = await keyRemove.boundingBox();
      const connectionBox = await connection.boundingBox();
      expect(Math.abs(replaceBox.x - endpointBox.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(replaceBox.x - connectionBox.x)).toBeLessThanOrEqual(1);
      expect(keyRemoveBox.y).toBe(replaceBox.y);
      await replace.click();
      await expect(
        page.getByLabel('Новый API-ключ', { exact: true }),
      ).toBeVisible();
      expect(mock.profileMutations).toEqual([]);
      expect(mock.errors).toEqual([]);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await page.screenshot({
        path: test.info().outputPath(`settings-${width}-${theme}.png`),
      });
    });

test('AI settings deletion confirmation has a concise English title and a separate explanation', async ({
  page,
}) => {
  const mock = await aiFixture(page, {
    language: 'en',
    override: {
      provider: 'openai-compatible',
      baseUrl: 'https://own.example/v1',
      authMode: 'bearer',
      model: 'saved-alias',
    },
  });
  await page.goto('/profile');
  await page.getByRole('tab', { name: 'AI-features', exact: true }).click();
  await page
    .getByRole('button', {
      name: 'Delete personal AI settings and key',
      exact: true,
    })
    .click();
  const confirmation = page.locator('.confirmation-dialog');
  await expect(confirmation.getByRole('heading')).toHaveText(
    'Delete AI settings',
  );
  await expect(confirmation.locator('.confirmation-message')).toContainText(
    'saved API key',
  );
  await expect(confirmation.locator('.confirmation-message')).toContainText(
    'subject to its current quota',
  );
  await confirmation
    .getByRole('button', { name: 'Do not delete', exact: true })
    .click();
  expect(mock.profileMutations).toEqual([]);
  expect(mock.errors).toEqual([]);
});

for (const language of ['ru', 'en'])
  test(`AI settings deletion layout uses Set key when no key is configured in ${language}`, async ({
    page,
  }) => {
    const mock = await aiFixture(page, {
      language,
      keyConfigured: false,
      override: {
        provider: 'openai-compatible',
        baseUrl: 'https://own.example/v1',
        authMode: 'bearer',
        model: 'saved-alias',
      },
    });
    await page.goto('/profile');
    await page
      .getByRole('tab', {
        name: language === 'ru' ? 'ИИ-функции' : 'AI-features',
        exact: true,
      })
      .click();
    await expect(
      page.getByRole('button', {
        name: language === 'ru' ? 'Заменить ключ' : 'Replace key',
        exact: true,
      }),
    ).toHaveCount(0);
    await page
      .getByRole('button', {
        name: language === 'ru' ? 'Установить ключ' : 'Set API key',
        exact: true,
      })
      .click();
    const input = page.getByLabel(language === 'ru' ? 'API-ключ' : 'API key', {
      exact: true,
    });
    await expect(input).toBeVisible();
    await expect(input).toHaveAttribute('type', 'password');
    expect(mock.profileMutations).toEqual([]);
    expect(mock.errors).toEqual([]);
  });

for (const language of ['ru', 'en'])
  test(`AI settings deletion feedback also uses a finish flag and action label in ${language}`, async ({
    page,
  }) => {
    const mock = await aiFixture(page, {
      language,
      phase: 'created',
      result: false,
    });
    await page.goto('/myboards');
    const trigger = page.locator('.tile-actions button').last();
    await trigger.scrollIntoViewIfNeeded();
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    await trigger.click();
    const finish = page.getByRole('menuitem', {
      name: language === 'ru' ? 'Завершить' : 'Finish',
      exact: true,
    });
    await expect(finish.locator('.retro-board-finish-icon')).toHaveCount(1);
    await expect(finish.locator('.lucide-square')).toHaveCount(0);
    await page.screenshot({
      path: `/evidence/evidence/finish-menu-${language}.png`,
    });
    await expect(
      page.getByRole('menuitem', {
        name: language === 'ru' ? 'Закрыть' : 'Close',
        exact: true,
      }),
    ).toHaveCount(0);
    await finish.click();
    const confirmation = page.locator('.confirmation-dialog');
    await expect(confirmation.getByRole('heading')).toHaveText(
      language === 'ru'
        ? 'Завершить ретроспективу?'
        : 'Finish this retrospective?',
    );
    await confirmation
      .getByRole('button', {
        name: language === 'ru' ? 'Назад' : 'Back',
        exact: true,
      })
      .click();
    expect(mock.commands).toEqual([]);
    expect(mock.errors).toEqual([]);
  });
