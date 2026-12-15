import { test, expect } from '@playwright/test';

// Real compiled Vue app with synthetic HTTP responses; no server writes or DB.
const boardId = '22222222-2222-2222-2222-222222222222';
const exportPath = `/api/boards/${boardId}/export`;
const allowed = {
  canExport: true,
  closed: true,
  authorsAllowed: true,
  formats: ['pdf', 'markdown'],
};
const trigger = (page) =>
  page.getByRole('button', { name: 'Экспорт', exact: true });
const menu = (page) => page.getByRole('menu', { name: 'Экспорт' });
const retry = (page) =>
  page.getByRole('menuitem', { name: 'Повторить', exact: true });

async function fixture(page) {
  const requests = [],
    downloads = [],
    errors = [];
  let statusCode = 200,
    statusBody = allowed,
    offline = false,
    downloadCode = 200,
    actor = '11111111-1111-1111-1111-111111111111',
    authSession = 'synthetic-export-session';
  page.on('download', (download) => downloads.push(download));
  page.on('pageerror', (error) => errors.push(error.message));
  // Delay consumption after a real HTTP response. Unlike a held route, an
  // abort cannot finish the old consumer before the next request starts.
  await page.addInitScript(() => {
    // Isolated network-none Chromium still serves local fixtures while its
    // native connectivity flag reports offline. Model the online fixture here.
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: true,
    });
    const nativeFetch = window.fetch;
    window.r8Exports = { hold: null, pending: [] };
    window.fetch = async (...args) => {
      const response = await nativeFetch(...args);
      const control = window.r8Exports;
      const path = new URL(args[0], location.href).pathname;
      if (control.hold === path) {
        control.hold = null;
        await new Promise((resolve) => control.pending.push(resolve));
      }
      return response;
    };
  });
  await page.route('**/api/**', async (route) => {
    if (new URL(route.request().url()).pathname === '/api/preferences') {
      await route.fulfill({
        json: {
          revision: '0',
          palette: 'default',
          timeZone: null,
          effectiveTimeZone: 'UTC',
          applicationTimeZone: 'UTC',
        },
      });
      return;
    }
    const request = route.request(),
      path = new URL(request.url()).pathname;
    if (path === '/api/boards/series/mine' && request.method() === 'GET')
      return route.fulfill({ json: { series: [] } });
    let code = 200,
      body = {};
    if (path === '/api/boards/trash')
      body = { items: [], pagination: { total: 0, page: 1, pages: 1 } };
    else if (path === '/api/auth/me')
      body = {
        sessionId: authSession,
        user: { sub: actor, name: 'Example', type: 'ldap' },
      };
    else if (path === '/api/ui') body = { providers: {}, policies: {} };
    else if (path === '/api/boards/my')
      body = {
        columns: [
          {
            id: 'owner',
            boards: [
              {
                id: boardId,
                name: 'Synthetic closed retro',
                phase: 'closed',
                board_type: 'public',
                role: 'owner',
                owner_name: 'Example',
                cards_count: 1,
                created_at: '2026-11-18T12:00:00Z',
              },
            ],
            pagination: { total: 1, page: 1, pages: 1 },
          },
          {
            id: 'participant',
            boards: [],
            pagination: { total: 0, page: 1, pages: 1 },
          },
        ],
        capacity: {
          used: 1,
          max: 8,
          free: 7,
          perBoardMax: 20,
          asOf: Date.now(),
        },
      };
    else if (path === `${exportPath}/status`) {
      code = statusCode;
      body = statusBody;
    } else if (path === exportPath) {
      code = downloadCode;
      body = { code: 'EXPORT_FORBIDDEN' };
      if (code === 200) {
        const format = request.postDataJSON().format;
        requests.push({ path, code, format });
        await route.fulfill({
          status: 200,
          contentType: format === 'pdf' ? 'application/pdf' : 'text/markdown',
          headers: {
            'Content-Disposition': `attachment; filename="synthetic.${format === 'pdf' ? 'pdf' : 'md'}"`,
          },
          body: format === 'pdf' ? '%PDF-1.4\nsynthetic\n%%EOF' : '# Synthetic',
        });
        return;
      }
    } else throw new Error(`Unexpected fixture request: ${path}`);
    requests.push({ path, code });
    if (offline && path.startsWith(exportPath)) await route.abort('failed');
    else
      await route.fulfill({
        status: code,
        contentType: 'application/json',
        body: JSON.stringify(body),
      });
  });
  return {
    requests,
    downloads,
    errors,
    statuses: () => requests.filter((r) => r.path === `${exportPath}/status`),
    status(code, body = allowed) {
      statusCode = code;
      statusBody = body;
    },
    offline(value) {
      offline = value;
    },
    denyDownload() {
      downloadCode = 403;
    },
    changeActor() {
      actor = '33333333-3333-3333-3333-333333333333';
      authSession = 'synthetic-replacement-session';
    },
  };
}

