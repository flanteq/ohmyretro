import { expect, test } from '@playwright/test';
import { aiActor, aiBoard, aiFixture } from './r16-ai-summary-fixture';

for (const prefix of ['', '/retro']) {
  test(`initial session retry preserves the full URL at ${prefix || '/'}`, async ({
    page,
  }) => {
    const narrow = Boolean(prefix);
    await page.setViewportSize({ width: narrow ? 390 : 1440, height: 900 });
    const fixture = await aiFixture(page, {
      prefix,
      language: narrow ? 'en' : 'ru',
      theme: narrow ? 'dark' : 'light',
    });
    let release;
    const delayed = new Promise((resolve) => (release = resolve));
    await page.route('**/api/auth/me', async (route) => {
      if (narrow) await delayed;
      return route.fulfill({ status: 503, json: {} });
    });
    const path = `${prefix}/board/${aiBoard}?source=recent#discussion`;
    await page.goto(path);
    if (narrow) await expect(page.locator('.app-header')).toBeVisible();
    release();
    const retry = page.getByRole('button', {
      name: narrow ? 'Try again' : 'Повторить',
    });
    await expect(retry).toBeVisible();
    await expect(page.getByRole('alert')).toHaveText(
      narrow ? 'Could not load data' : 'Не удалось загрузить данные',
    );
    expect(
      new URL(page.url()).pathname +
        new URL(page.url()).search +
        new URL(page.url()).hash,
    ).toBe(path);
    await page.unroute('**/api/auth/me');
    await retry.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    await expect(page).toHaveURL(
      (url) => url.pathname + url.search + url.hash === path,
    );
    await expect(retry).toHaveCount(0);
    expect(fixture.errors).toEqual([]);
  });
}

test('a later session failure keeps the open board mounted through a failed retry', async ({
  page,
}) => {
  const fixture = await aiFixture(page, { phase: 'brainstorm' });
  await page.goto(`/board/${aiBoard}`);
  const draft = page.locator('.card-composer textarea').first();
  await draft.fill('Still on this board');
  await page.route('**/api/auth/me', (route) =>
    route.fulfill({ status: 503, json: {} }),
  );
  const refresh = page.waitForResponse('**/api/auth/me');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await refresh;
  await page.getByRole('link', { name: 'Мои доски', exact: true }).click();
  const retry = page.getByRole('button', { name: 'Повторить', exact: true });
  await expect(retry).toBeVisible();
  await retry.click();
  await expect(retry).toBeEnabled();
  await expect(draft).toHaveValue('Still on this board');
  await page.unroute('**/api/auth/me');
  await retry.click();
  await expect(page).toHaveURL(/\/myboards$/);
  await expect(retry).toHaveCount(0);
  expect(fixture.errors).toEqual([]);
});

const draftKeys = [
  `retro-card:${aiActor}:${aiBoard}:ideas`,
  `retro-comment:${aiActor}:66666666-6666-4666-8666-666666666666`,
];

const openComments = (page) =>
  page
    .getByRole('button', { name: 'Показать комментарии', exact: true })
    .click();

async function revisit(page) {
  await page.getByRole('link', { name: 'Мои доски', exact: true }).click();
  await expect(page).toHaveURL(/\/myboards$/);
  await page.goBack();
  await openComments(page);
}

for (const fault of ['read', 'quota', 'accessor', 'none']) {
  test(`new card and comment drafts survive a board remount with storage ${fault}`, async ({
    page,
  }) => {
    const fixture = await aiFixture(page, { phase: 'brainstorm' });
    // Install after the fixture's theme setup, before the board can mount.
    await page.route(
      '**/api/auth/me',
      async (route) => {
        await page.evaluate(
          ({ fault, keys }) => {
            const storage = window.localStorage;
            const deny = () => {
              throw new DOMException('Unavailable', 'SecurityError');
            };
            if (fault === 'read') {
              for (const key of keys) storage.setItem(key, 'Previously saved');
              Storage.prototype.getItem = deny;
            } else if (fault === 'quota') {
              for (const key of keys) storage.setItem(key, 'Previously saved');
              Storage.prototype.setItem = () => {
                throw new DOMException('Full', 'QuotaExceededError');
              };
              Storage.prototype.removeItem = deny;
            } else if (fault === 'accessor') {
              Object.defineProperty(window, 'localStorage', { get: deny });
            }
          },
          { fault, keys: draftKeys },
        );
        await route.fallback();
      },
      { times: 1 },
    );
    await page.goto(`/board/${aiBoard}`);
    const card = page.locator('.card-composer textarea').first();
    const comment = page.locator('.comment-form input');
    await expect(page.locator('.sort-trigger')).toHaveAccessibleName(
      /По времени/,
    );
    await page.locator('.sort-trigger').click();
    await page.getByRole('menuitemradio', { name: 'По комментариям' }).click();
    await openComments(page);
    for (const input of [card, comment])
      await expect(input).toHaveValue(
        fault === 'quota' ? 'Previously saved' : '',
      );
    await card.fill('New idea');
    await comment.fill('New comment');
    if (fault === 'none') {
      await page.reload();
      await openComments(page);
    } else await revisit(page);
    await expect(card).toHaveValue('New idea');
    await expect(comment).toHaveValue('New comment');
    await card.press('Control+Enter');
    await expect(card).toHaveValue('');
    await comment.press('Enter');
    await expect(comment).toHaveValue('');
    const creates = fixture.commands.filter(({ event }) =>
      ['card:create', 'comment:create'].includes(event),
    );
    expect(creates.map(({ event, payload }) => [event, payload.text])).toEqual([
      ['card:create', 'New idea'],
      ['comment:create', 'New comment'],
    ]);
    await revisit(page);
    await expect(card).toHaveValue('');
    await expect(comment).toHaveValue('');
    expect(fixture.errors).toEqual([]);
  });
}

test('a later read failure preserves the latest known drafts, including removal by another tab', async ({
  context,
  page,
}) => {
  const fixture = await aiFixture(page, { phase: 'brainstorm' });
  const other = await context.newPage();
  await other.route('**/storage-test', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<title>Storage test</title>',
    }),
  );
  await other.goto('/storage-test');
  await other.evaluate((keys) => {
    for (const key of keys) localStorage.setItem(key, 'Previously saved');
  }, draftKeys);
  await page.addInitScript(() => {
    const read = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      if (window.denyDraftReads)
        throw new DOMException('Unavailable', 'SecurityError');
      return read.call(this, key);
    };
  });
  const denyReads = (deny) =>
    page.evaluate((value) => {
      window.denyDraftReads = value;
    }, deny);
  const expectDrafts = async (value) => {
    await expect(page.locator('.card-composer textarea').first()).toHaveValue(
      value,
    );
    await expect(page.locator('.comment-form input')).toHaveValue(value);
  };
  await page.goto(`/board/${aiBoard}`);
  await openComments(page);
  await expectDrafts('Previously saved');
  await denyReads(true);
  await revisit(page);
  await expectDrafts('Previously saved');
  await other.evaluate((keys) => {
    for (const key of keys) localStorage.removeItem(key);
  }, draftKeys);
  await denyReads(false);
  await revisit(page);
  await expectDrafts('');
  await denyReads(true);
  await revisit(page);
  await expectDrafts('');
  expect(fixture.errors).toEqual([]);
});
