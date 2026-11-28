import { test, expect } from '@playwright/test';
import { aiFixture, openAiViewer } from './r16-ai-summary-fixture';

test.use({ trace: 'off' });
const aiTab = (page, language = 'ru') =>
  page.getByRole('tab', {
    name: language === 'ru' ? 'ИИ-функции' : 'AI-features',
    exact: true,
  });
const serverMarker = '/client/v4/accounts/synthetic-server-account/ai/v1';
const personalPath = '/personal-owner/v1';
const override = {
  provider: 'openai-compatible',
  model: 'synthetic-personal-model',
  baseUrl: 'https://configured.example/personal-owner/v1',
  authMode: 'bearer',
};
async function source(page, label, option) {
  const trigger = page.getByRole('button', { name: label, exact: true });
  await trigger.scrollIntoViewIfNeeded();
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await trigger.focus();
  await page.keyboard.press('ArrowDown');
  await page.getByRole('menuitemradio', { name: option, exact: true }).click();
}

test('server AI settings show concise connection form and origin without source/account metadata', async ({
  page,
}) => {
  const mock = await aiFixture(page, { serverBasePath: serverMarker });
  await page.goto('/profile');
  await aiTab(page).click();
  const form = page.locator('.ai-settings-form').first();
  await expect(
    page.getByRole('heading', { name: 'ИИ-настройки', exact: true }),
  ).toHaveCount(0);
  await expect(form).toContainText('Настройки подключения для ИИ-функций.');
  await expect(
    page.getByRole('button', {
      name: 'Подключение к ИИ: Настройки сервера',
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.locator('.ai-settings-recipient dd')).toHaveText(
    'https://configured.example',
  );
  expect(
    await page
      .locator('.ai-settings-recipient dd')
      .evaluate((node) => getComputedStyle(node).fontSize),
  ).toBe('13px');
  await expect(form).not.toContainText('synthetic-server-account');
  await expect(form).not.toContainText('Прямое подключение запрещено');
  await source(page, 'Подключение к ИИ: Настройки сервера', 'Мои настройки');
  await expect(page.locator('.ai-settings-recipient')).toHaveCount(0);
  await page.getByLabel('Endpoint', { exact: true }).fill(override.baseUrl);
  await expect(page.getByLabel('Модель', { exact: true })).toHaveCount(0);
  await source(page, 'Подключение к ИИ: Мои настройки', 'Настройки сервера');
  await expect(page.locator('.ai-settings-recipient dd')).toHaveText(
    'https://configured.example',
  );
  await source(page, 'Подключение к ИИ: Настройки сервера', 'Мои настройки');
  await expect(page.getByLabel('Endpoint', { exact: true })).toHaveValue(
    override.baseUrl,
  );
  await expect(page.getByLabel('Модель', { exact: true })).toHaveCount(0);
  expect(mock.profileMutations).toEqual([]);
  expect(mock.errors).toEqual([]);
});

for (const language of ['ru', 'en'])
  test(`AI transport hint follows the actual allowed modes in ${language}`, async ({
    page,
  }) => {
    const mock = await aiFixture(page, {
      language,
      transportMode: 'global_proxy',
      allowedTransportModes: ['global_proxy'],
    });
    await page.goto('/profile');
    await aiTab(page, language).click();
    await expect(page.locator('.ai-settings-form').first()).toContainText(
      language === 'ru'
        ? 'Прямое подключение запрещено настройками сервера.'
        : 'Direct connections are disabled by the server settings.',
    );
    const trigger = page.getByRole('button', {
      name:
        language === 'ru'
          ? 'Соединение: Глобальный прокси'
          : 'Connection: Global proxy',
      exact: true,
    });
    await trigger.scrollIntoViewIfNeeded();
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    await trigger.focus();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('menuitemradio')).toHaveCount(1);
    await expect(
      page.getByRole('menuitemradio', {
        name: language === 'ru' ? 'Глобальный прокси' : 'Global proxy',
        exact: true,
      }),
    ).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    expect(mock.errors).toEqual([]);
  });

test('personal endpoint and recipient remain visible and drafts survive source switching', async ({
  page,
}) => {
  const mock = await aiFixture(page, {
    override,
    personalBasePath: personalPath,
  });
  await page.goto('/profile');
  await aiTab(page).click();
  await expect(page.getByLabel('Endpoint', { exact: true })).toHaveValue(
    override.baseUrl,
  );
  await expect(page.locator('.ai-settings-recipient dd')).toHaveText(
    'https://configured.example' + personalPath,
  );
  await expect(page.locator('.ai-settings-form').first()).not.toContainText(
    'Прямое подключение запрещено',
  );
  await source(page, 'Подключение к ИИ: Мои настройки', 'Настройки сервера');
  await expect(page.locator('.ai-settings-recipient')).toHaveCount(0);
  await source(page, 'Подключение к ИИ: Настройки сервера', 'Мои настройки');
  await expect(page.locator('.ai-settings-recipient dd')).toHaveText(
    'https://configured.example' + personalPath,
  );
  await expect(page.getByLabel('Endpoint', { exact: true })).toHaveValue(
    override.baseUrl,
  );
  expect(mock.errors).toEqual([]);
});

for (const personal of [false, true])
  test(`AI consent recipient preserves ${personal ? 'personal path' : 'server origin privacy'}`, async ({
    page,
  }) => {
    const mock = await aiFixture(page, {
      serverBasePath: serverMarker,
      ...(personal ? { override, personalBasePath: personalPath } : {}),
    });
    await page.goto('/myboards');
    await openAiViewer(page);
    await page
      .getByRole('button', { name: 'Создать заново', exact: true })
      .click();
    const recipient = page
      .locator('.ai-consent-dialog .ai-route-meta dt')
      .filter({ hasText: /^Адрес сервиса$/ })
      .locator('xpath=following-sibling::dd[1]');
    await expect(recipient).toContainText(
      'https://configured.example' + (personal ? personalPath : ''),
    );
    await expect(page.locator('.ai-consent-dialog')).not.toContainText(
      'synthetic-server-account',
    );
    if (!personal) await expect(recipient).not.toContainText('/client/v4');
    expect(mock.mutations).toEqual([]);
    expect(mock.errors).toEqual([]);
  });

for (const width of [1440, 390, 320])
  for (const theme of ['light', 'dark'])
    test(`series and reopen icons stay distinct and usable at ${width}/${theme}`, async ({
      page,
    }) => {
      const mock = await aiFixture(page, { continuation: true, theme });
      await page.setViewportSize({ width, height: 1000 });
      await page.goto('/myboards');
      const trigger = page.locator(
        '.tile-actions button[aria-label="Действия"]',
      );
      await trigger.click();
      const menu = page.getByRole('menu', { name: 'Действия', exact: true });
      await expect(menu.locator('.retro-series-continue-icon')).toHaveCount(1);
      await expect(
        menu.locator('.retro-series-continue-icon rect'),
      ).toHaveCount(4);
      await expect(menu.locator('.retro-board-reopen-icon')).toHaveCount(1);
      await expect(menu.locator('.lucide-refresh-cw')).toHaveCount(0);
      await expect(
        page.locator('.myboards-refresh .lucide-refresh-cw'),
      ).toHaveCount(1);
      await expect(menu.locator('.lucide-sparkles')).toHaveCount(1);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      expect(
        await menu.evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true);
      await page.screenshot({
        path: test.info().outputPath(`context-icons-${width}-${theme}.png`),
        animations: 'disabled',
      });
      await page.keyboard.press('Escape');
      await expect(trigger).toBeFocused();
      expect(mock.errors).toEqual([]);
    });

for (const prefix of ['', '/tools/retro'])
  for (const theme of ['light', 'dark'])
    test(`brand and adaptive favicon stay local at ${prefix || '/'} ${theme}`, async ({
      page,
    }) => {
      const mock = await aiFixture(page, { prefix, theme });
      await page.emulateMedia({ colorScheme: theme });
      await page.goto(`${prefix}/myboards`);
      await expect(page.locator('.brand .retro-brand-mark')).toHaveCount(1);
      await expect(page.locator('.brand .lucide-sparkles')).toHaveCount(0);
      await expect(page.locator('.brand .retro-brand-mark')).toHaveAttribute(
        'stroke-width',
        '1.7',
      );
      const assets = await page.evaluate(async () => {
        const result = [];
        for (const link of document.querySelectorAll('link[rel="icon"]')) {
          const response = await fetch(link.href);
          const bytes = new Uint8Array(await response.arrayBuffer());
          result.push({
            pathname: new URL(link.href).pathname,
            status: response.status,
            mime: response.headers.get('content-type'),
            png:
              link.type === 'image/png'
                ? {
                    width: new DataView(bytes.buffer).getUint32(16),
                    height: new DataView(bytes.buffer).getUint32(20),
                  }
                : null,
            svg:
              link.type === 'image/svg+xml'
                ? new TextDecoder().decode(bytes)
                : null,
          });
        }
        return result;
      });
      expect(assets).toHaveLength(3);
      for (const asset of assets) {
        expect(asset.status).toBe(200);
        expect(asset.pathname.startsWith(prefix + '/')).toBe(true);
        if (asset.png) {
          expect(asset.png).toEqual({ width: 16, height: 16 });
          expect(asset.mime).toContain('image/png');
        } else {
          expect(asset.mime).toContain('image/svg+xml');
          expect(asset.svg).toMatch(/prefers-color-scheme:\s*dark/);
        }
      }
      expect(mock.errors).toEqual([]);
    });

for (const width of [1440, 390, 320])
  for (const theme of ['light', 'dark'])
    test(`logged-out header keeps the approved product mark at ${width}/${theme}`, async ({
      page,
    }) => {
      const mock = await aiFixture(page, { authenticated: false, theme });
      await page.setViewportSize({ width, height: 1000 });
      await page.goto('/');
      await expect(page.locator('.login-page')).toBeVisible();
      await expect(page.locator('.brand .retro-brand-mark')).toHaveCount(1);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await page.screenshot({
        path: test.info().outputPath(`login-brand-${width}-${theme}.png`),
        animations: 'disabled',
      });
      expect(mock.errors).toEqual([]);
    });
