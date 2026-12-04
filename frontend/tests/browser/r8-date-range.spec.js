import { test, expect } from '@playwright/test';

// Real compiled MyBoards, synthetic read-only API responses, no database writes.
const actorId = '11111111-1111-1111-1111-111111111111';
const control = (page, name) => page.locator(`[data-test="${name}"]`);
const day = (page, value) =>
  page.locator(`[role="gridcell"][data-date="${value}"]`);
async function fixture(
  page,
  {
    language = 'ru',
    theme = 'light',
    time = new Date(2026, 1, 1, 12),
    boardCount = 0,
  } = {},
) {
  const requests = [],
    errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.clock.install({ time });
  await page.addInitScript(
    ({ language, theme }) => {
      document.cookie = `lang=${language}; path=/`;
      localStorage.setItem('retro-theme', theme);
    },
    { language, theme },
  );
  let asOf = Date.now();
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
      url = new URL(request.url());
    let body = {};
    if (url.pathname === '/api/auth/me')
      body = {
        sessionId: 'synthetic-datepicker-session',
        user: { sub: actorId, name: 'Example', type: 'ldap' },
      };
    else if (url.pathname === '/api/ui') body = { providers: {}, policies: {} };
    else if (url.pathname === '/api/boards/my') {
      requests.push({
        method: request.method(),
        query: Object.fromEntries(url.searchParams),
      });
      body = {
        columns: [
          {
            id: 'all',
            style: {},
            boards: Array.from({ length: boardCount }, (_, index) => ({
              id: `aaaaaaaa-aaaa-4aaa-8aaa-${String(index + 1).padStart(12, '0')}`,
              name: `Calendar overlay board ${index + 1}`,
              phase: 'created',
              role: 'participant',
              board_type: 'public',
              owner_name: 'Example',
              cards_count: index + 1,
              members_count: '5',
              created_at: '2026-02-01T12:00:00Z',
              actionItemsTotal: 0,
              actionItemsOpen: 0,
              actionItemsDone: 0,
            })),
            pagination: { total: boardCount, page: 1, pages: 1 },
          },
        ],
        capacity: { used: 0, max: 8, free: 8, perBoardMax: 20, asOf: ++asOf },
        seriesOptions: [],
      };
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });
  await page.goto('/myboards');
  await expect.poll(() => requests.length).toBeGreaterThan(0);
  await page.locator('.myboards-filters-trigger').click();
  await expect(page.locator('.myboards-filter-expansion')).toBeVisible();
  await expect(page.locator('.myboards-filters-enter-active')).toHaveCount(0);
  return { requests, errors, query: () => requests.at(-1)?.query };
}
async function openPicker(page) {
  await control(page, 'range-trigger').click();
  await expect(page.locator('.date-range-popup')).toBeVisible();
}
async function apply(page, mock, from, to = '') {
  await control(page, 'apply-range').click();
  await expect.poll(mock.query).toMatchObject({ createdFrom: from });
  if (to) await expect.poll(mock.query).toMatchObject({ createdTo: to });
  else expect(mock.query()).not.toHaveProperty('createdTo');
}

test('range applies partial/equal/full values; starting C clears the previous end and parent reset survives reopen', async ({
  page,
}) => {
  const mock = await fixture(page);
  await openPicker(page);
  const initialRequests = mock.requests.length;
  await day(page, '2026-02-10').click();
  expect(mock.requests).toHaveLength(initialRequests);
  await apply(page, mock, '2026-02-10');
  await openPicker(page);
  await day(page, '2026-02-10').click();
  await apply(page, mock, '2026-02-10', '2026-02-10');
  await openPicker(page);
  await day(page, '2026-02-12').click();
  await day(page, '2026-02-16').click();
  await apply(page, mock, '2026-02-12', '2026-02-16');
  await openPicker(page);
  await day(page, '2026-02-20').click();
  await apply(page, mock, '2026-02-20');
  await page
    .locator('.myboards-filter-chips')
    .getByRole('button', { name: 'Сбросить фильтры', exact: true })
    .click();
  await expect
    .poll(mock.query)
    .toEqual({ view: 'all', page: '1', actionItems: 'all' });
  await openPicker(page);
  await expect(
    page.locator('.date-range-popup [role=gridcell][aria-selected=true]'),
  ).toHaveCount(0);
  await control(page, 'cancel-range').click();
  expect(mock.errors).toEqual([]);
});

