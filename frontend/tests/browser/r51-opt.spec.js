import { test, expect } from '@playwright/test';
import { interceptBoard } from './r3-helpers';

const labels = {
  ru: {
    login: 'Продолжить как гость',
    newBoard: 'Новая доска',
    create: 'Создать',
    start: 'Начать сбор идей',
    add: 'Добавить карточку',
    edit: 'Редактировать карточку',
    retry: 'Повторить',
    limited: 'Слишком много запросов. Подождите немного и повторите действие.',
  },
  en: {
    login: 'Continue as guest',
    newBoard: 'New board',
    create: 'Create',
    start: 'Start brainstorming',
    add: 'Add a card',
    edit: 'Edit card',
    retry: 'Try again',
    limited: 'Too many requests. Wait a moment and try again.',
  },
};
const composer = (page) => page.locator('.card-composer textarea').first();
const commands = (wire, event) =>
  wire.commands
    .filter((entry) => entry.event === event)
    .slice(event === 'board:sync' ? wire.initialSyncCount || 0 : 0);
async function setup(page, context, locale) {
  const copy = labels[locale];
  await page.setViewportSize(
    locale === 'ru'
      ? { width: 1440, height: 1000 }
      : { width: 390, height: 844 },
  );
  await context.addCookies([
    { name: 'lang', value: locale, url: test.info().project.use.baseURL },
  ]);
  await context.addInitScript(
    (theme) => localStorage.setItem('retro-theme', theme),
    locale === 'ru' ? 'light' : 'dark',
  );
  const wire = await interceptBoard(page);
  await page.goto('/');
  await page.locator('.login-panel input').first().fill('Read recovery author');
  await page.getByRole('button', { name: copy.login, exact: true }).click();
  await page.getByRole('button', { name: copy.newBoard, exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('input').first().fill('R51 bounded read recovery');
  await dialog.getByRole('button', { name: copy.create, exact: true }).click();
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
  await page.getByRole('button', { name: copy.start, exact: true }).click();
  await composer(page).fill('Original card');
  await page
    .locator('.retro-column')
    .first()
    .getByRole('button', { name: copy.add, exact: true })
    .click();
  await expect(page.locator('.card-text').first()).toHaveText('Original card');
  await wire.wait();
  // Snapshot hydration may perform an initial sync before the recovery boundary.
  wire.initialSyncCount = wire.commands.filter(
    (entry) => entry.event === 'board:sync',
  ).length;
  return wire;
}
async function focus(page) {
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
}
function denyReads(wire, kind, scoped) {
  const state = {
    denying: true,
    denied: 0,
    forcedSync: false,
    retryAfterMs: 1000,
  };
  wire.filter = (entry) => {
    if (!state.denying) return;
    // Exercise the quiet-sync recovery boundary using an actual progress ACK.
    if (
      kind === 'board:sync' &&
      !state.forcedSync &&
      entry.command?.event === 'board:progress' &&
      entry.response?.ok
    ) {
      state.forcedSync = true;
      wire.injectCurrent(
        `43${entry.ack}${JSON.stringify([{ ...entry.response, needsSync: true }])}`,
      );
      return 'drop';
    }
    if (
      kind === 'board:sync' &&
      state.forcedSync &&
      entry.event === 'board:state'
    )
      return 'drop';
    if (entry.command?.event !== kind || !entry.response) return;
    const request = entry.command.payload;
    state.denied++;
    wire.injectCurrent(
      `43${entry.ack}${JSON.stringify([
        {
          ok: false,
          code: 'RATE_LIMITED',
          message: 'RATE_LIMITED',
          status: 'rejected',
          retryable: false,
          retryAfterMs: state.retryAfterMs,
          serverTime: Date.now(),
          correlationId: `read-${state.denied}`,
          ...(scoped
            ? {
                boardId: request.boardId,
                joinRequestId: request.joinRequestId,
                requestId: request.requestId,
              }
            : {}),
        },
      ])}`,
    );
    return 'drop';
  };
  return state;
}

for (const locale of ['ru', 'en']) {
  test(`R51 ${locale}: bounded progress recovery keeps mutations available and uses manual retry`, async ({
    page,
    context,
  }) => {
    const copy = labels[locale];
    const wire = await setup(page, context, locale);
    const initialJoins = commands(wire, 'board:join').length;
    const boundary = denyReads(wire, 'board:progress', locale === 'ru');
    await focus(page);
    await expect.poll(() => boundary.denied).toBe(3);
    await expect(page.locator('.connection-banner')).toContainText(
      copy.limited,
    );
    expect(commands(wire, 'board:sync')).toHaveLength(0);
    await focus(page);
    await page.waitForTimeout(5500);
    expect(boundary.denied).toBe(3);
    await composer(page).fill('Created while progress is exhausted');
    await page
      .locator('.retro-column')
      .first()
      .getByRole('button', { name: copy.add, exact: true })
      .click();
    await expect(
      page
        .locator('.card-text')
        .filter({ hasText: 'Created while progress is exhausted' }),
    ).toBeVisible();
    await expect(page.locator('.connection-banner')).toContainText(
      copy.limited,
    );
    await page.screenshot({
      path: test.info().outputPath(`progress-exhausted-${locale}.png`),
    });
    boundary.denying = false;
    const before = commands(wire, 'board:progress').length;
    await page
      .locator('.connection-banner')
      .getByRole('button', { name: copy.retry, exact: true })
      .evaluate((button) => {
        button.click();
        button.click();
      });
    await expect(page.locator('.connection-banner')).toHaveCount(0);
    expect(commands(wire, 'board:progress')).toHaveLength(before + 1);
    expect(commands(wire, 'board:sync')).toHaveLength(0);
    expect(commands(wire, 'board:join')).toHaveLength(initialJoins);
    // A manual click must also respect a hint too long for automatic backoff.
    boundary.denying = true;
    boundary.retryAfterMs = 6000;
    await focus(page);
    await expect(page.locator('.connection-banner')).toContainText(
      copy.limited,
    );
    const limitedCount = commands(wire, 'board:progress').length;
    await page
      .locator('.connection-banner')
      .getByRole('button', { name: copy.retry, exact: true })
      .evaluate((button) => {
        button.click();
        button.click();
      });
    await page.waitForTimeout(1000);
    expect(commands(wire, 'board:progress')).toHaveLength(limitedCount);
    boundary.denying = false;
    await expect
      .poll(() => commands(wire, 'board:progress').length, { timeout: 10000 })
      .toBe(limitedCount + 1);
    await expect(page.locator('.connection-banner')).toHaveCount(0);
    expect(commands(wire, 'board:join')).toHaveLength(initialJoins);
  });

  test(`R51 ${locale}: exhausted quiet sync keeps editor, heartbeat and composer draft until manual recovery`, async ({
    page,
    context,
  }) => {
    const copy = labels[locale];
    const wire = await setup(page, context, locale);
    const card = page.locator('.retro-card').first();
    await card.locator('.card-menu > button').click();
    await page.getByRole('menuitem', { name: copy.edit, exact: true }).click();
    const editor = card.getByRole('textbox', { name: copy.edit, exact: true });
    await editor.fill('Unsent editor draft');
    const start = wire.received.find(
      (entry) => entry.command?.event === 'card:edit:start',
    );
    const editId = start.response.edit.editId;
    const initialJoins = commands(wire, 'board:join').length;
    const creates = commands(wire, 'card:create').length;
    const boundary = denyReads(wire, 'board:sync', locale === 'ru');
    await focus(page);
    await expect.poll(() => boundary.denied).toBe(1);
    await composer(page).fill('Queued composer draft');
    await page
      .locator('.retro-column')
      .first()
      .getByRole('button', { name: copy.add, exact: true })
      .click();
    await expect.poll(() => boundary.denied).toBe(3);
    await expect(page.locator('.connection-banner')).toContainText(
      copy.limited,
    );
    await expect(editor).toHaveValue('Unsent editor draft');
    await expect(composer(page)).toHaveValue('Queued composer draft');
    expect(commands(wire, 'card:create')).toHaveLength(creates);
    await page.waitForTimeout(10000);
    expect(boundary.denied).toBe(3);
    expect(
      commands(wire, 'card:edit:heartbeat').some(
        (entry) => entry.payload.editId === editId,
      ),
    ).toBe(true);
    await expect(editor).toHaveValue('Unsent editor draft');
    await page.screenshot({
      path: test.info().outputPath(`sync-exhausted-${locale}.png`),
    });
    boundary.denying = false;
    await page
      .locator('.connection-banner')
      .getByRole('button', { name: copy.retry, exact: true })
      .focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.connection-banner')).toHaveCount(0);
    await expect(editor).toHaveValue('Unsent editor draft');
    await expect(composer(page)).toHaveValue('Queued composer draft');
    expect(commands(wire, 'card:edit:cancel')).toHaveLength(0);
    expect(commands(wire, 'board:sync')).toHaveLength(4);
    expect(commands(wire, 'board:join')).toHaveLength(initialJoins);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: test.info().outputPath(`read-recovery-${locale}.png`),
    });
  });
}
