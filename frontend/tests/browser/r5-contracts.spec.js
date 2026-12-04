import { test, expect } from '@playwright/test';

const labels = {
  ru: {
    login: 'Продолжить как гость',
    newBoard: 'Новая доска',
    create: 'Создать',
    passwordError: 'Пароль доски не должен превышать 72 байта UTF-8.',
    invalid: 'Проверьте введённые данные.',
    settings: 'Управление',
    minutes: 'Минуты',
    start: 'Запустить',
    startBoard: 'Начать сбор идей',
    save: 'Сохранить',
    join: 'Присоединиться',
  },
  en: {
    login: 'Continue as guest',
    newBoard: 'New board',
    create: 'Create',
    passwordError: 'The board password must not exceed 72 UTF-8 bytes.',
    invalid: 'Check the entered values.',
    settings: 'Controls',
    minutes: 'Minutes',
    start: 'Start',
    startBoard: 'Start brainstorming',
    save: 'Save',
    join: 'Join',
  },
};

async function login(page, context, locale) {
  await context.addCookies([
    { name: 'lang', value: locale, url: test.info().project.use.baseURL },
  ]);
  await page.goto('/');
  await expect(page.locator('.login-panel input').first()).toHaveAttribute(
    'maxlength',
    '80',
  );
  await page.locator('.login-panel input').first().fill('R5 UI participant');
  await page
    .getByRole('button', { name: labels[locale].login, exact: true })
    .click();
  await expect(page).toHaveURL(/\/myboards$/);
}

for (const locale of ['ru', 'en']) {
  test(`R5 ${locale}: raw UTF-8 password bounds, localized errors and integer controls`, async ({
    page,
    context,
  }) => {
    const copy = labels[locale];
    await page.setViewportSize(
      locale === 'ru'
        ? { width: 1440, height: 1000 }
        : { width: 390, height: 844 },
    );
    await login(page, context, locale);
    await page
      .getByRole('button', { name: copy.newBoard, exact: true })
      .click();
    const modal = page.getByRole('dialog');
    const name = modal.locator('input').first(),
      password = modal.locator('input[type="password"]');
    await name.fill(`R5 ${locale} boundaries`);
    let createRequests = 0;
    page.on('request', (request) => {
      if (
        request.method() === 'POST' &&
        new URL(request.url()).pathname === '/api/boards'
      )
        createRequests++;
    });
    await password.fill(`${'я'.repeat(36)}a`);
    await modal.getByRole('button', { name: copy.create, exact: true }).click();
    await expect(modal.getByRole('alert')).toHaveText(copy.passwordError);
    await expect(password).toHaveAttribute('aria-invalid', 'true');
    await expect(password).toBeFocused();
    await expect(password).toHaveValue(`${'я'.repeat(36)}a`);
    expect(createRequests).toBe(0);
    await password.fill('   ');
    await modal.getByRole('button', { name: copy.create, exact: true }).click();
    await expect(modal.getByRole('alert')).toHaveText(copy.invalid);
    expect(createRequests).toBe(0);

    // Significant edge spaces occupy bytes and must reach the server unchanged.
    const raw = ` ${'я'.repeat(35)} `;
    await password.fill(raw);
    const created = page.waitForRequest(
      (request) =>
        request.method() === 'POST' &&
        new URL(request.url()).pathname === '/api/boards',
    );
    await modal.getByRole('button', { name: copy.create, exact: true }).click();
    expect((await created).postDataJSON().password).toBe(raw);
    await expect(page.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    await page
      .getByRole('button', { name: copy.startBoard, exact: true })
      .click();
    await expect(page.locator('.card-composer').first()).toBeVisible();
    await page
      .getByRole('button', { name: copy.settings, exact: true })
      .click();
    const controls = page.locator('#board-controls');
    const minutes = controls.getByRole('spinbutton', { name: copy.minutes });
    for (const value of ['', '1.5', '0', '241']) {
      await minutes.fill(value);
      await expect(
        controls.getByRole('button', { name: copy.start, exact: true }),
      ).toBeDisabled();
    }
    for (const value of ['1', '240']) {
      await minutes.fill(value);
      await expect(
        controls.getByRole('button', { name: copy.start, exact: true }),
      ).toBeEnabled();
    }
    const votes = controls.getByRole('spinbutton').last();
    for (const value of ['', '1.5', '-1', '1001']) {
      await votes.fill(value);
      await expect(
        controls.getByRole('button', { name: copy.save, exact: true }),
      ).toBeDisabled();
    }
    for (const value of ['0', '1000']) {
      await votes.fill(value);
      await expect(
        controls.getByRole('button', { name: copy.save, exact: true }),
      ).toBeEnabled();
    }
  });
}

test('R5 HTTP structured code wins over message and legacy board login has no new byte cap', async ({
  page,
  context,
}) => {
  await login(page, context, 'ru');
  const boardId = '11111111-1111-4111-8111-111111111111';
  await page.route(`**/api/boards/${boardId}/view`, (route) =>
    route.fulfill({
      json: { board: { name: 'R5 legacy access' }, needsAccess: true },
    }),
  );
  let submitted;
  await page.route('**/api/boards/auth', async (route) => {
    submitted = route.request().postDataJSON();
    await route.fulfill({
      status: 400,
      json: {
        ok: false,
        status: 'rejected',
        code: 'VALIDATION_ERROR',
        message: 'internal value must never appear',
        retryable: false,
        commandId: submitted.commandId,
        correlationId: 'separate-server-correlation',
        details: { issues: [{ field: 'password', code: 'INVALID_VALUE' }] },
      },
    });
  });
  await page.goto(`/board/${boardId}`);
  const password = page.locator('.access-panel input[type="password"]');
  const legacy = ` ${'я'.repeat(100)} `;
  await password.fill(legacy);
  await page.getByRole('button', { name: labels.ru.join, exact: true }).click();
  await expect(page.locator('.toast-error')).toContainText(labels.ru.invalid);
  expect(submitted.password).toBe(legacy);
  await expect(password).toHaveValue(legacy);
  await expect(page.locator('body')).not.toContainText(
    'internal value must never appear',
  );
});
