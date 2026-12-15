import { test, expect } from '@playwright/test';
import { aiFixture, openAiBoard, openAiViewer } from './r16-ai-summary-fixture';
import { PALETTE_PRESETS } from '../../src/lib/palettes';

test.use({ trace: 'off' });
for (const width of [1440, 390, 320])
  test(`AI confirmation palette and theme matrix at ${width}`, async ({
    browser,
  }) => {
    test.setTimeout(240000);
    for (const palette of PALETTE_PRESETS.map((value) => value.value))
      for (const theme of ['light', 'dark']) {
        const language = theme === 'light' ? 'ru' : 'en';
        const markdown = palette === 'default';
        const context = await browser.newContext({
          baseURL: test.info().project.use.baseURL,
          viewport: { width, height: 1000 },
          hasTouch: width < 600,
        });
        try {
          const page = await context.newPage();
          const mock = await aiFixture(page, {
            palette,
            theme,
            language,
            markdown,
            override: {
              provider: 'openai-compatible',
              model: 'model-with-long-name-for-responsive-layout-fixture',
              baseUrl: 'https://configured.example/v1',
              authMode: 'none',
            },
          });
          await openAiBoard(page);
          await expect(page.locator('html')).toHaveAttribute(
            'data-palette',
            palette,
          );
          await expect(page.locator('html')).toHaveAttribute(
            'data-theme',
            theme,
          );
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
          ).toBe(true);
          if (palette === 'default')
            await page.screenshot({
              path: test
                .info()
                .outputPath(
                  `board-${width}-${palette}-${theme}-${language}.png`,
                ),
              animations: 'disabled',
            });
          await openAiViewer(page);
          const text = page.locator(
            markdown ? '.ai-summary-document' : '.ai-summary-text',
          );
          await expect(text).toHaveCSS('font-size', '15px');
          const [metadataBox, textBox] = await Promise.all([
            page.locator('.ai-saved-metadata').boundingBox(),
            text.boundingBox(),
          ]);
          expect(textBox.x).toBeCloseTo(metadataBox.x, 0);
          if (palette === 'default')
            await page.screenshot({
              path: test
                .info()
                .outputPath(
                  `result-${width}-${palette}-${theme}-${language}.png`,
                ),
              animations: 'disabled',
            });
          await page
            .locator('.ai-summary-dialog')
            .getByRole('button', {
              name: language === 'ru' ? 'Создать заново' : 'Create again',
              exact: true,
            })
            .click();
          await expect(page.locator('.ai-summary-dialog')).toContainText(
            'https://configured.example/v1',
          );
          expect(
            await page
              .locator('.ai-summary-dialog')
              .evaluate((node) => node.scrollWidth <= node.clientWidth),
          ).toBe(true);
          const confirm = page
            .locator('.ai-summary-dialog')
            .getByRole('button', {
              name:
                language === 'ru'
                  ? 'Передать данные и создать'
                  : 'Send data and create',
              exact: true,
            });
          await expect(confirm).toBeEnabled();
          const back = page.locator('.ai-consent-dialog').getByRole('button', {
            name: language === 'ru' ? 'Отмена' : 'Cancel',
            exact: true,
          });
          await expect(back).toHaveCSS('white-space', 'nowrap');
          const [backBox, confirmBox] = await Promise.all([
            back.boundingBox(),
            confirm.boundingBox(),
          ]);
          expect(backBox.y).toBeCloseTo(confirmBox.y, 0);
          expect(backBox.height).toBeCloseTo(confirmBox.height, 0);
          await page.screenshot({
            path: test
              .info()
              .outputPath(
                `consent-${width}-${palette}-${theme}-${language}.png`,
              ),
            animations: 'disabled',
          });
          await confirm.focus();
          await expect(confirm).toBeFocused();
          if (palette === 'default' && width < 760)
            await page.screenshot({
              path: test
                .info()
                .outputPath(
                  `consent-actions-${width}-${palette}-${theme}-${language}.png`,
                ),
              animations: 'disabled',
            });
          await page.keyboard.press('Escape');
          await expect(page.locator('.ai-summary-dialog')).toHaveCount(0);
          expect(mock.mutations).toHaveLength(0);
          if (width === 390) {
            await page.goto('/profile');
            await page
              .getByRole('tab', {
                name: language === 'ru' ? 'ИИ-функции' : 'AI-features',
                exact: true,
              })
              .click();
            const connectionForm = page.locator(
              '.ai-settings-form:not(.ai-model-form)',
            );
            await expect(connectionForm).toBeVisible();
            await expect(page.locator('.ai-model-form')).toBeVisible();
            const source = connectionForm.locator('.choice-trigger').first();
            await source.scrollIntoViewIfNeeded();
            await source.focus();
            // Settle the scroll generated by test navigation before opening:
            // the shared Dropdown intentionally dismisses on ancestor scroll.
            await page.evaluate(
              () =>
                new Promise((resolve) =>
                  requestAnimationFrame(() => requestAnimationFrame(resolve)),
                ),
            );
            await expect(source).toBeFocused();
            await page.keyboard.press('ArrowDown');
            await expect(page.getByRole('menu')).toBeVisible();
            await page.keyboard.press('Escape');
            await expect(source).toBeFocused();
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth <= innerWidth,
              ),
            ).toBe(true);
            await page.screenshot({
              path: test
                .info()
                .outputPath(
                  `profile-${width}-${palette}-${theme}-${language}.png`,
                ),
              fullPage: true,
              animations: 'disabled',
            });
          }
          expect(mock.errors).toEqual([]);
        } finally {
          await context.close();
        }
      }
  });
