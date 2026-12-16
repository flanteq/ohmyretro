import { test, expect } from '@playwright/test';

test.use({ timezoneId: 'Pacific/Kiritimati' });
const actor = '11111111-1111-4111-8111-111111111111';
const appZone = 'America/Los_Angeles';

async function fixture(
  page,
  { palette = 'default', theme = 'light', timeZone = 'auto' } = {},
) {
  await page.addInitScript(
    ({ theme }) => {
      document.cookie = 'lang=en;path=/';
      localStorage.setItem('retro-theme', theme);
      window.__r15DeviceZone = 'Pacific/Kiritimati';
      const NativeFormat = Intl.DateTimeFormat;
      Intl.DateTimeFormat = function (...args) {
        const result = new NativeFormat(...args);
        if (!args.length) {
          const resolved = result.resolvedOptions.bind(result);
          result.resolvedOptions = () => ({
            ...resolved(),
            timeZone: window.__r15DeviceZone,
          });
        }
        return result;
      };
      Intl.DateTimeFormat.prototype = NativeFormat.prototype;
      Object.setPrototypeOf(Intl.DateTimeFormat, NativeFormat);
    },
    { theme },
  );
  const errors = [],
    patches = [],
    reads = [],
    boardReads = [];
  let value = { revision: '0', palette, timeZone },
    conflict = false,
    nextBoardHold,
    releaseBoard;
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/api/**', async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname;
    if (path === '/api/boards/series/mine' && request.method() === 'GET')
      return route.fulfill({ json: { series: [] } });
    const device = request.headers()['x-client-time-zone'];
    const full = () => ({
      ...value,
      applicationTimeZone: appZone,
      effectiveTimeZone:
        value.timeZone === 'auto'
          ? device || appZone
          : value.timeZone || appZone,
    });
    let body;
    if (path === '/api/auth/me')
      body = {
        sessionId: 'r15-profile',
        user: { sub: actor, name: 'Palette tester', type: 'guest' },
      };
    else if (path === '/api/ui')
      body = {
        providers: {},
        policies: {},
        displayTimeZone: appZone,
        serverTime: Date.parse('2026-11-19T00:30:00Z'),
      };
    else if (path === '/api/preferences') {
      expect(request.headers()['x-session-id']).toBe('r15-profile');
      expect(['Pacific/Kiritimati', appZone]).toContain(device);
      if (request.method() === 'PATCH') {
        const submitted = request.postDataJSON();
        patches.push(submitted);
        if (conflict) {
          value = {
            ...value,
            ...conflict,
            revision: String(BigInt(value.revision) + 1n),
          };
          conflict = false;
          await route.fulfill({
            status: 409,
            json: {
              code: 'PREFERENCES_VERSION_CONFLICT',
              message: 'PREFERENCES_VERSION_CONFLICT',
            },
          });
          return;
        }
        expect(submitted.expectedRevision).toBe(value.revision);
        value = {
          ...value,
          ...submitted.patch,
          revision: String(Number(value.revision) + 1),
        };
      } else reads.push(full());
      body = full();
    } else if (path === '/api/boards/my') {
      boardReads.push(device);
      const hold = nextBoardHold;
      nextBoardHold = null;
      body = {
        effectiveTimeZone: full().effectiveTimeZone,
        preferencesRevision: value.revision,
        columns: [
          {
            id: 'all',
            style: {},
            boards: [
              {
                id: '22222222-2222-4222-8222-222222222222',
                name: `Read ${device}`,
                phase: 'discussion',
                role: 'owner',
                board_type: 'public',
                created_at: '2026-11-19T00:30:00Z',
                expires_at: '2026-11-20T00:30:00Z',
                cards_count: 0,
                members_count: '1',
                actionItemsDone: 0,
                actionItemsOpen: 0,
              },
            ],
            pagination: { total: 1, page: 1, pages: 1 },
          },
        ],
        capacity: {
          used: 1,
          max: 8,
          free: 7,
          perBoardMax: 20,
          asOf: Date.now(),
        },
        seriesOptions: [],
      };
      if (hold) await hold;
    } else throw new Error(`Unexpected R15 fixture request: ${path}`);
    await route.fulfill({ json: body });
  });
  return {
    errors,
    patches,
    reads,
    boardReads,
    holdNextBoard: () => {
      nextBoardHold = new Promise((resolve) => {
        releaseBoard = resolve;
      });
    },
    releaseBoard: () => releaseBoard?.(),
    conflict: (changes = { palette: 'porcelain' }) => {
      conflict = changes;
    },
  };
}

test('visual style survives a preference conflict and remains active across pages', async ({
  page,
}) => {
  const mock = await fixture(page, { palette: 'sage', theme: 'dark' });
  const root = page.locator('html');
  await page.goto('/profile');
  const style = page.getByRole('button', { name: /^Visual style:/ });
  const palette = page.getByRole('button', { name: /^Palette:/ });
  const save = page.getByRole('button', { name: 'Save', exact: true });
  const selectStyle = async (label) => {
    await style.click();
    await page.getByRole('menuitemradio', { name: label, exact: true }).click();
  };
  await expect(style).toHaveAccessibleName('Visual style: Classic');
  await expect(palette).toHaveAccessibleName('Palette: Sage');
  await palette.click();
  await page
    .getByRole('menuitemradio', { name: 'Lavender', exact: true })
    .click();
  await selectStyle('Folio');
  await expect(palette).toBeVisible();
  await expect(palette).toBeDisabled();
  await expect(palette).toHaveAccessibleName('Palette: Set by style');
  await palette.press('ArrowDown');
  await expect(palette).toHaveAttribute('aria-expanded', 'false');
  await expect(root).toHaveAttribute('data-visual-style', 'classic');
  mock.conflict({ palette: 'porcelain' });
  await save.click();
  await expect(
    page.getByText(/Settings changed on another device/),
  ).toBeVisible();
  await expect(style).toHaveAccessibleName('Visual style: Folio');
  await expect(palette).toBeDisabled();
  await expect(root).toHaveAttribute('data-palette', 'porcelain');
  await save.click();
  await expect(root).toHaveAttribute('data-visual-style', 'folio');
  expect(mock.patches).toEqual([
    { expectedRevision: '0', patch: { visualStyle: 'folio' } },
    { expectedRevision: '1', patch: { visualStyle: 'folio' } },
  ]);
  await page.getByRole('link', { name: 'My boards', exact: true }).click();
  await expect(page).toHaveURL(/\/myboards$/);
  await page.reload();
  await expect(root).toHaveAttribute('data-visual-style', 'folio');
  await expect(root).not.toHaveAttribute('data-palette', /./);
  await expect(root).toHaveAttribute('data-theme', 'dark');
  await page.goto('/profile');
  await expect(palette).toBeDisabled();
  await style.press('Enter');
  await page.getByRole('menuitemradio', { name: 'Alloy' }).press('Enter');
  await expect(style).toBeFocused();
  await expect(style).toHaveAccessibleName('Visual style: Alloy');
  await expect(palette).toBeDisabled();
  await expect(palette).toHaveAccessibleName('Palette: Set by style');
  await expect(root).toHaveAttribute('data-visual-style', 'folio');
  await save.click();
  await expect(root).toHaveAttribute('data-visual-style', 'alloy');
  expect(mock.patches.at(-1)).toEqual({
    expectedRevision: '2',
    patch: { visualStyle: 'alloy' },
  });
  await page.reload();
  await expect(style).toHaveAccessibleName('Visual style: Alloy');
  await expect(root).toHaveAttribute('data-visual-style', 'alloy');
  await expect(root).not.toHaveAttribute('data-palette', /./);
  await expect(root).toHaveAttribute('data-theme', 'dark');
  await selectStyle('Nexus');
  await expect(palette).toBeDisabled();
  await expect(palette).toHaveAccessibleName('Palette: Set by style');
  await save.click();
  await expect(root).toHaveAttribute('data-visual-style', 'nexus');
  expect(mock.patches.at(-1)).toEqual({
    expectedRevision: '3',
    patch: { visualStyle: 'nexus' },
  });
  await page.getByRole('link', { name: 'My boards', exact: true }).click();
  await expect(page).toHaveURL(/\/myboards$/);
  await page.reload();
  await expect(root).toHaveAttribute('data-visual-style', 'nexus');
  await expect(root).not.toHaveAttribute('data-palette', /./);
  await expect(root).toHaveAttribute('data-theme', 'dark');
  await page.goto('/profile');
  await expect(style).toHaveAccessibleName('Visual style: Nexus');
  await selectStyle('Classic');
  await expect(palette).toBeEnabled();
  await expect(palette).toHaveAccessibleName('Palette: Blue porcelain');
  await save.click();
  await expect(root).toHaveAttribute('data-visual-style', 'classic');
  await expect(root).toHaveAttribute('data-palette', 'porcelain');
  expect(mock.patches.at(-1)).toEqual({
    expectedRevision: '4',
    patch: { visualStyle: 'classic' },
  });
  expect(mock.errors).toEqual([]);
});

test('profile preserves draft on CAS conflict and requires an explicit retry', async ({
  page,
}) => {
  const mock = await fixture(page);
  await page.goto('/profile');
  const palette = page.getByRole('button', { name: /^Palette:/ });
  await palette.click();
  await page
    .getByRole('menuitemradio', { name: 'Rosewood', exact: true })
    .click();
  mock.conflict();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(
    page.getByText(/Settings changed on another device/),
  ).toBeVisible();
  await expect(palette).toHaveAccessibleName('Palette: Rosewood');
  expect(mock.patches).toHaveLength(1);
  await expect(page.locator('html')).toHaveAttribute(
    'data-palette',
    'porcelain',
  );
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute(
    'data-palette',
    'rosewood',
  );
  expect(mock.patches).toEqual([
    { expectedRevision: '0', patch: { palette: 'rosewood' } },
    { expectedRevision: '1', patch: { palette: 'rosewood' } },
  ]);
  expect(mock.errors).toEqual([]);
});

for (const scenario of [
  {
    name: 'local zone retains null while palette refreshes',
    edits: { timeZone: null },
    remote: { palette: 'sage' },
  },
  {
    name: 'local palette accepts server null zone',
    edits: { palette: 'rosewood' },
    remote: { timeZone: null },
  },
  {
    name: 'local palette and auto zone survive a conflicting remote palette',
    initialZone: null,
    edits: { palette: 'rosewood', timeZone: 'auto' },
    remote: { palette: 'sage' },
  },
]) {
  test(`preference conflict: ${scenario.name}`, async ({ page }) => {
    const mock = await fixture(page, { timeZone: scenario.initialZone });
    await page.goto('/profile');
    const zone = page.getByRole('button', { name: /^Time zone:/ });
    const palette = page.getByRole('button', { name: /^Palette:/ });
    const save = page.getByRole('button', { name: 'Save', exact: true });
    const zoneLabel = (value) =>
      value === null ? `Application time zone · ${appZone}` : 'Auto';
    async function choose(trigger, label) {
      await trigger.click();
      await page
        .getByRole('menuitemradio', { name: label, exact: true })
        .click();
    }
    if ('timeZone' in scenario.edits)
      await choose(zone, zoneLabel(scenario.edits.timeZone));
    if (scenario.edits.palette) await choose(palette, 'Rosewood');
    mock.conflict(scenario.remote);
    await save.click();
    await expect(
      page.getByText(/Settings changed on another device/),
    ).toBeVisible();
    const merged = {
      palette: 'default',
      timeZone: 'auto',
      ...scenario.remote,
      ...scenario.edits,
    };
    await expect(zone).toHaveAccessibleName(
      'Time zone: ' + zoneLabel(merged.timeZone),
    );
    await expect(palette).toHaveAccessibleName(
      'Palette: ' + { sage: 'Sage', rosewood: 'Rosewood' }[merged.palette],
    );
    expect(mock.patches).toEqual([
      { expectedRevision: '0', patch: scenario.edits },
    ]);
    await save.click();
    await expect(save).toBeDisabled();
    expect(mock.patches).toEqual([
      { expectedRevision: '0', patch: scenario.edits },
      { expectedRevision: '1', patch: scenario.edits },
    ]);
    await page.reload();
    await expect(zone).toHaveAccessibleName(
      'Time zone: ' + zoneLabel(merged.timeZone),
    );
    await expect(page.locator('html')).toHaveAttribute(
      'data-palette',
      merged.palette,
    );
  });
}

test('AUTO discovers device changes locally and drops an old MyBoards calendar response', async ({
  page,
}) => {
  await page.clock.install({ time: new Date('2026-11-19T00:30:00Z') });
  const mock = await fixture(page);
  await page.goto('/myboards');
  await expect(
    page.getByRole('link', { name: 'Read Pacific/Kiritimati', exact: true }),
  ).toBeVisible();
  mock.holdNextBoard();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => mock.boardReads.length).toBeGreaterThan(1);
  await expect.poll(() => mock.reads.length).toBeGreaterThan(1);
  await page.evaluate(() => {
    window.__r15DeviceZone = 'America/Los_Angeles';
  });
  const prefsBefore = mock.reads.length;
  await page.clock.runFor(60000);
  await expect(
    page.getByRole('link', { name: `Read ${appZone}`, exact: true }),
  ).toBeVisible();
  expect(mock.reads.length).toBe(prefsBefore);
  const oldResponse = page.waitForResponse(
    (response) =>
      response.url().includes('/api/boards/my') &&
      response.request().headers()['x-client-time-zone'] ===
        'Pacific/Kiritimati',
  );
  mock.releaseBoard();
  await oldResponse;
  await expect(
    page.getByRole('link', { name: `Read ${appZone}`, exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('link', { name: 'Read Pacific/Kiritimati', exact: true }),
  ).toHaveCount(0);
  expect(mock.errors).toEqual([]);
});

test('timezone choice and keyboard dropdown preserve the independent local theme', async ({
  page,
}) => {
  const mock = await fixture(page, { theme: 'dark' });
  await page.goto('/profile');
  const zone = page.getByRole('button', { name: /^Time zone:/ });
  await zone.focus();
  await zone.press('ArrowDown');
  const filter = page.getByRole('searchbox', {
    name: 'Find a time zone',
    exact: true,
  });
  await expect(filter).toBeFocused();
  await filter.press('ArrowDown');
  await expect(
    page.getByRole('menuitemradio', {
      name: 'Auto',
      exact: true,
    }),
  ).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(zone).toBeFocused();
  await zone.click();
  await filter.fill('Europe/Moscow');
  await page
    .getByRole('menuitemradio', { name: 'Europe/Moscow', exact: true })
    .click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Personal settings saved')).toBeVisible();
  expect(mock.patches[0]).toEqual({
    expectedRevision: '0',
    patch: { timeZone: 'Europe/Moscow' },
  });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(mock.errors).toEqual([]);
});

test('timezone menu ignores the focus scroll already applied when it opens', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 620 });
  await fixture(page);
  await page.goto('/profile');
  const zone = page.getByRole('button', { name: /^Time zone:/ });
  const filter = page.getByRole('searchbox', {
    name: 'Find a time zone',
    exact: true,
  });
  const focusScroll = await zone.evaluate((button) => {
    const before = window.scrollY;
    button.focus();
    const offset = window.scrollY - before;
    if (offset <= 0) return offset;
    const delivered = new Promise((resolve) =>
      document.addEventListener('scroll', () => resolve(offset), {
        once: true,
      }),
    );
    // Open in the same task so the native focus scroll event is still queued.
    button.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'ArrowDown',
        bubbles: true,
        cancelable: true,
      }),
    );
    return delivered;
  });
  expect(focusScroll).toBeGreaterThan(0);
  await expect(filter).toBeFocused();
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(zone).toHaveAttribute('aria-expanded', 'false');
  await expect(filter).toHaveCount(0);
});

for (const width of [1440, 390]) {
  for (const theme of ['light', 'dark']) {
    test(`inline timezone filter and palette swatches ${width}/${theme}`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 900 });
      const mock = await fixture(page, { theme });
      await page.goto('/profile');
      const palette = page.getByRole('button', { name: /^Palette:/ });
      const zone = page.getByRole('button', { name: /^Time zone:/ });
      await expect(zone).toHaveAccessibleName('Time zone: Auto');
      expect(
        await palette.evaluate(
          (element) => element.getBoundingClientRect().height,
        ),
      ).toBe(
        await zone.evaluate(
          (element) => element.getBoundingClientRect().height,
        ),
      );
      await expect(
        page.locator('.profile-preferences input[type="search"]'),
      ).toHaveCount(0);
      await palette.click();
      await expect(page.getByRole('menuitemradio')).toHaveCount(6);
      await expect(
        page.locator('[role="menu"] .palette-swatch[aria-hidden="true"]'),
      ).toHaveCount(6);
      await expect(
        page.getByRole('menuitemradio', { name: 'Rosewood', exact: true }),
      ).toBeVisible();
      await page.screenshot({
        path: testInfo.outputPath(`palette-swatches-${theme}-${width}.png`),
        fullPage: false,
      });
      await expect(
        page.getByRole('menuitemradio', { name: 'Rosewood', exact: true }),
      ).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(palette).toBeFocused();
      await zone.click();
      const filter = page.getByRole('searchbox', {
        name: 'Find a time zone',
        exact: true,
      });
      await expect(filter).toBeFocused();
      const readsBeforeFilter = mock.reads.length;
      await filter.fill('Europe/Moscow');
      await filter.press('Home');
      expect(await filter.evaluate((input) => input.selectionStart)).toBe(0);
      await filter.press('End');
      expect(await filter.evaluate((input) => input.selectionStart)).toBe(
        'Europe/Moscow'.length,
      );
      await filter.fill('no-such-zone');
      await filter.press('Enter');
      await expect(
        page.getByText('No matching time zones', { exact: true }),
      ).toBeVisible();
      await expect(zone).toHaveAccessibleName('Time zone: Auto');
      expect(mock.patches).toEqual([]);
      expect(mock.reads.length).toBe(readsBeforeFilter);
      await filter.fill('Europe/Moscow');
      await filter.evaluate((input) =>
        input.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            isComposing: true,
            bubbles: true,
            cancelable: true,
          }),
        ),
      );
      await expect(filter).toBeVisible();
      await expect(zone).toHaveAccessibleName('Time zone: Auto');
      await page.evaluate(() => window.dispatchEvent(new Event('resize')));
      await expect(filter).toBeFocused();
      await page.screenshot({
        path: testInfo.outputPath(`timezone-filter-${theme}-${width}.png`),
        fullPage: true,
      });
      await filter.press('Enter');
      await expect(zone).toBeFocused();
      await expect(zone).toHaveAccessibleName('Time zone: Europe/Moscow');
      expect(mock.patches).toEqual([]);
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect
        .poll(() => mock.patches)
        .toEqual([
          { expectedRevision: '0', patch: { timeZone: 'Europe/Moscow' } },
        ]);
      await zone.click();
      await expect(filter).toHaveValue('');
      await filter.press('ArrowDown');
      await page.keyboard.press('Space');
      await expect(zone).toHaveAccessibleName('Time zone: Auto');
      await zone.click();
      await filter.press('ArrowUp');
      await expect(page.getByRole('menuitemradio').last()).toBeFocused();
      await page.keyboard.press('m');
      await expect(filter).toBeFocused();
      await expect(filter).toHaveValue('m');
      const menuBounds = await page
        .getByRole('menu', { name: /^Time zone:/ })
        .boundingBox();
      expect(menuBounds).not.toBeNull();
      expect(
        2 < menuBounds.x ||
          2 > menuBounds.x + menuBounds.width ||
          2 < menuBounds.y ||
          2 > menuBounds.y + menuBounds.height,
      ).toBe(true);
      const profileUrl = page.url();
      await page.mouse.click(2, 2);
      await expect(filter).toHaveCount(0);
      expect(page.url()).toBe(profileUrl);
      for (const [id, label] of [
        ['sage', 'Sage'],
        ['lavender', 'Lavender'],
      ]) {
        await palette.click();
        await page
          .getByRole('menuitemradio', { name: label, exact: true })
          .click();
        await page.getByRole('button', { name: 'Save', exact: true }).click();
        await expect(page.locator('html')).toHaveAttribute('data-palette', id);
        const selected = page.locator(
          `.choice-trigger .palette-swatch[data-palette="${id}"]`,
        );
        expect(
          await selected.evaluate((element) =>
            getComputedStyle(element).getPropertyValue('--bg').trim(),
          ),
        ).toBe(
          await page
            .locator('html')
            .evaluate((element) =>
              getComputedStyle(element).getPropertyValue('--bg').trim(),
            ),
        );
      }
      await page.reload();
      await expect(page.locator('html')).toHaveAttribute(
        'data-palette',
        'lavender',
      );
      await expect(
        page.getByRole('button', { name: 'Time zone: Auto', exact: true }),
      ).toBeVisible();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      ).toBe(true);
      expect(mock.errors).toEqual([]);
    });
  }
}

for (const palette of [
  'default',
  'porcelain',
  'saffron',
  'rosewood',
  'sage',
  'lavender',
]) {
  for (const theme of ['light', 'dark']) {
    for (const width of [1440, 390]) {
      test(`profile palette ${palette}/${theme}/${width}`, async ({
        page,
      }, testInfo) => {
        await page.setViewportSize({ width, height: 900 });
        const mock = await fixture(page, { palette, theme });
        await page.goto('/profile');
        await expect(page.locator('html')).toHaveAttribute(
          'data-palette',
          palette,
        );
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await expect(
          page.getByRole('heading', { name: 'Personal settings' }),
        ).toBeVisible();
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth + 1,
          ),
        ).toBe(true);
        await page.screenshot({
          path: testInfo.outputPath(`profile-${palette}-${theme}-${width}.png`),
          fullPage: true,
        });
        expect(mock.errors).toEqual([]);
      });
    }
  }
}
