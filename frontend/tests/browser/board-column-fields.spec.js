import { expect, test } from '@playwright/test';
import en from '../../../src/i18n/lang/en.json';
import ruMessages from '../../../src/i18n/lang/ru.json';
import { aiBoard, aiFixture } from './r16-ai-summary-fixture';

const palettes = [
  'default',
  'porcelain',
  'saffron',
  'rosewood',
  'sage',
  'lavender',
];
const colors = ['blue', 'coral', 'violet', 'mint', 'amber', 'cyan', 'slate'];
for (const [index, width] of [1440, 430, 390, 360, 320].entries()) {
  for (const [languageIndex, language] of ['ru', 'en'].entries()) {
    const ru = language === 'ru';
    const theme = (index + languageIndex) % 2 ? 'dark' : 'light';
    const palette = palettes[(index * 2 + languageIndex) % palettes.length];
    test.describe(`column fields ${width} ${language} ${theme} ${palette}`, () => {
      test.use({ viewport: { width, height: 900 }, hasTouch: width < 600 });
      test('edit the visible columns, read every color and submit the same ordered rows in both forms', async ({
        page,
      }) => {
        await aiFixture(page, { language, theme, palette, continuation: true });
        await page.route('**/api/boards/*/continuation', (route) =>
          route.fulfill({
            json: {
              boardId: aiBoard,
              lifecycleGeneration: '0',
              series: { id: aiBoard, name: 'Series' },
              continuation: { canContinue: true, version: '1', mode: 'next' },
              seed: {
                columns: [
                  {
                    name: 'Suggestions for the next retrospective',
                    color: 'blue',
                  },
                  { name: 'Ideas', color: 'slate' },
                ],
              },
            },
          }),
        );
        async function verifyColors(dialog, surface) {
          const selector = dialog.locator('.column-color-select').first();
          const trigger = selector.locator('.choice-trigger');
          const label = trigger.locator('.choice-label');
          const swatch = trigger.locator('.color-swatch');
          const compact = width <= 600;
          if (compact) {
            const name = await dialog
              .locator('.column-input input')
              .first()
              .boundingBox();
            const box = await trigger.boundingBox();
            expect(box.width).toBeGreaterThanOrEqual(44);
            expect(box.height).toBeGreaterThanOrEqual(44);
            expect(box.height).toBe(name.height);
            expect(name.width).toBeGreaterThan(box.width * 2);
            if (width > 360) expect(box.y).toBeCloseTo(name.y, 0);
            else {
              const remove = await dialog
                .locator('.column-input .icon-button')
                .first()
                .boundingBox();
              expect(box.y).toBeGreaterThan(name.y + name.height);
              expect(box.y + box.height / 2).toBeCloseTo(
                remove.y + remove.height / 2,
                0,
              );
            }
            await expect(label).toBeHidden();
            await expect(swatch).toBeVisible();
            expect(
              (await swatch.boundingBox()).x - box.x,
            ).toBeGreaterThanOrEqual(8);
            await expect(trigger.locator('.lucide-chevron-down')).toBeVisible();
          }
          for (const color of colors) {
            await trigger.scrollIntoViewIfNeeded();
            if (width < 600) await trigger.tap();
            else await trigger.click();
            await expect(trigger).toHaveAttribute('aria-expanded', 'true');
            const option = page
              .getByRole('menuitemradio')
              .filter({ has: page.locator(`[data-color="${color}"]`) });
            const expected = (await option.innerText()).trim();
            expect((await option.boundingBox()).height).toBeGreaterThanOrEqual(
              40,
            );
            await expect(
              option.getByText(expected, { exact: true }),
            ).toBeVisible();
            await option.click();
            await expect(label).toHaveText(expected);
            await expect(trigger).toHaveAccessibleName(
              `${ru ? 'Цвет колонки' : 'Column color'} 1: ${expected}`,
            );
            await expect(swatch).toHaveAttribute('data-color', color);
            expect(
              await dialog.evaluate(
                (node) => node.scrollWidth - node.clientWidth,
              ),
              color,
            ).toBe(0);
            if (!compact) {
              expect(
                await label.evaluate(
                  (node) => node.scrollWidth <= node.clientWidth + 1,
                ),
                color,
              ).toBe(true);
            }
            if (color === 'coral')
              await page.screenshot({
                path: test.info().outputPath(surface + '.png'),
              });
          }
        }
        await page.goto('/myboards');
        await page
          .getByRole('button', {
            name: ru ? 'Новая доска' : 'New board',
            exact: true,
          })
          .click();
        let dialog = page.locator('dialog[open]');
        const templates = (ru ? ruMessages : en).pages.myboards.templates;
        const rows = dialog.locator('.column-input');
        const names = rows.getByRole('textbox');
        const add = dialog.getByRole('button', {
          name: ru ? 'Добавить колонку' : 'Add a column',
          exact: true,
        });
        const remove = rows.locator('.icon-button');
        const values = () =>
          names.evaluateAll((inputs) => inputs.map((input) => input.value));
        const swatches = () =>
          rows
            .locator('.choice-trigger .color-swatch')
            .evaluateAll((nodes) => nodes.map((node) => node.dataset.color));
        const boardName = dialog.locator('input[autofocus]');
        await expect(rows).toHaveCount(3);
        expect(await values()).toEqual(templates.classic_scrum.columns);
        expect(await swatches()).toEqual(['blue', 'coral', 'violet']);
        await expect(rows.getByRole('checkbox')).toHaveCount(0);
        await verifyColors(dialog, 'create');
        const selector = dialog.getByRole('button', {
          name: ru ? /^Шаблон ретро: / : /^Retro template: /,
        });
        await selector.click();
        await page
          .getByRole('menuitemradio', {
            name: templates.four_ls.title,
            exact: true,
          })
          .click();
        await expect(rows).toHaveCount(4);
        expect(await values()).toEqual(templates.four_ls.columns);
        expect(await swatches()).toEqual(['blue', 'coral', 'violet', 'cyan']);
        await add.focus();
        await page.keyboard.press('Enter');
        await expect(names.last()).toBeFocused();
        await expect(names.last()).toHaveValue('');
        await expect(add).toHaveCount(0);
        expect(await swatches()).toEqual([
          'blue',
          'coral',
          'violet',
          'cyan',
          'amber',
        ]);
        await boardName.fill('Synthetic retro');
        await dialog.locator('button[type=submit]').click();
        await expect(names.last()).toBeFocused();
        await expect(names.last()).toHaveAttribute('aria-invalid', 'true');
        const longName = (ru ? 'Длинный заголовок ' : 'Long column name ')
          .repeat(7)
          .slice(0, 100);
        await names.last().fill(longName);
        await expect(names.last()).toHaveValue(longName);
        await remove.nth(1).click();
        await expect(names.nth(1)).toBeFocused();
        await remove.nth(1).click();
        await remove.nth(1).click();
        expect(await values()).toEqual([
          templates.four_ls.columns[0],
          longName,
        ]);
        await expect(remove.first()).toBeDisabled();
        await expect(remove.last()).toBeDisabled();
        await page.route('**/api/boards', (route) =>
          route.fulfill({ status: 400, json: { code: 'BOARD_EMPTY_NAME' } }),
        );
        const createRequest = page.waitForRequest(
          (req) => req.method() === 'POST' && req.url().endsWith('/api/boards'),
        );
        await dialog.locator('button[type=submit]').click();
        expect((await createRequest).postDataJSON()).toMatchObject({
          columns: ['0', '1'],
          column_names: [templates.four_ls.columns[0], longName],
          column_colors: ['blue', 'amber'],
        });
        await page.goto('/myboards');
        await page
          .locator('.tile-actions')
          .getByRole('button', {
            name: ru ? 'Действия' : 'Actions',
            exact: true,
          })
          .click();
        await page
          .getByRole('menuitem', {
            name: ru ? 'Продолжить серию' : 'Continue series',
            exact: true,
          })
          .click();
        dialog = page.locator('dialog.continue-retro-dialog');
        const inherited = dialog.locator('.column-input');
        await expect(inherited).toHaveCount(2);
        await expect(inherited.first().getByRole('textbox')).toHaveValue(
          'Suggestions for the next retrospective',
        );
        await expect(inherited.last().locator('.color-swatch')).toHaveAttribute(
          'data-color',
          'slate',
        );
        await expect(inherited.first().locator('.icon-button')).toBeDisabled();
        await verifyColors(dialog, 'continue');
        await dialog
          .getByRole('button', {
            name: ru ? 'Добавить колонку' : 'Add a column',
            exact: true,
          })
          .click();
        await expect(inherited.last().getByRole('textbox')).toBeFocused();
        await inherited.last().getByRole('textbox').fill('Follow up');
        await inherited.first().locator('.icon-button').click();
        await dialog.locator('input[autofocus]').fill('Next meeting');
        await page.route('**/api/boards/*/continue', (route) =>
          route.fulfill({ status: 400, json: { code: 'BOARD_EMPTY_NAME' } }),
        );
        const continuationRequest = page.waitForRequest(
          (req) => req.method() === 'POST' && req.url().endsWith('/continue'),
        );
        await dialog.locator('.modal-actions .primary').click();
        expect((await continuationRequest).postDataJSON()).toMatchObject({
          board: {
            columns: [
              { name: 'Ideas', color: 'slate' },
              { name: 'Follow up', color: 'violet' },
            ],
          },
        });
      });
    });
  }
}
