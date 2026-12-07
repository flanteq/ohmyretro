import { test, expect } from '@playwright/test';
import {
  aiFixture,
  openAiViewer,
  aiActor,
  aiBoard,
} from './r16-ai-summary-fixture';

test.use({ trace: 'off' });
test('expired deletion offers explicit GET-only current state and never retargets G2 without a new confirmation', async ({
  page,
}) => {
  let oldCommand;
  await page.addInitScript(
    ({ actorId, boardId }) => {
      const issuedAt = Date.now() - 25 * 60 * 60 * 1000;
      const commandId = `${issuedAt}:11111111-1111-4111-8111-111111111111`;
      sessionStorage.setItem(
        `retro-ai-command:${actorId}:${boardId}`,
        JSON.stringify({
          actorId,
          boardId,
          operation: 'ai:delete_result',
          commandId,
          issuedAt,
          generationId: '44444444-4444-4444-8444-444444444444',
        }),
      );
    },
    { actorId: aiActor, boardId: aiBoard },
  );
  const mock = await aiFixture(page, { enabled: false, phase: 'discussion' });
  mock.finish('Current G2 survives expired G1 request');
  mock.expireLookup();
  await open(page);
  oldCommand = await page.evaluate(
    ({ actorId, boardId }) =>
      JSON.parse(
        sessionStorage.getItem(`retro-ai-command:${actorId}:${boardId}`),
      ).commandId,
    { actorId: aiActor, boardId: aiBoard },
  );
  const show = viewer(page).getByRole('button', {
    name: 'Показать текущее состояние',
    exact: true,
  });
  await expect(show).toBeVisible();
  await expect(show).toBeEnabled();
  await expect(
    viewer(page).getByRole('button', {
      name: 'Повторить тот же запрос',
      exact: true,
    }),
  ).toHaveCount(0);
  mock.failNextRead();
  const failedRead = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.endsWith('/ai-summary') &&
      response.status() === 500,
  );
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await failedRead;
  await expect(
    viewer(page).getByRole('button', {
      name: 'Обновить состояние',
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(show).toBeVisible();
  await expect(show).toBeEnabled();
  await show.click();
  await expect(viewer(page).locator('.ai-summary-text')).toHaveText(
    'Current G2 survives expired G1 request',
  );
  await expect(show).toHaveCount(0);
  await expect(viewer(page).locator('.ai-summary-content')).toBeFocused();
  expect(mock.mutations).toEqual([]);
  expect(mock.previews).toEqual([]);
  expect(
    await page.evaluate(() => JSON.stringify({ ...sessionStorage })),
  ).not.toContain(oldCommand);
  await confirmDelete(page);
  expect(mock.mutations[0].body.generationId).toBe(
    '77777777-7777-4777-8777-777777777777',
  );
  expect(mock.mutations[0].body.commandId).not.toBe(oldCommand);
  expect(mock.errors).toEqual([]);
});
for (const foreign of [true, false])
  test(`${foreign ? 'foreign actor' : 'reader'} pending deletion cannot expose a recovery entry`, async ({
    page,
  }) => {
    const actorId = foreign ? '99999999-9999-4999-8999-999999999999' : aiActor;
    await page.addInitScript(
      ({ actorId, boardId, generationId }) => {
        const issuedAt = Date.now();
        sessionStorage.setItem(
          `retro-ai-command:${actorId}:${boardId}`,
          JSON.stringify({
            actorId,
            boardId,
            generationId,
            operation: 'ai:delete_result',
            issuedAt,
            commandId: `${issuedAt}:11111111-1111-4111-8111-111111111111`,
          }),
        );
      },
      {
        actorId,
        boardId: aiBoard,
        generationId: '44444444-4444-4444-8444-444444444444',
      },
    );
    const mock = await aiFixture(page, {
      enabled: false,
      phase: 'discussion',
      result: false,
      role: foreign ? 'owner' : 'readonly',
    });
    await page.goto('/myboards');
    await expect(page.locator('.board-tile')).toBeVisible();
    if (foreign)
      await page.locator('.tile-actions button[aria-label="Действия"]').click();
    await expect(
      page.getByRole('menuitem', { name: 'ИИ-сводка', exact: true }),
    ).toHaveCount(0);
    await expect(
      page.locator('.tile-ai-status, .ai-summary-dialog'),
    ).toHaveCount(0);
    expect(
      mock.requests.filter(({ path }) => /\/ai-summary(?:\/|$)/.test(path)),
    ).toEqual([]);
    expect(mock.errors).toEqual([]);
  });
const g1 = '44444444-4444-4444-8444-444444444444';
const viewer = (page) => page.locator('.ai-summary-dialog');
const deleteButton = (page) =>
  viewer(page).getByRole('button', { name: 'Удалить ИИ-сводку', exact: true });
const accept = (page) =>
  page
    .locator('.confirmation-dialog')
    .getByRole('button', { name: 'Удалить ИИ-сводку', exact: true });
async function open(page) {
  await page.goto('/myboards');
  await openAiViewer(page);
}
async function confirmDelete(page) {
  await deleteButton(page).click();
  await expect(page.locator('.confirmation-dialog')).toContainText(
    'Использованная квота не возвращается. Новая генерация не запускается.',
  );
  await accept(page).click();
}

for (const [width, theme] of [
  [1440, 'light'],
  [320, 'dark'],
])
  test(`delete and regenerate actions stay together without overflow at ${width}/${theme}`, async ({
    page,
  }) => {
    const mock = await aiFixture(page, { theme });
    await page.setViewportSize({ width, height: 1000 });
    await open(page);
    const regenerate = viewer(page).getByRole('button', {
      name: 'Создать заново',
      exact: true,
    });
    await expect(regenerate).toBeEnabled();
    await expect(deleteButton(page)).toBeEnabled();
    expect(
      await deleteButton(page).evaluate((node) =>
        node
          .closest('.ai-actions')
          ?.contains(
            [...document.querySelectorAll('.ai-summary-dialog button')].find(
              (button) => button.textContent.trim() === 'Создать заново',
            ),
          ),
      ),
    ).toBe(true);
    const a = await regenerate.boundingBox(),
      b = await deleteButton(page).boundingBox();
    if (width === 1440) expect(Math.abs(a.y - b.y)).toBeLessThan(2);
    expect(
      await viewer(page).evaluate(
        (node) => node.scrollWidth <= node.clientWidth,
      ),
    ).toBe(true);
    await deleteButton(page).click();
    await expect(page.locator('.confirmation-dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(deleteButton(page)).toBeFocused();
    await viewer(page).screenshot({
      path: test.info().outputPath(`summary-actions-${width}-${theme}.png`),
      animations: 'disabled',
    });
    expect(mock.mutations).toEqual([]);
    expect(mock.errors).toEqual([]);
  });

for (const width of [1440, 320])
  for (const theme of ['light', 'dark'])
    test(`delete saved Markdown uses confirmation and stable focus at ${width}/${theme}`, async ({
      page,
    }) => {
      const mock = await aiFixture(page, { theme, markdown: true });
      await page.setViewportSize({ width, height: 1000 });
      await open(page);
      await expect(viewer(page).locator('.ai-summary-document')).toBeVisible();
      await deleteButton(page).click();
      await expect(page.locator('.confirmation-dialog')).toBeVisible();
      await page.screenshot({
        path: test.info().outputPath(`delete-confirm-${width}-${theme}.png`),
        animations: 'disabled',
      });
      expect(
        await page
          .locator('.confirmation-dialog')
          .evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true);
      await page.keyboard.press('Escape');
      await expect(deleteButton(page)).toBeFocused();
      expect(mock.mutations).toEqual([]);
      await confirmDelete(page);
      await expect(
        viewer(page).locator('.ai-summary-document, .ai-summary-text'),
      ).toHaveCount(0);
      await expect(viewer(page)).toContainText(
        'Сохранённой ИИ-сводки пока нет.',
      );
      await expect(viewer(page).locator('.ai-summary-content')).toBeFocused();
      expect(mock.mutations).toHaveLength(1);
      expect(Object.keys(mock.mutations[0].body).sort()).toEqual(
        ['commandId', 'issuedAt', 'generationId', 'confirmed'].sort(),
      );
      expect(mock.mutations[0].body.generationId).toBe(g1);
      expect(mock.previews).toEqual([]);
      await page.keyboard.press('Escape');
      await expect(
        page.locator('.tile-actions button[aria-label="Действия"]'),
      ).toBeFocused();
      await expect(page.locator('.tile-ai-status')).toHaveCount(0);
      expect(mock.errors).toEqual([]);
    });

test('OFF, nonclosed stale result can be deleted without generation admission', async ({
  page,
}) => {
  const mock = await aiFixture(page, {
    enabled: false,
    phase: 'discussion',
    savedState: 'stale',
  });
  await open(page);
  await expect(deleteButton(page)).toBeEnabled();
  await confirmDelete(page);
  await expect(viewer(page).locator('.ai-summary-text')).toHaveCount(0);
  expect(mock.mutations).toHaveLength(1);
  expect(mock.previews).toEqual([]);
  const content = viewer(page).locator('.ai-summary-content');
  await expect(content).toHaveAttribute('aria-busy', 'false');
  await expect(viewer(page).locator('.modal-header button')).toBeEnabled();
  await expect(content).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(viewer(page)).toHaveCount(0);
  const actions = page.locator('.tile-actions button[aria-label="Действия"]');
  await expect(actions).toBeFocused();
  await actions.click();
  await expect(
    page.getByRole('menuitem', { name: 'ИИ-сводка', exact: true }),
  ).toHaveCount(0);
  expect(mock.errors).toEqual([]);
});

for (const active of ['queued', 'pending'])
  test(`${active} job disables result deletion`, async ({ page }) => {
    const mock = await aiFixture(page, { active });
    await open(page);
    await expect(deleteButton(page)).toBeDisabled();
    if (active === 'queued') {
      await viewer(page)
        .getByRole('button', { name: 'Отменить запрос', exact: true })
        .click();
      await expect(deleteButton(page)).toBeEnabled();
    }
    expect(
      mock.mutations.filter(({ suffix }) => suffix === '/result/delete'),
    ).toEqual([]);
    expect(mock.errors).toEqual([]);
  });

for (const role of ['moderator', 'participant', 'readonly'])
  test(`${role} can read the summary without a deletion control`, async ({
    page,
  }) => {
    const mock = await aiFixture(page, { role });
    await open(page);
    await expect(viewer(page).locator('.ai-summary-text')).toBeVisible();
    await expect(deleteButton(page)).toHaveCount(0);
    expect(mock.mutations).toEqual([]);
    expect(mock.errors).toEqual([]);
  });

test('confirmation retains G1 when G2 appears before confirmation', async ({
  page,
}) => {
  const mock = await aiFixture(page);
  await page.goto('/myboards');
  await page.bringToFront();
  const menuTrigger = page.locator(
    '.tile-actions button[aria-label="Действия"]',
  );
  await expect(menuTrigger).toBeVisible();
  // A pointer click need not focus its button. Dropdown dismissal restores the
  // real Actions trigger before the viewer captures its return target.
  await page.locator('.board-tile-title').focus();
  await menuTrigger.evaluate((node) =>
    node.addEventListener('pointerdown', (event) => event.preventDefault(), {
      once: true,
    }),
  );
  await menuTrigger.click();
  await page.getByRole('menuitem', { name: 'ИИ-сводка', exact: true }).click();
  await expect(viewer(page)).toBeVisible();
  await deleteButton(page).click();
  mock.finish('New current generation G2');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(viewer(page).locator('.ai-summary-text')).toHaveText(
    'New current generation G2',
  );
  await accept(page).click();
  await expect(viewer(page)).toContainText('Сохранённая сводка изменилась.');
  await expect(viewer(page).locator('.ai-summary-text')).toHaveText(
    'New current generation G2',
  );
  expect(mock.mutations[0].body.generationId).toBe(g1);
  expect(mock.snapshot().savedResult.generationId).not.toBe(g1);
  await confirmDelete(page);
  await expect(page.locator('.tile-ai-status')).toHaveCount(0);
  const content = viewer(page).locator('.ai-summary-content');
  await expect(content).toHaveAttribute('aria-busy', 'false');
  await expect(viewer(page).locator('.modal-header button')).toBeEnabled();
  await expect(content).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(viewer(page)).toHaveCount(0);
  await expect(
    page.locator('.tile-actions button[aria-label="Действия"]'),
  ).toBeFocused();
  expect(mock.mutations).toHaveLength(2);
  expect(mock.errors).toEqual([]);
});

test('closing a deleted viewer restores the current title when demotion removes its Actions trigger', async ({
  page,
}) => {
  const mock = await aiFixture(page);
  const initialAuth = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/api/auth/me',
  );
  await open(page);
  const auth = await (await initialAuth).json();
  await confirmDelete(page);
  await expect(viewer(page).locator('.ai-saved-result')).toHaveCount(0);
  // The refreshed name appears when the session commits its preferences.
  // Deliver that unchanged revision after focus has returned to the title.
  const refreshedName = 'Updated fixture name';
  await page.route('**/api/auth/me', (route) =>
    route.fulfill({
      json: { ...auth, user: { ...auth.user, name: refreshedName } },
    }),
  );
  const preferences = Promise.withResolvers();
  await page.route('**/api/preferences', async (route) => {
    await preferences.promise;
    await route.fallback();
  });
  mock.setRole('readonly');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(
    page.locator('.tile-actions button[aria-label="Действия"]'),
  ).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(viewer(page)).toHaveCount(0);
  await expect(page.locator('.board-tile-title')).toBeFocused();
  preferences.resolve();
  await expect(page.locator('.profile-link')).toContainText(refreshedName);
  await expect(page.locator('.board-tile-title')).toBeFocused();
  expect(mock.errors).toEqual([]);
});

test('late minimal ACK leaves a newer G2 visible', async ({ page }) => {
  const mock = await aiFixture(page);
  await open(page);
  mock.holdDeleteAck();
  await confirmDelete(page);
  await expect.poll(() => mock.mutations.length).toBe(1);
  await expect(viewer(page)).toContainText('Выполняется…');
  await expect(viewer(page)).not.toContainText(
    'Результат удаления пока неизвестен.',
  );
  mock.finish('G2 after committed deletion');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(viewer(page).locator('.ai-summary-text')).toHaveText(
    'G2 after committed deletion',
  );
  mock.releaseDeleteAck();
  await expect(deleteButton(page)).toBeEnabled();
  await expect(viewer(page).locator('.ai-summary-text')).toHaveText(
    'G2 after committed deletion',
  );
  expect(mock.mutations[0].body.generationId).toBe(g1);
  expect(mock.errors).toEqual([]);
});

test('a failed refresh after ACK never restores deleted text', async ({
  page,
}) => {
  const mock = await aiFixture(page);
  await open(page);
  await deleteButton(page).click();
  mock.failNextRead();
  await accept(page).click();
  await expect(viewer(page).locator('.ai-summary-text')).toHaveCount(0);
  await expect(viewer(page)).toContainText('Не удалось обновить состояние.');
  await expect(page.locator('.tile-ai-status')).toHaveCount(0);
  expect(mock.errors).toEqual([]);
});

test('active job admission after confirmation is rejected and disables deletion', async ({
  page,
}) => {
  const mock = await aiFixture(page);
  await open(page);
  await deleteButton(page).click();
  mock.queue();
  await accept(page).click();
  await expect(deleteButton(page)).toBeDisabled();
  await expect(viewer(page).locator('.ai-summary-text')).toBeVisible();
  await expect(viewer(page)).toContainText(
    'После создания запроса на ИИ-сводку доску нельзя переоткрыть до завершения выполнения или отмены запроса.',
  );
  expect(mock.errors).toEqual([]);
});

test('demotion closes deletion confirmation and removes owner controls', async ({
  page,
}) => {
  const mock = await aiFixture(page);
  await open(page);
  await deleteButton(page).click();
  mock.setRole('readonly');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.locator('.confirmation-dialog')).toHaveCount(0);
  await expect(deleteButton(page)).toHaveCount(0);
  await expect(viewer(page).locator('.ai-summary-text')).toBeVisible();
  expect(mock.mutations).toEqual([]);
  expect(mock.errors).toEqual([]);
});

test('OFF lost ACK reload keeps recovery reachable and cannot create another generation', async ({
  page,
}) => {
  const mock = await aiFixture(page, { enabled: false, phase: 'discussion' });
  mock.loseAck();
  await open(page);
  await confirmDelete(page);
  await expect(viewer(page)).toContainText(
    'Результат удаления пока неизвестен.',
  );
  await expect(
    viewer(page).getByRole('button', {
      name: 'Показать текущее состояние',
      exact: true,
    }),
  ).toHaveCount(0);
  await expect.poll(() => mock.mutations.length).toBe(2);
  await expect(
    viewer(page).getByRole('button', { name: 'Проверить снова', exact: true }),
  ).toBeEnabled();
  expect(mock.mutations).toHaveLength(2);
  expect(mock.mutations[0].body).toEqual(mock.mutations[1].body);
  const original = mock.mutations[0].body;
  mock.lookupMissing();
  await page.reload();
  await openAiViewer(page);
  await expect(viewer(page)).toContainText(
    'Результат удаления пока неизвестен.',
  );
  await expect(
    viewer(page).getByRole('button', {
      name: 'Новый запрос с новым подтверждением',
      exact: true,
    }),
  ).toHaveCount(0);
  expect(mock.previews).toEqual([]);
  expect(mock.mutations).toHaveLength(2);
  mock.loseAck(false);
  mock.lookupMissing(false);
  await viewer(page)
    .getByRole('button', { name: 'Повторить тот же запрос', exact: true })
    .click();
  await expect(viewer(page)).not.toContainText(
    'Результат удаления пока неизвестен.',
  );
  expect(mock.mutations[2].body).toEqual(original);
  await expect(viewer(page).locator('.ai-summary-content')).toBeFocused();
  expect(
    await page.evaluate(() => JSON.stringify({ ...sessionStorage })),
  ).not.toContain(original.commandId);
  await page.keyboard.press('Escape');
  await page.locator('.tile-actions button[aria-label="Действия"]').click();
  await expect(
    page.getByRole('menuitem', { name: 'ИИ-сводка', exact: true }),
  ).toHaveCount(0);
  expect(mock.errors).toEqual([]);
});
