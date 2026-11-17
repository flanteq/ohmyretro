import { test, expect } from '@playwright/test';
import { interceptBoard, parseSocketPacket } from './r3-helpers';

const copy = {
  ru: {
    login: 'Продолжить как гость',
    newBoard: 'Новая доска',
    create: 'Создать',
    start: 'Начать сбор идей',
    add: 'Добавить карточку',
    edit: 'Редактировать карточку',
    showComments: 'Показать комментарии',
    comment: 'Напишите комментарий...',
    reason: (name) =>
      `Доска „${name}“ открыта в другой вкладке или окне. Чтобы продолжить здесь, откройте её снова.`,
    dismiss: 'Закрыть уведомление',
    retry: 'Повторить',
    capacity: 'Сейчас нет мест для подключения к этой доске.',
  },
  en: {
    login: 'Continue as guest',
    newBoard: 'New board',
    create: 'Create',
    start: 'Start brainstorming',
    add: 'Add a card',
    edit: 'Edit card',
    showComments: 'Show comments',
    comment: 'Write a comment...',
    reason: (name) =>
      `Board “${name}” was opened in another tab or window. Open it again to continue here.`,
    dismiss: 'Dismiss notification',
    retry: 'Try again',
    capacity: 'There is currently no room to connect to this board.',
  },
};
async function login(page, context, locale) {
  await context.addCookies([
    { name: 'lang', value: locale, url: test.info().project.use.baseURL },
  ]);
  await page.goto('/');
  await page.locator('.login-panel input').first().fill('R51 participant');
  await page
    .getByRole('button', { name: copy[locale].login, exact: true })
    .click();
  await expect(page).toHaveURL(/\/myboards$/);
}
async function create(page, locale, name) {
  await page
    .getByRole('button', { name: copy[locale].newBoard, exact: true })
    .click();
  const modal = page.getByRole('dialog');
  await modal.locator('input').first().fill(name);
  await modal
    .getByRole('button', { name: copy[locale].create, exact: true })
    .click();
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
  return page.url();
}
const composer = (page) => page.locator('.card-composer textarea').first();
function recordAdmissions(page, wire) {
  const polling = [];
  page.on('request', (request) => {
    if (!new URL(request.url()).pathname.startsWith('/socket.io/')) return;
    for (const raw of (request.postData() || '').split('\x1e')) {
      const packet = parseSocketPacket(raw);
      if (packet?.event === 'board:join') polling.push(packet);
    }
  });
  // Socket.IO can send its first join over HTTP before the WebSocket upgrade.
  return () => [
    ...polling,
    ...wire.commands.filter((entry) => entry.event === 'board:join'),
  ];
}

