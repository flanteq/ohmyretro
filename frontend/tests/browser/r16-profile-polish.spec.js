import { test, expect } from '@playwright/test';
import { aiFixture, syntheticKey } from './r16-ai-summary-fixture';

test.use({ trace: 'off' });
const endpoint = {
  provider: 'openai-compatible',
  baseUrl: 'https://own.example/v1',
  authMode: 'bearer',
  model: 'saved-alias',
};
const cloudflare = {
  provider: 'cloudflare-workers-ai',
  baseUrl: 'https://api.cloudflare.com/client/v4/accounts/own-account/ai/run',
  accountId: 'own-account',
  authMode: 'bearer',
  model: 'saved-alias',
};
async function openMenu(page, trigger) {
  await trigger.scrollIntoViewIfNeeded();
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await trigger.focus();
  await page.keyboard.press('ArrowDown');
}
async function choose(page, label, option) {
  await openMenu(page, page.getByRole('button', { name: label, exact: true }));
  await page.getByRole('menuitemradio', { name: option, exact: true }).click();
}
async function openAi(page, language = 'ru') {
  await page.goto('/profile');
  await page
    .getByRole('tab', {
      name: language === 'ru' ? 'ИИ-функции' : 'AI-features',
      exact: true,
    })
    .click();
}

for (const [width, theme, language] of [
  [320, 'dark', 'ru'],
  [390, 'dark', 'en'],
  [1440, 'light', 'ru'],
  [390, 'light', 'ru'],
  [1440, 'dark', 'en'],
])
  test(`profile polish aligns avatar and language fields and preserves language keyboard behavior at ${width}/${theme}/${language}`, async ({
    page,
  }) => {
    const mock = await aiFixture(page, { theme, language });
    await page.setViewportSize({ width, height: 1000 });
    await page.goto('/profile');
    const avatar = page.locator('.profile-avatar');
    await expect(avatar.locator(':scope > span')).toHaveText(
      language === 'ru' ? 'Аватар' : 'Avatar',
    );
    await expect(avatar.getByRole('heading')).toHaveCount(0);
    const upload = avatar.locator('button').filter({
      hasText: language === 'ru' ? 'Загрузить фото' : 'Upload photo',
    });
    const hint = avatar.locator('.hint');
    const uploadBox = await upload.boundingBox();
    const hintBox = await hint.boundingBox();
    const labelBox = await avatar.locator(':scope > span').evaluate((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getBoundingClientRect().toJSON();
    });
    if (width > 540)
      expect(
        Math.abs(
          labelBox.y + labelBox.height / 2 - uploadBox.y - uploadBox.height / 2,
        ),
      ).toBeLessThanOrEqual(3);
    expect(Math.abs(hintBox.x - uploadBox.x)).toBeLessThanOrEqual(1);
    expect(hintBox.y).toBeGreaterThanOrEqual(uploadBox.y + uploadBox.height);
    const controls = page.locator(
      '.profile-language .choice-trigger, .profile-preferences .choice-trigger',
    );
    await expect(controls).toHaveCount(4);
    const languageBox = await controls.first().boundingBox();
    for (const control of await controls.all()) {
      const box = await control.boundingBox();
      expect(Math.abs(box.x - uploadBox.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(box.width - languageBox.width)).toBeLessThanOrEqual(1);
      expect(Math.abs(box.height - languageBox.height)).toBeLessThanOrEqual(1);
      await openMenu(page, control);
      const menu = page.getByRole('menu');
      await expect(menu).toBeVisible();
      await expect(menu.locator(':focus')).toHaveCount(1);
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
      await expect(control).toBeFocused();
    }
    const languageTrigger = page.locator('.profile-language .choice-trigger');
    await expect(languageTrigger).toContainText(
      language === 'ru' ? 'Русский' : 'English',
    );
    await expect(languageTrigger.locator('.language-flag')).toHaveAttribute(
      'data-flag',
      language,
    );
    const headerLanguage = page.locator('header .language-trigger');
    await expect(headerLanguage).toHaveText('');
    await expect(headerLanguage.locator('.language-flag')).toHaveCount(1);
    await openMenu(page, languageTrigger);
    const options = page.getByRole('menuitemradio');
    await expect(options).toHaveCount(2);
    await expect(
      page.getByRole('menuitemradio', {
        name: language === 'ru' ? 'Русский' : 'English',
        exact: true,
      }),
    ).toBeFocused();
    await expect(page.getByRole('menu').locator('.language-flag')).toHaveCount(
      2,
    );
    await page.keyboard.press('Escape');
    await expect(languageTrigger).toBeFocused();
    await openMenu(page, languageTrigger);
    await page.keyboard.press(language === 'ru' ? 'End' : 'Home');
    await page.keyboard.press('Enter');
    await expect(languageTrigger).toBeFocused();
    await expect(languageTrigger).toContainText(
      language === 'ru' ? 'English' : 'Русский',
    );
    await expect(headerLanguage.locator('.language-flag')).toHaveAttribute(
      'data-flag',
      language === 'ru' ? 'en' : 'ru',
    );
    await openMenu(page, languageTrigger);
    await page.locator('.profile-identity h2').click();
    await expect(page.getByRole('menu')).toHaveCount(0);
    expect(mock.preferenceMutations).toEqual([]);
    expect(mock.profileMutations).toEqual([]);
    expect(mock.errors).toEqual([]);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: test.info().outputPath(`profile-polish-${width}-${theme}.png`),
      fullPage: true,
      animations: 'disabled',
    });
  });