async function clickTrigger(page) {
  await trigger(page).scrollIntoViewIfNeeded();
  await settle(page);
  await trigger(page).click();
}
async function open(page) {
  await clickTrigger(page);
  await expect(
    menu(page).getByRole('menuitem', { name: 'PDF', exact: true }),
  ).toBeVisible();
}
async function settle(page) {
  // A response event precedes Vue's continuation/render; wait through that turn.
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
}
async function refresh(page, kind) {
  const response = page.waitForResponse(
    (r) => new URL(r.url()).pathname === '/api/boards/my',
  );
  if (kind === 'manual') await page.locator('.myboards-refresh').click();
  else
    await page.evaluate((kind) => {
      if (kind === 'visibility') {
        Object.defineProperty(document, 'visibilityState', {
          configurable: true,
          value: 'hidden',
        });
        document.dispatchEvent(new Event('visibilitychange'));
        Object.defineProperty(document, 'visibilityState', {
          configurable: true,
          value: 'visible',
        });
        document.dispatchEvent(new Event('visibilitychange'));
      } else window.dispatchEvent(new Event(kind));
    }, kind);
  await response;
  await settle(page);
}
async function hold(page, path) {
  await page.evaluate((path) => (window.r8Exports.hold = path), path);
}
async function pending(page, count) {
  await expect
    .poll(() => page.evaluate(() => window.r8Exports.pending.length))
    .toBe(count);
}
async function release(page) {
  await page.evaluate(() => window.r8Exports.pending.shift()());
  await settle(page);
}

for (const kind of ['manual', 'visibility', 'focus', 'online'])
  test(`export survives ${kind} list refresh and downloads both formats without reload`, async ({
    page,
  }) => {
    const mock = await fixture(page);
    await page.goto('/myboards');
    await open(page);
    expect(mock.statuses()).toHaveLength(1);
    await page.keyboard.press('Escape');
    await refresh(page, kind);
    await open(page);
    expect(mock.statuses()).toHaveLength(2);
    for (const format of ['PDF', 'Markdown']) {
      const download = page.waitForEvent('download');
      await menu(page)
        .getByRole('menuitem', { name: format, exact: true })
        .click();
      expect((await download).suggestedFilename()).toBe(
        format === 'PDF' ? 'synthetic.pdf' : 'synthetic.md',
      );
      await expect(trigger(page)).toBeVisible();
      if (format === 'PDF') await open(page);
    }
    expect(mock.downloads).toHaveLength(2);
    await page.reload();
    await open(page);
    expect(mock.statuses()).toHaveLength(4);
    expect(mock.statuses().every((r) => r.code === 200)).toBe(true);
    expect(mock.errors).toEqual([]);
  });