test('reverse, Cancel, outside click and Escape keep the applied query; closed picker lets parent Escape close', async ({
  page,
}) => {
  const mock = await fixture(page);
  await openPicker(page);
  await day(page, '2026-02-14').click();
  await day(page, '2026-02-10').click();
  await expect(page.locator('.date-range-error')).toBeVisible();
  await expect(control(page, 'apply-range')).toBeDisabled();
  await expect(day(page, '2026-02-14')).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.waitForTimeout(300); // Beyond the parent search debounce: no draft GET.
  expect(mock.requests).toHaveLength(1);
  await control(page, 'cancel-range').click();
  await openPicker(page);
  await expect(
    page.locator('.date-range-popup [role=gridcell][aria-selected=true]'),
  ).toHaveCount(0);
  await day(page, '2026-02-20').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('.date-range-popup')).toHaveCount(0);
  await expect(page.locator('.myboards-filter-expansion')).toBeVisible();
  await expect(control(page, 'range-trigger')).toBeFocused();
  await openPicker(page);
  const sibling = page.locator('.myboards-action-item-filter button').first();
  await sibling.scrollIntoViewIfNeeded();
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await sibling.click();
  await expect(sibling).toHaveAttribute('aria-expanded', 'true');
  const siblingMenu = page.locator(
    `[id="${await sibling.getAttribute('aria-controls')}"]`,
  );
  await expect(siblingMenu).toBeVisible();
  await expect(
    siblingMenu.getByRole('menuitemradio', { checked: true }),
  ).toBeFocused();
  await expect(page.locator('.date-range-popup')).toHaveCount(0);
  await expect(page.locator('.myboards-filter-expansion')).toBeVisible();
  // Dismiss the sibling dropdown, then collapse the inline filters.
  await page.keyboard.press('Escape');
  await expect(sibling).toBeFocused();
  await expect(sibling).toHaveAttribute('aria-expanded', 'false');
  await control(page, 'range-trigger').focus();
  await page.keyboard.press('Escape');
  await expect(page.locator('.myboards-filter-expansion')).toHaveCount(0);
  await expect(page.locator('.myboards-filters-trigger')).toBeFocused();
  expect(mock.requests).toHaveLength(1);
  expect(mock.errors).toEqual([]);
});