for (const [language, provider] of [
  ['ru', 'account'],
  ['en', 'endpoint'],
])
  test(`profile polish places ${provider} key guidance below actions and permits keep in ${language}`, async ({
    page,
  }) => {
    const override = provider === 'account' ? cloudflare : endpoint;
    const mock = await aiFixture(page, { language, override });
    await openAi(page, language);
    const input = page.getByLabel(
      provider === 'account' ? 'Cloudflare Account ID' : 'Endpoint',
      { exact: true },
    );
    const saved =
      provider === 'account' ? override.accountId : override.baseUrl;
    const edited =
      provider === 'account' ? 'new-account' : 'https://new.example/v1';
    const keyState = page.locator('.ai-key-state');
    const hint = keyState.locator('..').getByRole('status');
    const replaceName = language === 'ru' ? 'Заменить ключ' : 'Replace key';
    const removeName = language === 'ru' ? 'Удалить ключ' : 'Delete key';
    const resetName =
      language === 'ru' ? 'Отменить изменения' : 'Discard changes';
    await expect(hint).toHaveCount(0);
    await input.fill(edited);
    const lead = provider === 'account' ? 'Account ID' : 'Endpoint';
    await expect(hint).toContainText(
      language === 'ru' ? `${lead} изменён.` : `${lead} changed.`,
    );
    await expect(hint).toContainText(
      language === 'ru'
        ? 'может потребоваться другой API-ключ.'
        : 'may require a different API key.',
    );
    const actionsBox = await keyState.boundingBox();
    const hintBox = await hint.boundingBox();
    expect(hintBox.y).toBeGreaterThanOrEqual(actionsBox.y + actionsBox.height);
    expect(Math.abs(hintBox.x - actionsBox.x)).toBeLessThanOrEqual(1);
    await input.fill(` ${saved} `);
    await expect(hint).toHaveCount(0);
    await input.fill(edited);
    await expect(hint).toBeVisible();
    await page.getByRole('button', { name: replaceName, exact: true }).click();
    await expect(hint).toHaveCount(0);
    const secretInput = page.getByLabel(
      language === 'ru' ? 'Новый API-ключ' : 'New API key',
      { exact: true },
    );
    await secretInput.fill(syntheticKey);
    const remove = page.getByRole('button', { name: removeName, exact: true });
    await remove.click();
    await expect(page.locator('.confirmation-dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(remove).toBeFocused();
    await expect(secretInput).toHaveValue(syntheticKey);
    expect(mock.profileMutations).toEqual([]);
    await page
      .locator('.ai-settings-form')
      .first()
      .getByRole('button', { name: resetName, exact: true })
      .click();
    await input.fill(edited);
    await remove.click();
    await page
      .locator('.confirmation-dialog')
      .getByRole('button', {
        name: language === 'ru' ? 'Не удалять' : 'Do not delete',
        exact: true,
      })
      .click();
    await expect(remove).toBeFocused();
    await expect(hint).toBeVisible();
    expect(mock.profileMutations).toEqual([]);
    await choose(
      page,
      language === 'ru'
        ? 'Подключение к ИИ: Мои настройки'
        : 'AI connection: My settings',
      language === 'ru' ? 'Настройки сервера' : 'Server settings',
    );
    await expect(page.locator('.ai-key-state')).toHaveCount(0);
    await choose(
      page,
      language === 'ru'
        ? 'Подключение к ИИ: Настройки сервера'
        : 'AI connection: Server settings',
      language === 'ru' ? 'Мои настройки' : 'My settings',
    );
    await expect(hint).toBeVisible();
    if (provider === 'endpoint') {
      await choose(
        page,
        language === 'ru' ? 'Авторизация: API-ключ' : 'Authentication: API key',
        language === 'ru'
          ? 'Без ключа (если разрешено сервером)'
          : 'No key (if allowed by the server)',
      );
      await expect(hint).toHaveCount(0);
      await choose(
        page,
        language === 'ru'
          ? 'Авторизация: Без ключа (если разрешено сервером)'
          : 'Authentication: No key (if allowed by the server)',
        language === 'ru' ? 'API-ключ' : 'API key',
      );
      await expect(hint).toBeVisible();
    }
    await page.locator('.ai-save-connection').click();
    await expect.poll(() => mock.profileMutations.length).toBe(1);
    expect(mock.profileMutations[0].apiKey).toEqual({ operation: 'keep' });
    await expect(hint).toHaveCount(0);
    await input.fill(saved);
    await remove.click();
    await page
      .locator('.confirmation-dialog')
      .getByRole('button', { name: removeName, exact: true })
      .click();
    await expect.poll(() => mock.profileMutations.length).toBe(2);
    expect(mock.profileMutations[1]).toEqual({
      ...mock.profileMutations[0],
      expectedRevision: '2',
      apiKey: { operation: 'remove' },
    });
    await expect(input).toHaveValue(saved);
    await expect(page.locator('.ai-save-connection')).toBeEnabled();
    await expect(hint).toHaveCount(0);
    expect(mock.errors).toEqual([]);
  });
