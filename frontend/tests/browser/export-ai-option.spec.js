import { test, expect } from '@playwright/test';
import { aiFixture, aiBoard } from './r16-ai-summary-fixture';

test.use({ trace: 'off' });
for (const sample of [
  {
    language: 'en',
    theme: 'light',
    width: 1440,
    context: 'board',
    anonymous: false,
  },
  {
    language: 'ru',
    theme: 'dark',
    width: 390,
    context: 'myboards',
    anonymous: true,
  },
]) {
  test(`AI export choice ${sample.context}/${sample.language}/${sample.theme}/${sample.width}`, async ({
    page,
  }) => {
    const ru = sample.language === 'ru';
    const mock = await aiFixture(page, { ...sample, phase: 'closed' });
    await page.setViewportSize({ width: sample.width, height: 1000 });
    let mode = 'complete';
    const writes = [];
    await page.route('**/api/boards/trash?*', (route) =>
      route.fulfill({
        json: { items: [], pagination: { total: 0, page: 1, pages: 1 } },
      }),
    );
    if (sample.context === 'myboards')
      await page.route(/\/api\/boards\/my(?:\?|$)/, (route) =>
        route.fulfill({
          json: {
            columns: [
              {
                id: 'all',
                style: {},
                boards: [
                  {
                    id: aiBoard,
                    name: 'Synthetic anonymous export',
                    phase: 'closed',
                    anonymous: true,
                    role: 'owner',
                    board_type: 'public',
                    isGuest: false,
                    members_count: '1',
                    cards_count: 1,
                    actionItemsTotal: 0,
                    created_at: '2026-11-29T00:00:00Z',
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
          },
        }),
      );
    await page.route('**/api/boards/*/export/status', (route) =>
      route.fulfill({
        json: {
          canExport: true,
          closed: true,
          authorsAllowed: !sample.anonymous,
          formats: ['pdf', 'markdown'],
          aiSummary: {
            savedResultState: mode === 'absent' ? null : mode,
            included: mode === 'complete',
          },
        },
      }),
    );
    await page.route(`**/api/boards/${aiBoard}/export`, (route) => {
      const body = route.request().postDataJSON();
      writes.push(body);
      return route.fulfill({
        contentType:
          body.format === 'pdf' ? 'application/pdf' : 'text/markdown',
        headers: {
          'Content-Disposition': `attachment; filename="option.${body.format === 'pdf' ? 'pdf' : 'md'}"`,
        },
        body:
          body.format === 'pdf'
            ? '%PDF-1.4\nSynthetic export fixture\n%%EOF'
            : '# Synthetic export fixture',
      });
    });
    await page.goto(
      sample.context === 'board' ? `/board/${aiBoard}` : '/myboards',
    );
    const trigger = page
      .locator('.export-control [aria-haspopup="menu"]')
      .first();
    const menu = page.getByRole('menu', {
      name: ru ? 'Экспорт' : 'Export',
      exact: true,
    });
    const choice = () =>
      menu.getByRole('menuitemcheckbox', {
        name: ru ? 'Включать ИИ-сводку' : 'Include AI summary',
        exact: true,
      });
    async function open() {
      await expect(trigger).toBeEnabled();
      await trigger.click();
      await expect(
        menu.getByRole('menuitem', { name: 'Markdown', exact: true }),
      ).toBeVisible();
      const gaps = await menu.evaluate((element) => {
        const buttons = [...element.children].filter(
          (child) => child.tagName === 'BUTTON',
        );
        return buttons
          .slice(1)
          .flatMap((button, index) =>
            button.previousElementSibling === buttons[index]
              ? [
                  button.getBoundingClientRect().top -
                    buttons[index].getBoundingClientRect().bottom,
                ]
              : [],
          );
      });
      expect(gaps.length).toBeGreaterThan(0);
      for (const gap of gaps) expect(gap).toBeCloseTo(2, 1);
      if (!writes.length)
        await page.screenshot({
          path: test.info().outputPath('dropdown-spacing.png'),
        });
    }
    async function download(format, expected) {
      const pending = page.waitForEvent('download');
      await menu
        .getByRole('menuitem', {
          name: format === 'pdf' ? 'PDF' : 'Markdown',
          exact: true,
        })
        .click();
      const value = await pending;
      expect(value.suggestedFilename()).toBe(
        format === 'pdf' ? 'option.pdf' : 'option.md',
      );
      expect(writes.at(-1)).toMatchObject({
        format,
        includeAiSummary: expected,
        locale: sample.language,
      });
      expect(typeof writes.at(-1).includeAiSummary).toBe('boolean');
    }
    for (const format of ['pdf', 'markdown']) {
      await open();
      await expect(choice()).toHaveAttribute('aria-checked', 'true');
      await expect(menu.locator('.ai-export-hint')).toHaveCount(0);
      await expect(menu.getByRole('separator')).toHaveCount(1);
      await expect(
        menu.getByRole('menuitemcheckbox', {
          name: ru ? 'Включать авторов' : 'Include authors',
          exact: true,
        }),
      ).toHaveCount(sample.anonymous ? 0 : 1);
      await download(format, true);
    }
    await open();
    await choice().focus();
    await page.keyboard.press('Enter');
    await expect(choice()).toHaveAttribute('aria-checked', 'false');
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    for (const format of ['markdown', 'pdf']) {
      await open();
      await expect(choice()).toHaveAttribute('aria-checked', 'false');
      await download(format, false);
    }
    await open();
    await choice().click();
    await expect(choice()).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Escape');
    for (const state of ['stale', 'absent']) {
      mode = state;
      await open();
      await expect(choice()).toHaveCount(0);
      await expect(menu.locator('.ai-export-hint')).toHaveCount(
        state === 'stale' ? 1 : 0,
      );
      await expect(menu.getByRole('separator')).toHaveCount(
        sample.anonymous ? 0 : 1,
      );
      await download(state === 'stale' ? 'pdf' : 'markdown', false);
    }
    mode = 'complete';
    await open();
    await expect(choice()).toHaveAttribute('aria-checked', 'true');
    const box = await menu.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(sample.width);
    await menu.screenshot({
      path: test.info().outputPath('export-ai-checkbox.png'),
    });
    await page.keyboard.press('Escape');
    expect(mock.mutations).toEqual([]);
    expect(mock.previews).toEqual([]);
    expect(mock.errors).toEqual([]);
    expect(writes).toHaveLength(6);
    if (sample.anonymous)
      expect(writes.every((write) => write.includeAuthors === false)).toBe(
        true,
      );
  });
}
