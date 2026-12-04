import { test, expect } from '@playwright/test';
import { aiFixture, aiBoard } from './r16-ai-summary-fixture';

test.use({ trace: 'off' });
const summary = (dialog) =>
  dialog.locator('.board-capacity-form .capacity-top p');
const refresh = (dialog) =>
  dialog.locator('.board-capacity-form .capacity-top button');
async function expectCompactCapacity(dialog, { ru, touch }) {
  const button = refresh(dialog);
  await expect(button).toHaveAccessibleName(ru ? 'Обновить' : 'Refresh');
  await expect(button.locator('.lucide-refresh-cw')).toBeVisible();
  const label = button.locator('.capacity-refresh-label');
  if (touch) {
    await expect(label).toBeHidden();
    const text = await summary(dialog).boundingBox();
    const box = await button.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(text.x + text.width);
    expect(
      Math.abs(text.y + text.height / 2 - (box.y + box.height / 2)),
    ).toBeLessThan(1);
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  } else {
    await expect(label).toBeVisible();
  }
  await expect(dialog.locator('.board-capacity-form > p.hint')).toHaveCount(0);
}
async function formsFixture(page, options) {
  const mock = await aiFixture(page, {
    ...options,
    continuation: true,
    phase: 'closed',
    enabled: false,
  });
  let free = 6,
    failed = false,
    hold = false,
    release,
    sequence = 0;
  const reads = [];
  await page.route('**/api/boards/trash?*', (route) =>
    route.fulfill({
      json: { items: [], pagination: { total: 0, page: 1, pages: 1 } },
    }),
  );
  await page.route(/\/api\/boards\/my(?:\?|$)/, async (route) => {
    reads.push(route.request().url());
    if (hold) {
      hold = false;
      await new Promise((resolve) => {
        release = resolve;
      });
    }
    if (failed)
      return route.fulfill({ status: 503, json: { code: 'SERVER_ERROR' } });
    return route.fulfill({
      json: {
        columns: [
          {
            id: 'all',
            style: {},
            boards: [
              {
                id: aiBoard,
                name: 'Synthetic forms board',
                phase: 'closed',
                role: 'owner',
                board_type: 'public',
                isGuest: false,
                members_count: '1',
                cards_count: 0,
                created_at: '2026-11-29T00:00:00Z',
                actionItemsTotal: 0,
                actionItemsDone: 0,
                actionItemsOpen: 0,
                continuation: { canContinue: true },
              },
            ],
            pagination: { total: 1, page: 1, pages: 1 },
          },
        ],
        capacity: {
          used: 8 - free,
          max: 8,
          free,
          perBoardMax: 20,
          asOf: Date.now() + ++sequence,
        },
        seriesOptions: [],
      },
    });
  });
  await page.route('**/api/boards/*/continuation', (route) =>
    route.fulfill({
      json: {
        boardId: aiBoard,
        lifecycleGeneration: '0',
        series: { id: aiBoard, name: 'Synthetic series' },
        continuation: { canContinue: true, version: '1', mode: 'next' },
        seed: {
          anonymous: true,
          columns: [
            { name: 'Seed A', color: 'green' },
            { name: 'Seed B', color: 'red' },
          ],
        },
      },
    }),
  );
  return {
    mock,
    reads,
    setFree(value) {
      free = value;
    },
    setFailed(value) {
      failed = value;
    },
    holdNext() {
      hold = true;
    },
    held: () => Boolean(release),
    release() {
      release?.();
      release = null;
    },
  };
}
async function hintProof(page, dialog, trigger, touch, control) {
  const checked = control ? await control.isChecked() : null;
  if (touch) await trigger.tap();
  else await trigger.focus();
  const id = await trigger.getAttribute('aria-controls');
  const tooltip = page.locator(`[id="${id}"]`);
  await expect(tooltip).toBeVisible();
  expect(
    await tooltip.evaluate((node) => {
      const box = node.getBoundingClientRect(),
        hit = document.elementFromPoint(
          box.x + box.width / 2,
          box.y + box.height / 2,
        );
      return Boolean(
        node.closest('dialog[open]') && (hit === node || node.contains(hit)),
      );
    }),
  ).toBe(true);
  await expect(trigger).not.toHaveAttribute('title');
  if (control) expect(await control.isChecked()).toBe(checked);
  await page.keyboard.press('Escape');
  await expect(tooltip).toBeHidden();
  await expect(dialog).toBeVisible();
  await expect(page.locator('.confirmation-dialog')).toHaveCount(0);
  if (touch) await trigger.tap();
  else await trigger.click();
  await expect(tooltip).toBeVisible();
  await dialog.locator('.modal-header h2').click();
  await expect(tooltip).toBeHidden();
  if (control) expect(await control.isChecked()).toBe(checked);
}
async function allHints(page, dialog, touch) {
  const options = dialog.locator('.visibility-options');
  await expect(options).toHaveCount(2);
  for (let index = 0; index < 2; index++) {
    const control = options.nth(index).getByRole('switch'),
      checked = await control.isChecked();
    await hintProof(
      page,
      dialog,
      options.nth(index).locator('.hint-tooltip-trigger'),
      touch,
      options.nth(index).getByRole('switch'),
    );
    await control.click();
    expect(await control.isChecked()).toBe(!checked);
    await control.click();
    expect(await control.isChecked()).toBe(checked);
  }
  await hintProof(
    page,
    dialog,
    dialog.locator('.form-label-with-hint .hint-tooltip-trigger'),
    touch,
  );
  await expect(dialog.locator('.visibility-options > p')).toHaveCount(0);
  await expect(dialog.locator('[role="tooltip"]')).toHaveCount(3);
  expect(
    await dialog
      .locator('[role="tooltip"]')
      .evaluateAll((nodes) => new Set(nodes.map((node) => node.id)).size),
  ).toBe(3);
}
for (const sample of [
  { language: 'en', theme: 'light', width: 1440 },
  { language: 'ru', theme: 'dark', width: 390 },
]) {
  test.describe(`FormsUX ${sample.language}/${sample.theme}/${sample.width}`, () => {
    const ru = sample.language === 'ru',
      touch = sample.width < 600;
    const count = (free, max = 8) =>
      ru
        ? `Свободно слотов: ${free} из ${max}`
        : `Free slots: ${free} of ${max}`;
    test.use({
      viewport: { width: sample.width, height: 1000 },
      hasTouch: touch,
    });
    test('create compact counts stay stable through stale/loading/error; hints are top-layer and do not toggle switches', async ({
      page,
    }) => {
      await page.clock.install();
      const fixture = await formsFixture(page, {
        ...sample,
        registered: false,
      });
      await page.goto('/myboards');
      await expect(page.locator('.board-tile')).toBeVisible();
      await page
        .getByRole('button', {
          name: ru ? 'Новая доска' : 'New board',
          exact: true,
        })
        .click();
      const dialog = page
        .locator('dialog')
        .filter({ has: page.locator('input[autocomplete="new-password"]') });
      const create = dialog.getByRole('button', {
        name: ru ? 'Создать' : 'Create',
        exact: true,
      });
      await expect(create).toBeVisible();
      await expect(create.locator('svg')).toHaveCount(0);
      await expect(summary(dialog)).toHaveText(count(6));
      await expect(refresh(dialog)).toHaveClass(/button secondary/);
      await expectCompactCapacity(dialog, { ru, touch });
      await expect(dialog.locator('.capacity-details')).toHaveCount(0);
      await expect(dialog).toContainText(
        ru
          ? 'Гостевая доска будет удалена'
          : 'This guest board will be deleted',
      );
      await page.clock.fastForward(16_000);
      await expect(summary(dialog)).toHaveText(count(6));
      const refreshWidth = (await refresh(dialog).boundingBox()).width;
      fixture.holdNext();
      fixture.setFree(4);
      await refresh(dialog).click();
      await expect.poll(fixture.held).toBe(true);
      await expect(refresh(dialog)).toBeDisabled();
      await expect(refresh(dialog)).toHaveAccessibleName(
        ru ? 'Обновить' : 'Refresh',
      );
      expect((await refresh(dialog).boundingBox()).width).toBe(refreshWidth);
      await expect(summary(dialog)).toHaveText(count(6));
      fixture.release();
      await expect(summary(dialog)).toHaveText(count(4));
      fixture.setFree(0);
      await refresh(dialog).click();
      await expect(summary(dialog)).toHaveText(count(0));
      await expectCompactCapacity(dialog, { ru, touch });
      fixture.setFailed(true);
      await refresh(dialog).click();
      await expect(refresh(dialog)).toBeEnabled();
      await expect(summary(dialog)).toHaveText(count(0));
      await expect(dialog.locator('.board-capacity-form')).toContainText(
        ru
          ? 'Не удалось обновить доступность'
          : 'Could not refresh availability',
      );
      await allHints(page, dialog, touch);
      if (touch) {
        await page.setViewportSize({ width: 320, height: 1000 });
        const box = await refresh(dialog).boundingBox();
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(320);
        expect(
          await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
        ).toBe(true);
      }
      await dialog.screenshot({
        path: test.info().outputPath('create-compact-hints.png'),
      });
      await dialog.locator('.modal-header button').click();
      await expect(page.locator('.confirmation-dialog')).toHaveCount(0);
      const capacityHint = page
        .locator('.board-capacity-inline')
        .getByRole('button', {
          name: ru ? 'Как это считается' : 'How this is counted',
        });
      if (touch) await capacityHint.tap();
      else await capacityHint.click();
      const capacityTooltip = page.getByRole('tooltip');
      await expect(capacityTooltip).toBeVisible();
      await page.locator('.myboards-title-row h1').click();
      await expect(capacityTooltip).toBeHidden();
      expect(fixture.mock.errors).toEqual([]);
    });
    test('continue shares MyBoards capacity; standalone Board uses advisory existing read and keeps hints in its Modal', async ({
      page,
    }) => {
      const fixture = await formsFixture(page, sample);
      await page.goto('/myboards');
      await expect(page.locator('.board-tile')).toBeVisible();
      const before = fixture.reads.length;
      await page
        .locator('.tile-actions')
        .getByRole('button', { name: ru ? 'Действия' : 'Actions', exact: true })
        .click();
      await page
        .getByRole('menuitem', {
          name: ru ? 'Продолжить серию' : 'Continue series',
          exact: true,
        })
        .click();
      const dialog = page.locator('dialog.continue-retro-dialog');
      await expect(dialog.locator('.column-input input').first()).toHaveValue(
        'Seed A',
      );
      await expect(summary(dialog)).toHaveText(count(6));
      expect(fixture.reads.length).toBe(before);
      const create = dialog.getByRole('button', {
        name: ru ? 'Создать' : 'Create',
        exact: true,
      });
      await expect(create).toBeVisible();
      await expect(create.locator('svg')).toHaveCount(0);
      await expect(refresh(dialog)).toHaveClass(/button secondary/);
      await expectCompactCapacity(dialog, { ru, touch });
      await expect(dialog.locator('.capacity-details')).toHaveCount(0);
      fixture.setFree(3);
      await refresh(dialog).click();
      await expect(summary(dialog)).toHaveText(count(3));
      expect(fixture.reads.length).toBe(before + 1);
      await allHints(page, dialog, touch);
      await dialog.locator('.modal-header button').click();
      await expect(dialog).toHaveCount(0);
      fixture.setFailed(true);
      await page.goto(`/board/${aiBoard}`);
      const controls = page.locator('.controls-toggle');
      await expect(controls).toBeVisible();
      if ((await controls.getAttribute('aria-expanded')) !== 'true')
        await controls.click();
      const joins = fixture.mock.commands.filter(
        (packet) => packet.event === 'board:join',
      ).length;
      const beforeLocal = fixture.reads.length;
      await page
        .locator('#board-controls')
        .getByRole('button', {
          name: ru ? 'Продолжить серию' : 'Continue series',
          exact: true,
        })
        .click();
      await expect(dialog.locator('.column-input input').first()).toHaveValue(
        'Seed A',
      );
      await expect(summary(dialog)).toHaveText(count('--', '--'));
      await expect(dialog.locator('.board-capacity-form')).toContainText(
        ru
          ? 'Не удалось обновить доступность'
          : 'Could not refresh availability',
      );
      expect(fixture.reads.length).toBe(beforeLocal + 1);
      expect(new URL(fixture.reads.at(-1)).search).toBe('?view=all&page=1');
      await dialog.locator('input[autofocus]').fill('Capacity is advisory');
      await expect(dialog.locator('button.primary')).toBeEnabled();
      fixture.setFailed(false);
      fixture.setFree(2);
      await refresh(dialog).click();
      await expect(summary(dialog)).toHaveText(count(2));
      await allHints(page, dialog, touch);
      expect(
        fixture.mock.commands.filter((packet) => packet.event === 'board:join')
          .length,
      ).toBe(joins);
      if (touch) {
        await page.setViewportSize({ width: 320, height: 1000 });
        await expectCompactCapacity(dialog, { ru, touch });
        const box = await refresh(dialog).boundingBox();
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(320);
        expect(
          await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth),
        ).toBe(true);
      }
      await dialog.screenshot({
        path: test.info().outputPath('continue-capacity-hints.png'),
      });
      await dialog.locator('.modal-header button').click();
      await expect(page.locator('.confirmation-dialog')).toBeVisible();
      await expect(
        page.locator('.confirmation-dialog .modal-header button'),
      ).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(dialog.locator('input[autofocus]')).toHaveValue(
        'Capacity is advisory',
      );
      await dialog.locator('.modal-header button').click();
      await page
        .locator('.confirmation-dialog')
        .getByRole('button', {
          name: ru ? 'Не сохранять' : 'Discard changes',
          exact: true,
        })
        .click();
      await expect(dialog).toHaveCount(0);
      const sidebarHint = page.locator(
        '.control-section.visibility-options .hint-tooltip-trigger',
      );
      await sidebarHint.focus();
      const id = await sidebarHint.getAttribute('aria-controls');
      const tooltip = page.locator(`[id="${id}"]`);
      await expect(tooltip).toBeVisible();
      expect(
        await tooltip.evaluate((node) => node.parentElement === document.body),
      ).toBe(true);
      await page.keyboard.press('Escape');
      await expect(tooltip).toBeHidden();
      const sidebar = page.locator('.control-section.visibility-options');
      const heading = await sidebar
        .getByRole('heading', { level: 3 })
        .boundingBox();
      const first = await sidebar
          .locator('.visibility-setting label')
          .nth(0)
          .boundingBox(),
        second = await sidebar
          .locator('.visibility-setting label')
          .nth(1)
          .boundingBox();
      expect(first.y).toBeGreaterThanOrEqual(heading.y + heading.height);
      expect(second.y).toBeGreaterThanOrEqual(first.y + first.height);
      expect(fixture.mock.errors).toEqual([]);
    });
  });
}