test('status 500 and network loss recover through menu Retry without reload', async ({
  page,
}) => {
  const mock = await fixture(page);
  await page.goto('/myboards');
  await refresh(page, 'manual');
  mock.status(500, { code: 'EXPORT_UNAVAILABLE' });
  await clickTrigger(page);
  await expect(retry(page)).toBeVisible();
  mock.status(200);
  await retry(page).click();
  await expect(
    menu(page).getByRole('menuitem', { name: 'PDF', exact: true }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  mock.offline(true);
  await clickTrigger(page);
  await expect(retry(page)).toBeVisible();
  mock.offline(false);
  await retry(page).click();
  await expect(
    menu(page).getByRole('menuitem', { name: 'Markdown', exact: true }),
  ).toBeVisible();
  expect(mock.statuses()).toHaveLength(4);
  expect(mock.errors).toEqual([]);
});

test('late invalidated status cannot overwrite a new request or clear its checking state', async ({
  page,
}) => {
  const mock = await fixture(page);
  await page.goto('/myboards');
  await hold(page, `${exportPath}/status`);
  await clickTrigger(page);
  await pending(page, 1);
  await refresh(page, 'manual');
  await hold(page, `${exportPath}/status`);
  await clickTrigger(page);
  await pending(page, 2);
  await release(page);
  await expect(menu(page)).toContainText('Проверяем доступ');
  await expect(
    menu(page).getByRole('menuitem', { name: 'PDF', exact: true }),
  ).toHaveCount(0);
  await release(page);
  await expect(
    menu(page).getByRole('menuitem', { name: 'PDF', exact: true }),
  ).toBeVisible();
  expect(mock.statuses()).toHaveLength(2);
  expect(mock.errors).toEqual([]);
});

test('late invalidated Blob cannot download or clear the next download busy state', async ({
  page,
}) => {
  const mock = await fixture(page);
  await page.goto('/myboards');
  await open(page);
  await hold(page, exportPath);
  await menu(page).getByRole('menuitem', { name: 'PDF', exact: true }).click();
  await pending(page, 1);
  await refresh(page, 'visibility');
  await open(page);
  await hold(page, exportPath);
  await menu(page)
    .getByRole('menuitem', { name: 'Markdown', exact: true })
    .click();
  await pending(page, 2);
  await release(page);
  await expect(
    page.getByRole('button', { name: 'Готовим отчёт…', exact: true }),
  ).toBeVisible();
  expect(mock.downloads).toHaveLength(0);
  const download = page.waitForEvent('download');
  await release(page);
  expect((await download).suggestedFilename()).toBe('synthetic.md');
  expect(mock.downloads).toHaveLength(1);
  expect(mock.errors).toEqual([]);
});

test('authoritative denial and session replacement still fence downloads', async ({
  page,
}) => {
  const mock = await fixture(page);
  await page.goto('/myboards');
  await open(page);
  mock.denyDownload();
  await menu(page).getByRole('menuitem', { name: 'PDF', exact: true }).click();
  await expect(page.locator('.toast-error')).toContainText(
    'Экспорт доступен только участникам',
  );
  expect(mock.downloads).toHaveLength(0);
  mock.status(200, { ...allowed, canExport: false });
  await clickTrigger(page);
  await expect(menu(page)).toContainText('Экспорт доступен только участникам');
  await expect(
    menu(page).getByRole('menuitem', { name: 'PDF', exact: true }),
  ).toHaveCount(0);
  await page.keyboard.press('Escape');
  mock.status(200);
  await open(page);
  await hold(page, exportPath);
  await menu(page)
    .getByRole('menuitem', { name: 'Markdown', exact: true })
    .click();
  await pending(page, 1);
  mock.changeActor();
  const replaced = page.waitForEvent('domcontentloaded');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await replaced;
  await expect(page).toHaveURL(/\/myboards$/);
  // Session replacement remounts the app via navigation. The old held response
  // belongs to the destroyed document and must never initiate a download.
  await expect
    .poll(() => page.evaluate(() => window.r8Exports.pending.length))
    .toBe(0);
  expect(mock.downloads).toHaveLength(0);
  expect(mock.errors).toEqual([]);
});

for (const width of [1440, 390])
  for (const theme of ['light', 'dark'])
    test(`export keyboard and menu bounds ${width} ${theme}`, async ({
      page,
    }) => {
      const mock = await fixture(page);
      await page.setViewportSize({ width, height: 950 });
      await page.goto('/myboards');
      await page.evaluate(
        (theme) => (document.documentElement.dataset.theme = theme),
        theme,
      );
      await refresh(page, 'manual');
      await trigger(page).scrollIntoViewIfNeeded();
      await settle(page);
      await trigger(page).focus();
      await page.keyboard.press('ArrowDown');
      await expect(
        menu(page).getByRole('menuitem', { name: 'PDF', exact: true }),
      ).toBeVisible();
      await page.keyboard.press('End');
      await expect(
        menu(page).getByRole('menuitem', { name: 'Markdown', exact: true }),
      ).toBeFocused();
      const bounds = await menu(page).boundingBox();
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
      await page.screenshot({
        path: test.info().outputPath(`export-${width}-${theme}.png`),
      });
      await page.keyboard.press('Escape');
      await expect(menu(page)).toHaveCount(0);
      await expect(trigger(page)).toBeFocused();
      expect(mock.errors).toEqual([]);
    });