for (const timezoneId of ['UTC', 'America/Los_Angeles', 'Pacific/Kiritimati']) {
  test(`calendar selections reach the real MyBoards GET as date-only strings in ${timezoneId}`, async ({
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({ timezoneId, baseURL });
    try {
      const page = await context.newPage(),
        mock = await fixture(page, { language: 'en' });
      await openPicker(page);
      await day(page, '2026-02-10').click();
      await apply(page, mock, '2026-02-10');
      await openPicker(page);
      await day(page, '2026-02-10').click();
      await apply(page, mock, '2026-02-10', '2026-02-10');
      await openPicker(page);
      await day(page, '2026-02-20').click();
      await day(page, '2026-02-22').click();
      await apply(page, mock, '2026-02-20', '2026-02-22');
      for (const request of mock.requests) {
        expect(request.method).toBe('GET');
        for (const name of ['createdFrom', 'createdTo'])
          if (request.query[name])
            expect(request.query[name]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      }
      expect(mock.errors).toEqual([]);
    } finally {
      await context.close();
    }
  });
}

test('integrated range keeps one tab stop and native Tab; fits 320/390 in both themes', async ({
  page,
}) => {
  const mock = await fixture(page, { language: 'en' });
  await openPicker(page);
  const stops = page.locator(
    '.date-range-popup [role="gridcell"][tabindex="0"]',
  );
  await expect(stops).toHaveCount(1);
  await stops.focus();
  for (let i = 0; i < 9; i++) await page.keyboard.press('ArrowRight');
  await expect(day(page, '2026-02-10')).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(day(page, '2026-02-10')).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(day(page, '2026-02-11')).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(stops).toHaveCount(1);
  await page.keyboard.press('Tab');
  await expect(control(page, 'clear-dates')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(stops).toBeFocused();
  await apply(page, mock, '2026-02-10', '2026-02-11');
  for (const width of [320, 390])
    for (const theme of ['light', 'dark']) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(
        (value) => (document.documentElement.dataset.theme = value),
        theme,
      );
      await openPicker(page);
      await page.mouse.move(0, 0);
      const palette = await page
        .locator('.date-range-popup')
        .evaluate((element) => {
          const style = getComputedStyle(element);
          return { background: style.backgroundColor, color: style.color };
        });
      // Theme text updates immediately, but button backgrounds transition.
      // Verify the settled tokens before capturing either theme.
      for (const button of [
        control(page, 'range-trigger'),
        page.getByRole('button', { name: 'Choose month', exact: true }),
      ]) {
        await expect(button).toHaveCSS('background-color', palette.background);
        await expect(button).toHaveCSS('color', palette.color);
      }
      const footer = page.locator('.date-range-actions');
      await expect(footer.locator('button')).toHaveText([
        'Reset',
        'Cancel',
        'Apply',
      ]);
      const rows = await footer
        .locator('button')
        .evaluateAll((buttons) =>
          buttons.map((button) => button.getBoundingClientRect().top),
        );
      expect(Math.max(...rows) - Math.min(...rows)).toBeLessThan(0.1);
      const description = await page
        .locator('.date-range-popup')
        .getAttribute('aria-describedby');
      await expect(page.locator(`[id="${description}"]`)).toHaveText(
        'Choose a start and an optional end date.',
      );
      const order = await page
        .locator('.date-range-popup')
        .evaluate((element) => {
          const calendar = element.querySelector('.range-calendar'),
            hint = element.querySelector('.date-range-hint'),
            footer = element.querySelector('.date-range-actions');
          return (
            Boolean(
              calendar.compareDocumentPosition(hint) &
              Node.DOCUMENT_POSITION_FOLLOWING,
            ) &&
            Boolean(
              hint.compareDocumentPosition(footer) &
              Node.DOCUMENT_POSITION_FOLLOWING,
            )
          );
        });
      expect(order).toBe(true);
      await expect(page.locator('.date-range-popup output')).toHaveCount(0);
      const box = await page.locator('.date-range-popup').boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(
        await page
          .locator('.date-range-popup')
          .evaluate(
            (element) => element.scrollWidth <= element.clientWidth + 1,
          ),
      ).toBe(true);
      await page.screenshot({
        path: test.info().outputPath(`date-range-${width}-${theme}.png`),
      });
      await control(page, 'cancel-range').click();
    }
  expect(mock.query()).toMatchObject({
    createdFrom: '2026-02-10',
    createdTo: '2026-02-11',
  });
  expect(mock.errors).toEqual([]);
});

test('date-bound navigation keeps the focused cell and Escape usable at 2000 and 2199', async ({
  browser,
  baseURL,
}) => {
  for (const [value, blockedKeys, allowedKey, neighbor] of [
    [
      '2000-01-01',
      ['ArrowLeft', 'ArrowUp', 'PageUp', 'Shift+PageUp'],
      'ArrowRight',
      '2000-01-02',
    ],
    [
      '2199-12-31',
      ['ArrowRight', 'ArrowDown', 'PageDown', 'Shift+PageDown'],
      'ArrowLeft',
      '2199-12-30',
    ],
  ]) {
    const context = await browser.newContext({ baseURL });
    try {
      const page = await context.newPage();
      const mock = await fixture(page, {
        language: 'en',
        time: new Date(`${value}T12:00:00`),
      });
      await openPicker(page);
      const boundary = day(page, value);
      await boundary.click();
      await boundary.focus();
      for (const key of blockedKeys) {
        await page.keyboard.press(key);
        await expect(boundary).toBeFocused();
        await expect(boundary).toHaveAttribute('tabindex', '0');
        await expect(boundary).toHaveAttribute('aria-selected', 'true');
        expect(mock.requests).toHaveLength(1);
      }
      await page.keyboard.press(allowedKey);
      await expect(day(page, neighbor)).toBeFocused();
      await page.keyboard.press(blockedKeys[0]);
      await expect(boundary).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(page.locator('.date-range-popup')).toHaveCount(0);
      await expect(control(page, 'range-trigger')).toBeFocused();
      await expect(page.locator('.myboards-filter-expansion')).toBeVisible();
      await openPicker(page);
      await expect(
        page.locator('.date-range-popup [role=gridcell][aria-selected=true]'),
      ).toHaveCount(0);
      await boundary.click();
      await apply(page, mock, value);
      expect(mock.errors).toEqual([]);
    } finally {
      await context.close();
    }
  }
});

for (const width of [320, 1440])
  test(`calendar overlay preserves board layout, Tab edges and closes an offscreen anchor ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 950 });
    const mock = await fixture(page, { language: 'en', boardCount: 12 });
    const layout = () =>
      page.locator('.board-section').evaluate((element) => {
        const box = element.getBoundingClientRect();
        return {
          x: box.x + scrollX,
          y: box.y + scrollY,
          width: box.width,
          height: box.height,
        };
      });
    const before = await layout();
    await openPicker(page);
    await expect(page.locator('.date-range .date-range-popup')).toHaveCount(0);
    const popup = page.locator('.date-range-popup');
    expect(
      await popup.evaluate(
        (element) => element.parentElement === document.body,
      ),
    ).toBe(true);
    expect(await layout()).toEqual(before);
    await expect(popup).toBeFocused();
    const box = await popup.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(8);
    expect(box.x + box.width).toBeLessThanOrEqual(width - 8);
    expect(box.y).toBeGreaterThanOrEqual(8);
    expect(box.y + box.height).toBeLessThanOrEqual(942);
    await day(page, '2026-02-10').click();
    await control(page, 'apply-range').focus();
    await page.keyboard.press('Tab');
    await expect(popup).toHaveCount(0);
    await expect(page.locator('.board-tile-title').first()).toBeFocused();
    expect(mock.requests).toHaveLength(1);
    await openPicker(page);
    await expect(
      page.locator('.date-range-popup [role=gridcell][aria-selected=true]'),
    ).toHaveCount(0);
    await popup.locator('button:visible:not(:disabled)').first().focus();
    await page.keyboard.press('Shift+Tab');
    await expect(popup).toHaveCount(0);
    await expect(control(page, 'range-trigger')).toBeFocused();
    // Compact desktop tiles can keep the anchor onscreen even at maximum
    // document scroll in the original 950px viewport. Exercise actual clipping.
    await page.setViewportSize({ width, height: 500 });
    await openPicker(page);
    await day(page, '2026-02-12').click();
    await page.evaluate(() =>
      window.scrollTo(0, document.documentElement.scrollHeight),
    );
    await expect
      .poll(() =>
        control(page, 'range-trigger').evaluate(
          (element) =>
            element.getBoundingClientRect().bottom <=
            (window.visualViewport?.offsetTop || 0),
        ),
      )
      .toBe(true);
    await expect(popup).toHaveCount(0);
    expect(mock.requests).toHaveLength(1);
    expect(mock.errors).toEqual([]);
  });