for (const locale of ['ru', 'en']) {
  test(`R51 ${locale}: takeover preserves drafts and another board; terminal flash clears on reload`, async ({
    page,
    context,
  }) => {
    const labels = copy[locale];
    await page.setViewportSize(
      locale === 'ru'
        ? { width: 1440, height: 1000 }
        : { width: 390, height: 844 },
    );
    await context.addInitScript(
      (theme) => localStorage.setItem('retro-theme', theme),
      locale === 'ru' ? 'light' : 'dark',
    );
    const wire = await interceptBoard(page);
    const admissions = recordAdmissions(page, wire);
    await login(page, context, locale);
    const boardName =
      '<img src=x onerror="window.__noticeXss=true"> „Ретро“ $& {boardName} ' +
      'Long'.repeat(20);
    const boardUrl = await create(page, locale, boardName);
    await page.getByRole('button', { name: labels.start, exact: true }).click();
    await composer(page).fill('Original card');
    await page
      .locator('.retro-column')
      .first()
      .getByRole('button', { name: labels.add, exact: true })
      .click();
    const card = page.locator('.retro-card').first();
    await expect(card.locator('.card-text')).toHaveText('Original card');
    await composer(page).fill('Preserved composer');
    await card
      .getByRole('button', { name: labels.showComments, exact: true })
      .click();
    await card.getByPlaceholder(labels.comment).fill('Preserved comment');
    await card.locator('.card-menu > button').click();
    await page
      .getByRole('menuitem', { name: labels.edit, exact: true })
      .click();
    await card
      .getByRole('textbox', { name: labels.edit, exact: true })
      .fill('Discarded RAM edit');
    const otherBoard = await context.newPage();
    await otherBoard.goto('/myboards');
    await create(otherBoard, locale, 'R51 independent board');
    await wire.wait();
    const firstClaim = admissions()[0].payload.admissionId;
    if (locale === 'en') {
      wire.filter = (entry) =>
        entry.event === 'board:signal' &&
        entry.payload.event === 'event:board:connection:replaced'
          ? 'drop'
          : undefined;
    }
    const replacement = await context.newPage();
    await replacement.goto(boardUrl);
    await expect(replacement.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    if (locale === 'en') {
      await expect.poll(() => wire.dropped.length).toBeGreaterThan(0);
      wire.disconnect();
    }
    await expect(page).toHaveURL(/\/myboards$/, { timeout: 15000 });
    await expect(page.locator('.board-exit-notice > span')).toHaveText(
      labels.reason(boardName),
    );
    await expect(page.locator('.board-exit-notice img')).toHaveCount(0);
    expect(await page.evaluate(() => window.__noticeXss)).toBeUndefined();
    await expect(otherBoard.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    await expect(replacement.locator('.card-text').first()).toHaveText(
      'Original card',
    );
    await expect(composer(replacement)).toHaveValue('Preserved composer');
    await expect(page.locator('.board-exit-notice')).toHaveAttribute(
      'role',
      'status',
    );
    await expect(page.locator('.board-exit-notice')).toHaveAttribute(
      'aria-live',
      'polite',
    );
    await page.screenshot({ path: test.info().outputPath('board-notice.png') });
    expect(
      admissions().every(
        (entry) =>
          entry.payload.admissionMode !== 'enter' ||
          entry.payload.admissionId === firstClaim,
      ),
    ).toBe(true);
    const width = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      view: innerWidth,
    }));
    expect(width.scroll).toBeLessThanOrEqual(width.view);
    expect(
      await page.evaluate(() => sessionStorage.getItem('retro-board-exit')),
    ).toBeNull();
    const authResponse = page.waitForResponse('**/api/auth/me');
    await page.reload();
    await expect(page.locator('.board-exit-notice')).toHaveCount(0);
    const { user } = await (await authResponse).json();
    const legacyNotice = {
      actorId: user.sub,
      boardId: new URL(boardUrl).pathname.split('/').at(-1),
      code: 'BOARD_CONNECTION_REPLACED',
      boardName,
    };
    for (const notice of [
      legacyNotice,
      { ...legacyNotice, actorId: 'another-actor' },
      { ...legacyNotice, boardName: undefined },
      { ...legacyNotice, code: 'BOARD_CONNECTION_EXPIRED' },
    ]) {
      await page.evaluate((value) => {
        sessionStorage.setItem('retro-board-exit', JSON.stringify(value));
      }, notice);
      await page.reload();
      await expect(page.locator('.board-exit-notice')).toHaveCount(0);
      expect(
        await page.evaluate(() => sessionStorage.getItem('retro-board-exit')),
      ).toBeNull();
    }
    await page
      .locator(`a[href="${new URL(boardUrl).pathname}"]`)
      .first()
      .click();
    await expect(page.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    await expect(replacement).toHaveURL(/\/myboards$/);
    await expect(composer(page)).toHaveValue('Preserved composer');
    const restored = page.locator('.retro-card').first();
    await restored
      .getByRole('button', { name: labels.showComments, exact: true })
      .click();
    await expect(restored.getByPlaceholder(labels.comment)).toHaveValue(
      'Preserved comment',
    );
    await page.reload();
    await expect(page.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    await expect(otherBoard.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    await replacement
      .getByRole('button', { name: labels.dismiss, exact: true })
      .focus();
    await replacement.keyboard.press('Enter');
    await expect(replacement.locator('.board-exit-notice')).toHaveCount(0);
    await otherBoard.close();
    await replacement.close();
  });
}

test('R51 uppercase UUID opens the same board, draft and takeover scope', async ({
  page,
  context,
}) => {
  await login(page, context, 'ru');
  const boardUrl = await create(page, 'ru', 'R51 UUID case');
  await page.getByRole('button', { name: copy.ru.start, exact: true }).click();
  await composer(page).fill('Case scoped card');
  await page
    .locator('.retro-column')
    .first()
    .getByRole('button', { name: copy.ru.add, exact: true })
    .click();
  await expect(page.locator('.card-text').first()).toHaveText(
    'Case scoped card',
  );
  await composer(page).fill('Same logical board draft');
  const id = new URL(boardUrl).pathname.split('/').at(-1);
  const upperPage = await context.newPage();
  const wire = await interceptBoard(upperPage);
  const admissions = recordAdmissions(upperPage, wire);
  const apiPaths = [];
  upperPage.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/view')) apiPaths.push(path);
  });
  await upperPage.goto(`/board/${id.toUpperCase()}`);
  await expect(upperPage.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
  await expect(page).toHaveURL(/\/myboards$/);
  expect(apiPaths).toContain(`/api/boards/${id}/view`);
  expect(admissions()[0].payload.boardId).toBe(id);
  await expect(upperPage.locator('.card-text').first()).toHaveText(
    'Case scoped card',
  );
  await expect(composer(upperPage)).toHaveValue('Same logical board draft');
  await composer(upperPage).fill('Updated through uppercase URL');
  const firstClaim = admissions()[0].payload.admissionId;
  await upperPage.reload();
  await expect(upperPage.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
  expect(admissions().at(-1).payload).toMatchObject({
    boardId: id,
    admissionMode: 'enter',
  });
  expect(admissions().at(-1).payload.admissionId).not.toBe(firstClaim);
  await expect(composer(upperPage)).toHaveValue(
    'Updated through uppercase URL',
  );
  await page.locator(`a[href="/board/${id}"]`).first().click();
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
  await expect(upperPage).toHaveURL(/\/myboards$/);
  await expect(composer(page)).toHaveValue('Updated through uppercase URL');
  await upperPage.close();
});

test('R51 full board pauses admission and exposes one explicit retry', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, context, 'ru');
  const boardUrl = await create(page, 'ru', 'R51 admission pause');
  await page.goto('/myboards');
  const wire = await interceptBoard(page);
  const admissions = recordAdmissions(page, wire);
  await page.goto(boardUrl);
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
  await wire.wait();
  // Exercise the UI error boundary; real admission at the default 50/51 boundary
  // is a separate server gate. Operators may configure a different limit.
  wire.injectCurrent('42["exception",{"code":"BOARD_CAPACITY"}]');
  await expect(page.locator('.connection-banner')).toContainText(
    copy.ru.capacity,
  );
  await expect(page.locator('.phase-label')).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('board-capacity.png') });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  const first = admissions()[0];
  await page.waitForTimeout(5500);
  expect(admissions()).toHaveLength(1);
  await page.getByRole('button', { name: copy.ru.retry, exact: true }).click();
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
  const retry = admissions().at(-1);
  expect(retry.payload.admissionId).not.toBe(first.payload.admissionId);
  expect(retry.payload.admissionMode).toBe('enter');
});
