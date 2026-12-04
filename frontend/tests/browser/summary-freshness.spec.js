import { test, expect } from '@playwright/test';
import {
  freshnessFixture,
  openFreshnessViewer,
} from './summary-freshness-fixture';

const dialog = (page) => page.locator('.ai-summary-dialog');
const editor = (page) =>
  page.getByRole('textbox', {
    name: /Editable summary|Редактируемая сводка/,
    exact: true,
  });
const edit = (page) =>
  page.getByRole('button', { name: /^Edit summary$|^Редактировать ИИ-сводку$/ });
const save = (page) => page.getByRole('button', { name: /^Save$|^Сохранить$/ });
const confirm = (page) => page.locator('.ai-confirm-freshness');
test('unchanged stale editor Save confirms freshness without creating an edited marker', async ({
  page,
}) => {
  const mock = await freshnessFixture(page);
  await openFreshnessViewer(page);
  await edit(page).click();
  await expect(save(page)).toBeEnabled();
  await save(page).click();
  await expect(editor(page)).toHaveCount(0);
  await expect(confirm(page)).toHaveCount(0);
  await expect(dialog(page).locator('.ai-edited-badge')).toHaveCount(0);
  expect(mock.writes).toHaveLength(1);
  expect(mock.writes[0].action).toBe('edit');
  expect(mock.writes[0].body.sourceText).toBe('Original saved summary');
  await edit(page).click();
  await expect(save(page)).toBeDisabled();
  expect(mock.fixture.previews).toHaveLength(0);
  expect(mock.fixture.mutations).toHaveLength(0);
});
async function refresh(page) {
  const response = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.endsWith('/ai-summary') &&
      response.request().method() === 'GET',
  );
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await response;
}
async function bounds(page) {
  const size = await dialog(page).evaluate((node) => ({
    width: node.scrollWidth - node.clientWidth,
    bottom: node.getBoundingClientRect().bottom,
  }));
  expect(size.width).toBe(0);
  expect(size.bottom).toBeLessThanOrEqual(page.viewportSize().height);
}
for (const [width, language, theme] of [
  [1440, 'en', 'light'],
  [390, 'ru', 'dark'],
]) {
  test(`manual save, explicit confirmation, later changes and original restore ${language}/${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const mock = await freshnessFixture(page, { language, theme });
    await openFreshnessViewer(page, language);
    await edit(page).click();
    await expect(dialog(page)).toContainText(
      language === 'ru'
        ? 'Сохранение подтверждает актуальность сводки'
        : 'Saving confirms that the summary is up to date',
    );
    await editor(page).fill('Reviewed manual summary');
    await save(page).click();
    await expect(editor(page)).toHaveCount(0);
    await expect(dialog(page).locator('.ai-edited-badge')).toBeVisible();
    await expect(confirm(page)).toHaveCount(0);
    expect(mock.writes[0].body.expectedSourceDigest).toBe('a'.repeat(64));
    mock.changeBoard();
    await refresh(page);
    await expect(confirm(page)).toBeVisible();
    // A new digest is accepted only through this deliberate rebind after conflict.
    await confirm(page).click();
    await expect(dialog(page)).toContainText(
      language === 'ru' ? 'Данные доски изменились' : 'Board data changed',
    );
    await page
      .getByRole('button', {
        name: language === 'ru' ? 'Обновить данные доски' : 'Reload board data',
        exact: true,
      })
      .click();
    await expect(confirm(page)).toBeEnabled();
    await confirm(page).focus();
    await page.keyboard.press('Enter');
    await expect(confirm(page)).toHaveCount(0);
    await bounds(page);
    await dialog(page).screenshot({
      path: test.info().outputPath('confirmed-current.png'),
    });
    await page
      .getByRole('button', {
        name: language === 'ru' ? 'Вернуть ИИ-оригинал' : 'Restore AI original',
        exact: true,
      })
      .click();
    const revert = page.getByRole('dialog', {
      name:
        language === 'ru'
          ? 'Вернуть исходную ИИ-сводку?'
          : 'Restore the original AI summary?',
    });
    await revert
      .getByRole('button', {
        name: language === 'ru' ? 'Вернуть ИИ-оригинал' : 'Restore AI original',
        exact: true,
      })
      .click();
    await expect(dialog(page).locator('.ai-edited-badge')).toHaveCount(0);
    await expect(confirm(page)).toBeVisible();
    expect(mock.fixture.previews).toHaveLength(0);
    expect(mock.fixture.mutations).toHaveLength(0);
    expect(mock.fixture.errors).toEqual([]);
    if (width === 390) {
      await page.setViewportSize({ width: 320, height: 900 });
      await bounds(page);
      await dialog(page).screenshot({
        path: test.info().outputPath('stale-320.png'),
      });
    }
  });
}
for (const mode of ['visual', 'code'])
  test(`board changes while editing preserve ${mode} draft until explicit binding reload and another Save`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 900 });
    const mock = await freshnessFixture(page, { theme: 'dark' });
    await openFreshnessViewer(page);
    await edit(page).click();
    if (mode === 'code')
      await page.getByRole('button', { name: 'As code', exact: true }).click();
    const draft =
      mode === 'code'
        ? page.getByRole('textbox', {
            name: 'Summary source text',
            exact: true,
          })
        : editor(page);
    const expectDraft = () =>
      mode === 'code'
        ? expect(draft).toHaveValue('Private reviewed draft')
        : expect(draft).toHaveText('Private reviewed draft');
    await draft.fill('Private reviewed draft');
    mock.changeBoard();
    await refresh(page);
    await save(page).click();
    await expectDraft();
    await expect(
      page.getByRole('button', {
        name: mode === 'code' ? 'Visual' : 'As code',
        exact: true,
      }),
    ).toHaveAttribute('aria-pressed', String(mode === 'code'));
    await page
      .getByRole('button', { name: 'Reload board data', exact: true })
      .click();
    expect(mock.writes).toHaveLength(1);
    await expectDraft();
    await bounds(page);
    await dialog(page).screenshot({
      path: test.info().outputPath(`rebound-draft-${mode}.png`),
    });
    await save(page).click();
    await expect(editor(page)).toHaveCount(0);
    expect(mock.writes[0].body.expectedSourceDigest).toBe('a'.repeat(64));
    expect(mock.writes[1].body.expectedSourceDigest).toBe('b'.repeat(64));
    expect(mock.writes[1].body.sourceText).toBe('Private reviewed draft');
    expect(mock.writes[1].body.sourceFormat).toBe('plain_text');
  });
test('plain freshness confirmation has no editor, modal, edited marker or AI request and recovers a lost reply', async ({
  page,
}) => {
  const mock = await freshnessFixture(page, { enabled: false });
  await openFreshnessViewer(page);
  mock.loseReply();
  await confirm(page).click();
  await expect(
    page.getByText(/confirmation outcome is still unknown/),
  ).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await expect(editor(page)).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: 'Check again', exact: true }),
  ).toBeEnabled();
  const attempts = mock.writes.length;
  await page.getByRole('button', { name: 'Check again', exact: true }).click();
  await expect(confirm(page)).toHaveCount(0);
  await expect(dialog(page).locator('.ai-edited-badge')).toHaveCount(0);
  expect(mock.writes).toHaveLength(attempts);
  expect(new Set(mock.writes.map((write) => write.body.commandId)).size).toBe(
    1,
  );
  for (const write of mock.writes)
    expect(write.body).toEqual(mock.writes[0].body);
  expect(mock.writes[0].action).toBe('confirm-freshness');
  expect(mock.writes[0].body).not.toHaveProperty('sourceText');
  mock.loseReply(false);
  await page
    .getByRole('button', { name: 'Restore AI original', exact: true })
    .click();
  await page
    .getByRole('dialog', { name: 'Restore the original AI summary?' })
    .getByRole('button', { name: 'Restore AI original', exact: true })
    .click();
  await expect(confirm(page)).toBeVisible();
  await expect(dialog(page).locator('.ai-edited-badge')).toHaveCount(0);
  expect(mock.writes.at(-1).action).toBe('revert');
  expect(mock.fixture.previews).toHaveLength(0);
  expect(mock.fixture.mutations).toHaveLength(0);
});
for (const options of [{ legacy: true }, { noContext: true }]) {
  test(`legacy or unavailable source context prevents freshness writes ${JSON.stringify(options)}`, async ({
    page,
  }) => {
    const mock = await freshnessFixture(page, options);
    await openFreshnessViewer(page);
    await expect(confirm(page)).toHaveCount(0);
    await edit(page).click();
    await expect(save(page)).toBeDisabled();
    await expect(dialog(page)).toContainText(
      'Board data could not be verified',
    );
    expect(mock.writes).toHaveLength(0);
  });
}
for (const options of [
  { role: 'moderator' },
  { role: 'readonly' },
  { active: 'queued' },
]) {
  test(`freshness controls respect owner and active-job capabilities ${JSON.stringify(options)}`, async ({
    page,
  }) => {
    const mock = await freshnessFixture(page, options);
    await openFreshnessViewer(page);
    await expect(confirm(page)).toHaveCount(0);
    await expect(edit(page)).toHaveCount(0);
    expect(mock.writes).toHaveLength(0);
  });
}
