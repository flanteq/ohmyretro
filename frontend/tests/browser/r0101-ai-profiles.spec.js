import { expect, test } from '@playwright/test';
import {
  consentTableValue as metaValue,
  openAiViewer,
  syntheticKey,
} from './r16-ai-summary-fixture';
import {
  aiProfilesFixture,
  createdProfileId,
  detailedProfileId,
  fastProfileId,
} from './r0101-ai-profiles-fixture';

// Credentials in this suite are synthetic. Avoid retaining password fields in traces.
test.use({ trace: 'off' });

const profileRow = (page, name) =>
  page.getByRole('listitem').filter({ hasText: name });
const summaryDialog = (page) => page.locator('.ai-summary-dialog');
const routeChoice = (dialog) =>
  dialog.getByRole('button', { name: /^Profile/ });
const confirmGeneration = (dialog) =>
  dialog.getByRole('button', { name: 'Send data and create', exact: true });

async function openPersonalProfiles(page) {
  await page.goto('/profile');
  await page.getByRole('tab', { name: 'AI-features', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'AI profiles' }),
  ).toBeVisible();
}

async function openChoice(choice) {
  await choice.scrollIntoViewIfNeeded();
  // The dropdown dismisses on outside scroll. Set focus before waiting for a stable position.
  await choice.evaluate((button) => {
    button.focus({ preventScroll: true });
    return new Promise((resolve) => {
      let previous = button.getBoundingClientRect();
      let stableFrames = 0;
      function checkPosition() {
        const next = button.getBoundingClientRect();
        stableFrames =
          next.x === previous.x && next.y === previous.y ? stableFrames + 1 : 0;
        previous = next;
        if (stableFrames === 2) resolve();
        else requestAnimationFrame(checkPosition);
      }
      requestAnimationFrame(checkPosition);
    });
  });
  await expect(choice).toBeFocused();
  await expect(choice).toHaveAttribute('aria-expanded', 'false');
  await choice.press('Enter');
  await expect(choice).toHaveAttribute('aria-expanded', 'true');
}

async function choose(dialog, trigger, option) {
  await openChoice(trigger);
  await dialog
    .getByRole('menuitemradio', { name: option, exact: true })
    .click();
}

async function expectInlineActions(save, close) {
  await expect(save).toBeVisible();
  await expect(close).toBeVisible();
  const [saveBox, closeBox] = await Promise.all([
    save.boundingBox(),
    close.boundingBox(),
  ]);
  expect(closeBox.x).toBeGreaterThanOrEqual(saveBox.x + saveBox.width);
  expect(
    Math.abs(saveBox.y + saveBox.height / 2 - closeBox.y - closeBox.height / 2),
  ).toBeLessThan(2);
}

function badgeAppearance(badge) {
  return badge.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      font: style.font,
      letterSpacing: style.letterSpacing,
      padding: style.padding,
      radius: style.borderRadius,
      background: style.backgroundColor,
    };
  });
}

test('new providers require a key except a compatible connection explicitly set to no key', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const fixture = await aiProfilesFixture(page);
  await openPersonalProfiles(page);
  await page.getByRole('button', { name: 'New profile', exact: true }).click();
  const editor = page.getByRole('dialog', {
    name: 'New profile',
    exact: true,
  });
  const form = editor.locator('form');
  const save = form.getByRole('button', { name: 'Continue', exact: true });
  const close = form.getByRole('button', { name: 'Close', exact: true });
  const key = form.getByLabel('API key', { exact: true });
  const model = form.getByLabel('Model', { exact: true });
  await expectInlineActions(save, close);
  await expect(
    form.getByRole('button', { name: /Reset|Discard changes/ }),
  ).toHaveCount(0);
  await expect(model).toHaveCount(0);
  await expect(
    form.getByRole('button', { name: /^Model list/, includeHidden: true }),
  ).toHaveCount(0);
  await expect(form).not.toContainText('This connection requires an API key.');
  await expect(form).not.toContainText(
    'Model selection will appear below after you save.',
  );
  const type = editor.getByRole('button', { name: 'Profile type: Generative' });
  const [nameLabelFont, typeLabelFont] = await Promise.all([
    form
      .getByText('Profile name', { exact: true })
      .evaluate((label) => getComputedStyle(label).font),
    form
      .getByText('Profile type', { exact: true })
      .evaluate((label) => getComputedStyle(label).font),
  ]);
  expect(nameLabelFont).toBe(typeLabelFont);
  await openChoice(type);
  await expect(
    editor.getByRole('menuitemradio', { name: /^Embedding/ }),
  ).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(editor).toBeVisible();
  await expect(type).toHaveAccessibleName('Profile type: Generative');

  await form
    .getByLabel('Profile name', { exact: true })
    .fill('Keyless compatible');
  const provider = form.getByRole('button', { name: /^Provider:/ });
  const endpoint = form.getByLabel('Endpoint', { exact: true });
  await expect(provider).toHaveAccessibleName('Provider: OpenAI');
  await expect(endpoint).toHaveCount(0);
  await expect(key).toBeVisible();
  await expect(key).toHaveAttribute('required', '');
  await expect(save).toBeDisabled();
  await key.fill('   ');
  await expect(save).toBeDisabled();
  await key.fill(syntheticKey);
  await expect(save).toBeEnabled();

  await choose(editor, provider, 'Anthropic');
  await expect(endpoint).toHaveCount(0);
  await expect(key).toHaveAttribute('required', '');
  await expect
    .poll(() => key.evaluate((input) => input.value === ''))
    .toBe(true);
  await expect(save).toBeDisabled();

  await choose(editor, provider, 'Cloudflare Workers AI');
  await form
    .getByLabel('Cloudflare Account ID', { exact: true })
    .fill('a'.repeat(32));
  await expect(key).toHaveAttribute('required', '');
  await expect(save).toBeDisabled();

  await choose(editor, provider, 'OpenAI-compatible');
  await endpoint.fill('https://personal.example/v1');
  const auth = form.getByRole('button', { name: /^Authentication:/ });
  await expect(auth).toHaveAccessibleName('Authentication: API key');
  await expect(key).toHaveAttribute('required', '');
  await expect(save).toBeDisabled();
  await key.fill(syntheticKey);
  const setKey = form.getByRole('button', { name: 'Set API key', exact: true });
  await choose(editor, auth, 'No key (if allowed by the server)');
  await expect(key).toHaveCount(0);
  await expect(setKey).toHaveCount(0);
  await choose(editor, auth, 'API key');
  await expect(key).toHaveValue('');
  await expect(save).toBeDisabled();
  await choose(editor, auth, 'No key (if allowed by the server)');
  await expect(key).toHaveCount(0);
  await expect(setKey).toHaveCount(0);
  await expect(save).toBeEnabled();
  expect(fixture.profileWrites).toEqual([]);

  await save.click();
  await expect(model).toBeVisible();
  await close.click();
  await expect(editor).toHaveCount(0);
  await expect(profileRow(page, 'Keyless compatible')).toContainText(
    'Generative',
  );
  expect(fixture.profileWrites).toEqual([
    {
      method: 'POST',
      id: undefined,
      action: undefined,
      body: {
        name: 'Keyless compatible',
        type: 'generative',
        route: {
          provider: 'openai-compatible',
          baseUrl: 'https://personal.example/v1',
          authMode: 'none',
        },
        transportMode: 'direct',
        apiKey: { operation: 'remove' },
      },
    },
  ]);
  expect(fixture.catalogReads).toEqual([]);
  expect(fixture.previews).toEqual([]);
  expect(fixture.jobs).toEqual([]);
  expect(fixture.errors).toEqual([]);
});

test('390px create saves a connection, reveals the model in the same form and saves the same profile', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const fixture = await aiProfilesFixture(page, {
    language: 'ru',
    allowedTransportModes: ['global_proxy'],
  });
  let providerRequests = 0;
  await page.route('https://api.openai.com/**', (route) => {
    providerRequests++;
    return route.abort();
  });
  await page.goto('/profile');
  await page.getByRole('tab', { name: 'ИИ-функции', exact: true }).click();
  await page
    .getByRole('button', { name: 'Новый профиль', exact: true })
    .click();
  const editor = page.getByRole('dialog', {
    name: 'Новый профиль',
    exact: true,
  });
  const form = editor.locator('form');
  const name = form.getByLabel('Название профиля', { exact: true });
  const provider = form.getByRole('button', {
    name: 'Провайдер: OpenAI',
    exact: true,
  });
  const transport = form.getByRole('button', { name: /^Соединение:/ });
  const save = form.getByRole('button', { name: 'Продолжить', exact: true });
  const close = form.getByRole('button', { name: 'Закрыть', exact: true });
  const key = form.getByLabel('API-ключ', { exact: true });
  const model = form.getByLabel('Модель', { exact: true });
  const catalog = form.getByRole('button', {
    name: /^Список моделей/,
    includeHidden: true,
  });
  const labelType = (field) =>
    field.evaluate((input) => {
      const { fontSize, fontWeight } = getComputedStyle(
        input.labels[0].querySelector('span'),
      );
      return { fontSize, fontWeight };
    });
  expect(await labelType(key)).toEqual(await labelType(name));
  await expectInlineActions(save, close);
  await expect(
    form.getByRole('button', { name: /Сбросить|Отменить изменения/ }),
  ).toHaveCount(0);
  await expect(model).toHaveCount(0);
  await expect(catalog).toHaveCount(0);
  await expect(form).not.toContainText('Для этого подключения нужен API-ключ.');
  await expect(form).not.toContainText(
    'После сохранения ниже появится выбор модели.',
  );
  await expect(transport).toHaveAccessibleName('Соединение: Глобальный прокси');
  await openChoice(transport);
  const forbidden = { name: 'Напрямую (запрещено)', exact: true };
  const proxy = { name: 'Глобальный прокси', exact: true };
  await expect(editor.getByRole('menuitemradio', forbidden)).toBeDisabled();
  const createProxy = editor.getByRole('menuitemradio', proxy);
  await expect(createProxy).toBeFocused();
  await createProxy.press('Home');
  await expect(createProxy).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(transport).toBeFocused();
  const url = page.url();
  const [originalDialog, originalForm, originalProvider] = await Promise.all([
    editor.elementHandle(),
    form.elementHandle(),
    provider.elementHandle(),
  ]);
  await name.fill('OpenAI');
  await expect(key).toHaveAttribute('required', '');
  await expect(save).toBeDisabled();
  await key.fill(syntheticKey);
  await expect(save).toBeEnabled();
  expect(fixture.catalogReads).toEqual([]);

  await save.click();
  await expect(model).toBeFocused();
  await expect(model).toHaveValue('');
  await expect(form).not.toContainText('Профиль «OpenAI» сохранён.');
  await expect(form).not.toContainText('Сохраните модель, чтобы использовать');
  await expect(page).toHaveURL(url);
  await expect(editor).toBeVisible();
  for (const [locator, original] of [
    [editor, originalDialog],
    [form, originalForm],
    [provider, originalProvider],
  ]) {
    expect(
      await locator.evaluate((node, before) => node === before, original),
    ).toBe(true);
  }
  await expect(name).toHaveValue('OpenAI');
  await expect(
    form.getByRole('button', { name: /^Соединение:/ }),
  ).toBeVisible();
  expect(fixture.profileWrites).toHaveLength(1);
  expect(fixture.matchesKey(fixture.profileWrites[0], syntheticKey)).toBe(true);
  expect(fixture.profileWrites[0]).toEqual({
    method: 'POST',
    id: undefined,
    action: undefined,
    body: {
      name: 'OpenAI',
      type: 'generative',
      route: { provider: 'openai', authMode: 'bearer' },
      transportMode: 'global_proxy',
      apiKey: { operation: 'replace' },
    },
  });
  expect(
    fixture.profileState(createdProfileId).personalReadiness,
  ).toMatchObject({
    modelSelected: false,
    generationRouteReady: false,
    canDiscoverModels: true,
  });
  expect(fixture.catalogReads).toEqual([]);
  const saveModel = form.getByRole('button', {
    name: 'Сохранить',
    exact: true,
  });
  await expectInlineActions(saveModel, close);
  await expect(saveModel).toBeDisabled();
  await openChoice(catalog);
  await editor
    .getByRole('menuitemradio', { name: /Synthetic catalog model/ })
    .click();
  await expect(model).toHaveValue('synthetic-catalog-model');
  expect(fixture.catalogReads).toEqual([
    { id: createdProfileId, expectedRevision: '1' },
  ]);
  expect(fixture.profileWrites).toHaveLength(1);
  await saveModel.click();
  await expect.poll(() => fixture.profileWrites).toHaveLength(2);
  expect(fixture.profileWrites[1]).toEqual({
    method: 'PUT',
    id: createdProfileId,
    action: undefined,
    body: {
      expectedRevision: '1',
      name: 'OpenAI',
      route: {
        provider: 'openai',
        model: 'synthetic-catalog-model',
        authMode: 'bearer',
      },
      transportMode: 'global_proxy',
      apiKey: { operation: 'keep' },
    },
  });
  expect(fixture.profileState(createdProfileId)).toMatchObject({
    revision: '2',
    routeRevision: '2',
    keyConfigured: true,
    personalReadiness: { modelSelected: true, generationRouteReady: true },
  });
  await expect(editor).toHaveCount(0);
  await expect(profileRow(page, 'OpenAI')).toBeVisible();

  // Existing connections keep the visible saved transport until the owner selects an allowed option.
  await profileRow(page, 'Detailed summaries')
    .getByRole('button', { name: 'Редактировать', exact: true })
    .click();
  const edit = page.getByRole('dialog', {
    name: 'Редактировать профиль',
    exact: true,
  });
  await expect(edit).not.toContainText('Сохраните модель, чтобы использовать');
  const editTransport = edit.getByRole('button', { name: /^Соединение:/ });
  const editSave = edit.getByRole('button', {
    name: 'Сохранить профиль',
    exact: true,
  });
  await expect(editTransport).toHaveAccessibleName(
    'Соединение: Напрямую (запрещено)',
  );
  await edit
    .getByLabel('Название профиля', { exact: true })
    .fill('Сохранённое подключение');
  await expect(editSave).toBeDisabled();
  expect(fixture.profileWrites).toHaveLength(2);
  await openChoice(editTransport);
  await expect(edit.getByRole('menuitemradio', forbidden)).toBeDisabled();
  const editProxy = edit.getByRole('menuitemradio', proxy);
  await expect(editProxy).toBeFocused();
  await editProxy.press('Home');
  await expect(editProxy).toBeFocused();
  await editProxy.press('Enter');
  await expect(editTransport).toHaveAccessibleName(
    'Соединение: Глобальный прокси',
  );
  await expect(editSave).toBeEnabled();
  expect(fixture.profileWrites).toHaveLength(2);
  await editSave.click();
  await expect(edit).toHaveCount(0);
  await expect(profileRow(page, 'Сохранённое подключение')).toBeVisible();
  expect(fixture.profileWrites).toHaveLength(3);
  expect(fixture.profileWrites[2]).toMatchObject({
    method: 'PUT',
    id: detailedProfileId,
    body: {
      expectedRevision: '1',
      transportMode: 'global_proxy',
      apiKey: { operation: 'keep' },
    },
  });
  expect(providerRequests).toBe(0);
  expect(fixture.previews).toEqual([]);
  expect(fixture.jobs).toEqual([]);
  expect(fixture.errors).toEqual([]);
});

test('closing after the first save keeps the configured connection editable', async ({
  page,
}) => {
  const fixture = await aiProfilesFixture(page);
  await openPersonalProfiles(page);
  await page.getByRole('button', { name: 'New profile', exact: true }).click();
  const creator = page.getByRole('dialog', {
    name: 'New profile',
    exact: true,
  });
  const form = creator.locator('form');
  await form
    .getByLabel('Profile name', { exact: true })
    .fill('Decide model later');
  await form.getByLabel('API key', { exact: true }).fill(syntheticKey);
  await form.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(form.getByLabel('Model', { exact: true })).toBeFocused();
  await form.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(creator).toHaveCount(0);
  expect(fixture.profileWrites.map(({ method }) => method)).toEqual(['POST']);
  await page.reload();
  await page.getByRole('tab', { name: 'AI-features', exact: true }).click();
  await profileRow(page, 'Decide model later')
    .getByRole('button', { name: 'Edit', exact: true })
    .click();
  const editor = page.getByRole('dialog', {
    name: 'Edit profile',
    exact: true,
  });
  await expect(editor.getByLabel('Model', { exact: true })).toHaveValue('');
  await expect(
    editor.getByRole('button', { name: 'Replace key', exact: true }),
  ).toBeVisible();
  await expect(
    editor.getByRole('button', { name: 'Delete key', exact: true }),
  ).toHaveCount(0);
  expect(fixture.profileState(createdProfileId).keyConfigured).toBe(true);
  expect(fixture.profileWrites.map(({ method }) => method)).toEqual(['POST']);
  expect(fixture.errors).toEqual([]);
});

test('create can repair the saved key after a catalog failure without entering a model', async ({
  page,
}) => {
  const correctedKey = `${syntheticKey}-corrected`;
  const fixture = await aiProfilesFixture(page, {
    catalogRequiresKey: correctedKey,
  });
  await openPersonalProfiles(page);
  await page.getByRole('button', { name: 'New profile', exact: true }).click();
  const editor = page.getByRole('dialog', {
    name: 'New profile',
    exact: true,
  });
  const form = editor.locator('form');
  const originalForm = await form.elementHandle();
  await form
    .getByLabel('Profile name', { exact: true })
    .fill('Repair before model');
  await form
    .getByLabel('API key', { exact: true })
    .fill(`${syntheticKey}-incorrect`);
  await form.getByRole('button', { name: 'Continue', exact: true }).click();
  const model = form.getByLabel('Model', { exact: true });
  const catalog = form.getByRole('button', { name: /^Model list/ });
  const saveModel = form.getByRole('button', {
    name: 'Save',
    exact: true,
  });
  await expect(model).toBeFocused();
  await expect(saveModel).toBeDisabled();
  await openChoice(catalog);
  await expect(
    editor.getByText(
      'The model list is unavailable. Enter an ID manually or refresh the list.',
    ),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(catalog).toHaveAttribute('aria-expanded', 'false');
  expect(fixture.catalogReads).toEqual([
    { id: createdProfileId, expectedRevision: '1' },
  ]);
  expect(fixture.profileWrites.map(({ method }) => method)).toEqual(['POST']);

  await form.getByRole('button', { name: 'Replace key', exact: true }).click();
  const key = form.getByLabel('New API key', { exact: true });
  await key.fill(correctedKey);
  await expect(model).toHaveValue('');
  await expect(model).not.toHaveAttribute('required', '');
  await expect(saveModel).toBeEnabled();
  await saveModel.click();
  await expect(model).toBeFocused();
  await expect(model).toHaveValue('');
  await expect(editor).toBeVisible();
  expect(
    await form.evaluate((node, before) => node === before, originalForm),
  ).toBe(true);
  expect(fixture.profileWrites).toHaveLength(2);
  const repair = fixture.profileWrites[1];
  expect(repair).toEqual({
    method: 'PUT',
    id: createdProfileId,
    action: undefined,
    body: {
      expectedRevision: '1',
      name: 'Repair before model',
      route: { provider: 'openai', authMode: 'bearer' },
      transportMode: 'direct',
      apiKey: { operation: 'replace' },
    },
  });
  expect(fixture.matchesKey(repair, correctedKey)).toBe(true);
  expect(fixture.profileState(createdProfileId)).toMatchObject({
    revision: '2',
    routeRevision: '2',
    personalReadiness: { canDiscoverModels: true, modelSelected: false },
  });
  expect(fixture.catalogReads).toEqual([
    { id: createdProfileId, expectedRevision: '1' },
  ]);
  await expect(saveModel).toBeDisabled();

  await openChoice(catalog);
  await editor
    .getByRole('menuitemradio', { name: /Synthetic catalog model/ })
    .click();
  await expect(model).toHaveValue('synthetic-catalog-model');
  expect(fixture.catalogReads).toEqual([
    { id: createdProfileId, expectedRevision: '1' },
    { id: createdProfileId, expectedRevision: '2' },
  ]);
  await saveModel.click();
  await expect(editor).toHaveCount(0);
  await expect(profileRow(page, 'Repair before model')).toBeVisible();
  expect(fixture.profileWrites).toHaveLength(3);
  expect(fixture.profileWrites[2]).toMatchObject({
    method: 'PUT',
    id: createdProfileId,
    body: {
      expectedRevision: '2',
      route: { model: 'synthetic-catalog-model' },
      apiKey: { operation: 'keep' },
    },
  });
  expect(fixture.profileState(createdProfileId)).toMatchObject({
    revision: '3',
    routeRevision: '3',
    personalReadiness: { modelSelected: true, generationRouteReady: true },
  });
  expect(fixture.jobs).toEqual([]);
  expect(fixture.errors).toEqual([]);
});

test('edit and default changes keep the profile identity', async ({ page }) => {
  const fixture = await aiProfilesFixture(page);
  await openPersonalProfiles(page);
  const initialDefault = profileRow(page, 'Fast summaries');
  const selected = profileRow(page, 'Detailed summaries');
  await expect(
    initialDefault.getByText('Default', { exact: true }),
  ).toBeVisible();

  await selected.getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page.getByRole('dialog', {
    name: 'Edit profile',
    exact: true,
  });
  await editor
    .getByLabel('Profile name', { exact: true })
    .fill('Renamed detail');
  await editor
    .getByRole('button', { name: 'Save profile', exact: true })
    .click();
  await expect(editor).toHaveCount(0);
  const renamed = profileRow(page, 'Renamed detail');
  await expect(renamed).toContainText('Generative');
  await expect(selected).toHaveCount(0);
  expect(fixture.profileWrites[0]).toMatchObject({
    method: 'PUT',
    id: detailedProfileId,
    body: {
      expectedRevision: '1',
      name: 'Renamed detail',
      route: { model: 'detail-model' },
      apiKey: { operation: 'keep' },
    },
  });
  expect(fixture.profileWrites[0].body).not.toHaveProperty('isDefault');

  await renamed.getByRole('button', { name: 'Edit', exact: true }).click();
  const defaultSwitch = editor.getByRole('switch', {
    name: 'Default profile',
    exact: true,
  });
  await expect(defaultSwitch).not.toBeChecked();
  const connection = editor.getByRole('button', { name: /^Connection:/ });
  await expect(connection).toBeVisible();
  const [switchBox, connectionBox] = await Promise.all([
    defaultSwitch.boundingBox(),
    connection.boundingBox(),
  ]);
  expect(switchBox.y).toBeGreaterThan(connectionBox.y + connectionBox.height);
  await expect(
    editor.getByRole('button', { name: 'Check connection', exact: true }),
  ).toHaveCount(0);
  await expect(
    editor.getByRole('button', { name: 'Set as default', exact: true }),
  ).toHaveCount(0);
  await defaultSwitch.press('Space');
  await expect(defaultSwitch).toBeChecked();
  expect(fixture.profileWrites).toHaveLength(1);
  await editor
    .getByLabel('Profile name', { exact: true })
    .fill('Default detail');
  await editor
    .getByRole('button', { name: 'Save profile', exact: true })
    .click();
  await expect(editor).toHaveCount(0);
  expect(fixture.profileWrites[1]).toMatchObject({
    method: 'PUT',
    id: detailedProfileId,
    action: undefined,
    body: { expectedRevision: '2', name: 'Default detail', isDefault: true },
  });
  const newDefault = profileRow(page, 'Default detail');
  await expect(newDefault.getByText('Default', { exact: true })).toBeVisible();
  await expect(
    initialDefault.getByText('Default', { exact: true }),
  ).toHaveCount(0);

  await newDefault.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(defaultSwitch).toBeChecked();
  await defaultSwitch.press('Space');
  await expect(defaultSwitch).not.toBeChecked();
  expect(fixture.profileWrites).toHaveLength(2);
  await editor
    .getByRole('button', { name: 'Save profile', exact: true })
    .click();
  await expect(editor).toHaveCount(0);
  await expect(newDefault.getByText('Default', { exact: true })).toHaveCount(0);
  await expect(
    initialDefault.getByText('Default', { exact: true }),
  ).toHaveCount(0);
  expect(fixture.profileWrites).toHaveLength(3);
  expect(fixture.profileWrites[2]).toMatchObject({
    method: 'PUT',
    id: detailedProfileId,
    action: undefined,
    body: { expectedRevision: '3', isDefault: false },
  });
  expect(fixture.profileState(detailedProfileId)).toMatchObject({
    revision: '4',
    routeRevision: '1',
    isDefault: false,
  });
  expect(fixture.profileState(fastProfileId)).toMatchObject({
    revision: '2',
    routeRevision: '1',
    isDefault: false,
  });
  expect(fixture.catalogReads).toEqual([]);
  expect(fixture.previews).toEqual([]);
  expect(fixture.jobs).toEqual([]);
  expect(fixture.errors).toEqual([]);
});

test('a catalog failure leaves the existing profile and manual model entry usable', async ({
  page,
}) => {
  const fixture = await aiProfilesFixture(page, { catalogUnavailable: true });
  await openPersonalProfiles(page);
  const row = profileRow(page, 'Detailed summaries');
  await row.getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page.getByRole('dialog', {
    name: 'Edit profile',
    exact: true,
  });
  const model = editor.getByLabel('Model', { exact: true });
  await openChoice(editor.getByRole('button', { name: /^Model list/ }));
  await expect(
    editor.getByText(
      'The model list is unavailable. Enter an ID manually or refresh the list.',
    ),
  ).toBeVisible();
  await expect(
    editor.getByText('Generation was not started.', { exact: true }),
  ).toHaveCount(0);
  expect(fixture.catalogReads).toEqual([
    { id: detailedProfileId, expectedRevision: '1' },
  ]);
  expect(fixture.profileWrites).toEqual([]);
  await editor
    .getByRole('menuitem', { name: 'Enter manually', exact: true })
    .click();
  await expect(model).toBeFocused();
  await expect(model).toHaveValue('detail-model');
  await model.fill('synthetic-manual-model');
  await editor
    .getByRole('button', { name: 'Save profile', exact: true })
    .click();
  await expect(editor).toHaveCount(0);
  expect(fixture.profileWrites).toHaveLength(1);
  expect(fixture.profileWrites[0]).toMatchObject({
    method: 'PUT',
    id: detailedProfileId,
    body: { expectedRevision: '1', route: { model: 'synthetic-manual-model' } },
  });
  expect(fixture.jobs).toEqual([]);
  expect(fixture.errors).toEqual([]);
});

const providerChangeCases = [
  {
    language: 'ru',
    operation: 'remove',
    tab: 'ИИ-функции',
    edit: 'Редактировать',
    editor: 'Редактировать профиль',
    provider: /^Провайдер:/,
    warning:
      'Провайдер изменился. При сохранении прежний API-ключ будет заменён. Введите ключ нового провайдера.',
    replaceKey: 'Заменить ключ',
    removeKey: 'Удалить ключ',
    model: 'Модель',
    save: 'Сохранить профиль',
  },
  {
    language: 'en',
    operation: 'replace',
    tab: 'AI-features',
    edit: 'Edit',
    editor: 'Edit profile',
    provider: /^Provider:/,
    warning:
      'The provider has changed. Saving will replace the previous API key. Enter a key for the new provider.',
    replaceKey: 'Replace key',
    removeKey: 'Delete key',
    model: 'Model',
    save: 'Save profile',
  },
];

for (const labels of providerChangeCases) {
  test(`provider change requires a fresh key or an explicit keyless transition in ${labels.language}`, async ({
    page,
  }) => {
    const fixture = await aiProfilesFixture(page, {
      language: labels.language,
      savedAnthropicKey: true,
    });
    const directProviderRequests = [];
    await page.route(
      (url) => ['api.openai.com', 'api.anthropic.com'].includes(url.hostname),
      async (route) => {
        directProviderRequests.push(route.request().method());
        await route.abort('blockedbyclient');
      },
    );
    await page.goto('/profile');
    await page.getByRole('tab', { name: labels.tab, exact: true }).click();
    const row = profileRow(page, 'Detailed summaries');
    await row.getByRole('button', { name: labels.edit, exact: true }).click();
    const editor = page.getByRole('dialog', {
      name: labels.editor,
      exact: true,
    });
    const provider = editor.getByRole('button', { name: labels.provider });
    const warning = editor
      .getByRole('status')
      .filter({ hasText: labels.warning });
    const original = fixture.profileState(detailedProfileId);
    const replaceKey = editor.getByRole('button', {
      name: labels.replaceKey,
      exact: true,
    });
    const key = editor.locator('input[type="password"]');
    const save = editor.getByRole('button', { name: labels.save, exact: true });
    await expect(provider).toHaveAccessibleName(/Anthropic$/);
    await expect(
      editor.getByRole('button', { name: labels.removeKey, exact: true }),
    ).toHaveCount(0);
    await replaceKey.click();
    await key.fill(`${syntheticKey}-anthropic-draft`);

    await choose(editor, provider, 'OpenAI');
    await expect(warning).toHaveText(labels.warning);
    await expect(key).toHaveAttribute('required', '');
    await expect
      .poll(() => key.evaluate((input) => input.value === ''))
      .toBe(true);
    await expect(save).toBeDisabled();
    await choose(editor, provider, 'Anthropic');
    await expect(provider).toHaveAccessibleName(/Anthropic$/);
    await expect(warning).toHaveCount(0);
    await expect(replaceKey).toBeVisible();
    await expect(key).toHaveCount(0);
    expect(fixture.profileWrites).toEqual([]);
    expect(fixture.profileState(detailedProfileId)).toEqual(original);

    await choose(editor, provider, 'OpenAI');
    await expect(warning).toHaveText(labels.warning);
    await editor
      .getByLabel(labels.model, { exact: true })
      .fill('changed-provider-model');
    await expect(save).toBeDisabled();
    const newProviderKey = `${syntheticKey}-openai`;
    const keyless = labels.operation === 'remove';
    if (keyless) {
      await choose(editor, provider, 'OpenAI-compatible');
      await editor
        .getByLabel('Endpoint', { exact: true })
        .fill('https://personal.example/v1');
      const auth = editor.getByRole('button', { name: /^Авторизация:/ });
      await expect(save).toBeDisabled();
      await choose(editor, auth, 'Без ключа (если разрешено сервером)');
      await expect(key).toHaveCount(0);
      await editor
        .getByLabel(labels.model, { exact: true })
        .fill('changed-provider-model');
    } else {
      await expect
        .poll(() => key.evaluate((input) => input.value === ''))
        .toBe(true);
      await key.fill(newProviderKey);
      await expect(warning).toBeVisible();
    }
    await expect(save).toBeEnabled();
    await save.click();
    await expect(editor).toHaveCount(0);

    expect(fixture.profileWrites).toHaveLength(1);
    const [write] = fixture.profileWrites;
    expect(write).toMatchObject({
      method: 'PUT',
      id: detailedProfileId,
      body: {
        name: 'Detailed summaries',
        expectedRevision: original.revision,
        route: {
          provider: keyless ? 'openai-compatible' : 'openai',
          authMode: keyless ? 'none' : 'bearer',
          model: 'changed-provider-model',
        },
        apiKey: { operation: labels.operation },
      },
    });
    expect(
      fixture.matchesKey(write, keyless ? undefined : newProviderKey),
    ).toBe(true);
    expect(fixture.profileState(detailedProfileId)).toMatchObject({
      id: detailedProfileId,
      revision: '2',
      routeRevision: '2',
      keyConfigured: !keyless,
    });
    expect(directProviderRequests).toEqual([]);
    expect(fixture.previews).toEqual([]);
    expect(fixture.jobs).toEqual([]);
    expect(fixture.errors).toEqual([]);
  });
}

test('removing an optional stored key confirms, retains the editor and advances the revision', async ({
  page,
}) => {
  const fixture = await aiProfilesFixture(page, { savedOptionalKey: true });
  await openPersonalProfiles(page);
  await profileRow(page, 'Detailed summaries')
    .getByRole('button', { name: 'Edit', exact: true })
    .click();
  const editor = page.getByRole('dialog', {
    name: 'Edit profile',
    exact: true,
  });
  const originalDialog = await editor.elementHandle();
  const remove = editor.getByRole('button', {
    name: 'Delete key',
    exact: true,
  });
  await expect(
    editor.getByRole('button', { name: 'Replace key', exact: true }),
  ).toHaveCount(0);
  await expect(editor.locator('input[type="password"]')).toHaveCount(0);
  const confirmation = page.getByRole('dialog', {
    name: 'Delete API key?',
    exact: true,
  });
  await remove.click();
  await expect(confirmation).toBeVisible();
  expect(fixture.profileWrites).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(confirmation).toHaveCount(0);
  await expect(remove).toBeFocused();
  expect(fixture.profileState(detailedProfileId).keyConfigured).toBe(true);

  await remove.click();
  await confirmation
    .getByRole('button', { name: 'Delete key', exact: true })
    .click();
  await expect(confirmation).toHaveCount(0);
  await expect(remove).toHaveCount(0);
  await expect(editor).toBeVisible();
  await expect(
    editor.getByRole('button', { name: 'Set API key', exact: true }),
  ).toHaveCount(0);
  await expect(
    editor.getByLabel('Profile name', { exact: true }),
  ).toBeFocused();
  expect(
    await editor.evaluate(
      (dialog, before) => dialog === before,
      originalDialog,
    ),
  ).toBe(true);
  await expect(editor.getByLabel('Model', { exact: true })).toHaveValue(
    'detail-model',
  );
  expect(fixture.profileWrites).toHaveLength(1);
  expect(fixture.profileWrites[0]).toMatchObject({
    method: 'PUT',
    id: detailedProfileId,
    body: {
      expectedRevision: '1',
      route: { model: 'detail-model', authMode: 'none' },
      apiKey: { operation: 'remove' },
    },
  });
  expect(fixture.profileState(detailedProfileId)).toMatchObject({
    revision: '2',
    routeRevision: '2',
    keyConfigured: false,
    personalReadiness: { generationRouteReady: true },
  });

  await editor
    .getByLabel('Profile name', { exact: true })
    .fill('Renamed without a key');
  await editor
    .getByRole('button', { name: 'Save profile', exact: true })
    .click();
  await expect(editor).toHaveCount(0);
  await expect(profileRow(page, 'Renamed without a key')).toBeVisible();
  expect(fixture.profileWrites).toHaveLength(2);
  expect(fixture.profileWrites[1]).toMatchObject({
    method: 'PUT',
    id: detailedProfileId,
    body: { expectedRevision: '2', apiKey: { operation: 'keep' } },
  });
  expect(fixture.errors).toEqual([]);
});

test('long names stay available and inline profile badges align across rows', async ({
  page,
}) => {
  const fastName = 'Synthetic long profile '.padEnd(80, 'W');
  await page.setViewportSize({ width: 1440, height: 900 });
  const fixture = await aiProfilesFixture(page, { fastName });
  await page.goto('/myboards');
  const phaseBadge = await badgeAppearance(
    page.locator('.board-tile .tile-badges .phase-label').first(),
  );
  await openPersonalProfiles(page);
  const row = profileRow(page, fastName);
  const name = row.locator('.profile-row-name');
  const badges = row.locator('.profile-badges');
  const type = badges.getByText('Generative', { exact: true });
  const primary = badges.getByText('Default', { exact: true });
  const nextType = profileRow(page, 'Detailed summaries').getByText(
    'Generative',
    { exact: true },
  );
  expect(await badgeAppearance(type)).toEqual(phaseBadge);
  expect(await badgeAppearance(primary)).toMatchObject({
    font: phaseBadge.font,
    letterSpacing: phaseBadge.letterSpacing,
    padding: phaseBadge.padding,
    radius: phaseBadge.radius,
  });
  await expect(name).toHaveText(fastName);
  await expect(name).toHaveAttribute('title', fastName);
  await expect(name).toHaveCSS('font-weight', '400');
  await expect(name).toHaveCSS('white-space', 'normal');
  await expect
    .poll(() => name.evaluate((node) => node.scrollWidth > node.clientWidth))
    .toBe(false);
  for (const width of [1440, 761]) {
    await page.setViewportSize({ width, height: 900 });
    const [nameBox, typeBox, defaultBox, nextTypeBox, rowBox, actionsBox] =
      await Promise.all([
        name.boundingBox(),
        type.boundingBox(),
        primary.boundingBox(),
        nextType.boundingBox(),
        row.boundingBox(),
        row.locator('.ai-actions').boundingBox(),
      ]);
    expect(nameBox.height).toBeGreaterThan(21);
    expect(actionsBox.x + actionsBox.width).toBeLessThanOrEqual(
      rowBox.x + rowBox.width + 1,
    );
    expect(typeBox.x).toBeGreaterThanOrEqual(nameBox.x + nameBox.width);
    expect(defaultBox.x).toBeGreaterThanOrEqual(typeBox.x + typeBox.width);
    expect(defaultBox.x + defaultBox.width).toBeLessThanOrEqual(actionsBox.x);
    expect(Math.abs(defaultBox.y - typeBox.y)).toBeLessThan(2);
    expect(Math.abs(nextTypeBox.x - typeBox.x)).toBeLessThan(2);
    expect(
      Math.abs(typeBox.y + typeBox.height / 2 - nameBox.y - nameBox.height / 2),
    ).toBeLessThan(2);
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(name).toHaveAttribute('title', fastName);
  const [typeMobile, defaultMobile, rowMobile] = await Promise.all([
    type.boundingBox(),
    primary.boundingBox(),
    row.boundingBox(),
  ]);
  expect(defaultMobile.x).toBeGreaterThanOrEqual(
    typeMobile.x + typeMobile.width,
  );
  expect(
    Math.abs(
      defaultMobile.y +
        defaultMobile.height / 2 -
        typeMobile.y -
        typeMobile.height / 2,
    ),
  ).toBeLessThan(2);
  expect(rowMobile.x + rowMobile.width).toBeLessThanOrEqual(390);
  expect(fixture.profileWrites).toEqual([]);
  expect(fixture.errors).toEqual([]);
});

test('mobile deletion in Russian can cancel and leaves the default unset', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const fixture = await aiProfilesFixture(page, {
    language: 'ru',
    theme: 'dark',
  });
  await page.goto('/myboards');
  const phaseBadge = await badgeAppearance(
    page.locator('.board-tile .tile-badges .phase-label').first(),
  );
  const newBoard = page.getByRole('button', { name: 'Новая доска' });
  const createBackground = await newBoard.evaluate(
    (button) => getComputedStyle(button).backgroundColor,
  );
  await page.goto('/profile');
  await page.getByRole('tab', { name: 'ИИ-функции', exact: true }).click();
  const heading = page.getByRole('heading', {
    name: 'Мои ИИ-профили',
    exact: true,
  });
  const create = page.getByRole('button', {
    name: 'Новый профиль',
    exact: true,
  });
  await expect(heading).toBeVisible();
  await expect(create).toBeVisible();
  await expect(create).toHaveCSS('background-color', createBackground);
  await expect(create.locator('svg')).toHaveCSS('width', '16px');
  const [headingBox, createBox] = await Promise.all([
    heading.boundingBox(),
    create.boundingBox(),
  ]);
  expect(createBox.x).toBeGreaterThan(headingBox.x + headingBox.width);
  expect(
    Math.abs(
      createBox.y + createBox.height / 2 - headingBox.y - headingBox.height / 2,
    ),
  ).toBeLessThan(2);
  const current = profileRow(page, 'Fast summaries');
  const remove = current.getByRole('button', { name: 'Удалить', exact: true });
  const edit = current.getByRole('button', {
    name: 'Редактировать',
    exact: true,
  });
  await expect(current).toHaveCSS('border-top-width', '0px');
  await expect(remove).toBeVisible();
  await expect(edit).toBeVisible();
  await expect(remove).toHaveClass('button danger-outline');
  await expect(edit).toHaveClass('button secondary');
  const [removeBox, editBox] = await Promise.all([
    remove.boundingBox(),
    edit.boundingBox(),
  ]);
  expect(removeBox.height).toBeGreaterThanOrEqual(editBox.height - 1);
  expect(
    await badgeAppearance(current.getByText('Генеративный', { exact: true })),
  ).toEqual(phaseBadge);
  expect(
    await badgeAppearance(current.getByText('По умолчанию', { exact: true })),
  ).toMatchObject({
    font: phaseBadge.font,
    letterSpacing: phaseBadge.letterSpacing,
    padding: phaseBadge.padding,
    radius: phaseBadge.radius,
  });
  const confirmation = page.getByRole('dialog', {
    name: /^Удалить профиль.*Fast summaries/,
  });
  await remove.click();
  await expect(confirmation).toBeVisible();
  await expect(
    confirmation.getByRole('button', { name: 'Удалить', exact: true }),
  ).toHaveClass('button danger');
  expect(fixture.profileWrites).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(confirmation).toHaveCount(0);
  await expect(remove).toBeFocused();
  await expect(
    current.getByText('По умолчанию', { exact: true }),
  ).toBeVisible();
  expect(fixture.profileWrites).toEqual([]);

  await remove.click();
  await confirmation
    .getByRole('button', { name: 'Удалить', exact: true })
    .click();
  await expect(current).toHaveCount(0);
  const remaining = profileRow(page, 'Detailed summaries');
  await expect(remaining).toBeVisible();
  await expect(remaining).toHaveCSS('border-top-width', '0px');
  await expect(
    remaining.getByText('По умолчанию', { exact: true }),
  ).toHaveCount(0);
  expect(fixture.profileWrites).toEqual([
    {
      method: 'DELETE',
      id: fastProfileId,
      action: undefined,
      body: { expectedRevision: '1' },
    },
  ]);
  expect(fixture.previews).toEqual([]);
  expect(fixture.jobs).toEqual([]);
  expect(fixture.errors).toEqual([]);
});

for (const systemAvailable of [true, false]) {
  test(`consent without a default profile ${systemAvailable ? 'preselects an available system route' : 'shows the exhausted system route and requires an explicit personal route'}`, async ({
    page,
  }) => {
    const fixture = await aiProfilesFixture(page, {
      noDefault: true,
      systemAvailable,
    });
    await page.goto('/myboards');
    await openAiViewer(page);
    const dialog = summaryDialog(page);
    await dialog
      .getByRole('button', { name: 'Create again', exact: true })
      .click();
    const choice = routeChoice(dialog);
    const meta = dialog.getByRole('table');
    const quota = metaValue(meta, /^Quota$/);
    const send = confirmGeneration(dialog);
    await expect(choice).toHaveAccessibleName(/System profile · system-model/);
    await expect(metaValue(meta, /^Profile owner$/)).toHaveText('System');
    await expect(metaValue(meta, /^Model$/)).toHaveText('system-model');
    await expect(metaValue(meta, /^Service address$/)).toContainText(
      'https://system.example',
    );
    await expect(meta.getByRole('rowheader').last()).toHaveText('AI profiles');
    await expect(
      metaValue(meta, /^AI profiles$/).getByRole('link', {
        name: 'Create an AI profile',
        exact: true,
      }),
    ).toBeVisible();

    if (systemAvailable) {
      await expect(quota).toHaveText('2 remaining today');
      await expect(send).toBeEnabled();
      expect(fixture.previews.map(({ selection }) => selection)).toEqual([
        { source: 'system' },
      ]);
    } else {
      const nextAvailable = dialog.getByText(
        /^You can generate again starting /,
      );
      await expect(quota).toHaveText(
        /^Exhausted You can generate again starting /,
      );
      await expect(nextAvailable).toBeVisible();
      await expect(send).toBeDisabled();
      expect(fixture.previews).toEqual([]);
      await openChoice(choice);
      await expect(
        dialog.getByRole('menuitemradio', {
          name: /^System profile/,
          checked: true,
        }),
      ).toBeDisabled();
      const personalPreview = fixture.deferNextPreview();
      try {
        await dialog
          .getByRole('menuitemradio', { name: /^Detailed summaries/ })
          .click();
        await personalPreview.received;
        await expect(choice).toHaveAccessibleName(/Detailed summaries/);
        await expect(send).toBeDisabled();
        await expect(nextAvailable).toHaveCount(0);
      } finally {
        personalPreview.release();
      }
      await expect(quota).toHaveText('Not applicable');
      await expect(send).toBeEnabled();
      await openChoice(choice);
      await expect(
        dialog.getByRole('menuitemradio', {
          name: 'System profile · system-model · Quota: exhausted',
          exact: true,
        }),
      ).toBeDisabled();
      await page.keyboard.press('Escape');
      expect(fixture.previews.map(({ selection }) => selection)).toEqual([
        { source: 'profile', profileId: detailedProfileId },
      ]);
    }
    expect(fixture.jobs).toEqual([]);
    expect(fixture.profileWrites).toEqual([]);
    expect(fixture.errors).toEqual([]);
  });
}

test('exhausted system quota is shown in consent when neither personal profile has a model', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const fixture = await aiProfilesFixture(page, {
    language: 'ru',
    fastModel: '',
    detailedModel: '',
    systemAvailable: false,
    systemProvider: 'cloudflare-workers-ai',
    profileSharing: true,
  });
  await page.route('**/api/preferences/ai-profile-sharing', (route) =>
    route.fulfill({
      json: { incoming: [], outgoing: [], pendingIncomingCount: 0 },
    }),
  );
  await page.goto('/myboards');
  await openAiViewer(page);
  const dialog = summaryDialog(page);
  const nextAvailableText = /^Следующая генерация будет доступна с /;
  const nextAvailable = dialog.getByText(nextAvailableText);
  const regenerate = dialog.getByRole('button', {
    name: 'Создать заново',
    exact: true,
  });
  await expect(nextAvailable).toHaveCount(0);
  await regenerate.click();
  const choice = dialog.getByRole('button', { name: /^Профиль:/ });
  await expect(choice).toHaveAccessibleName(/Системный профиль · system-model/);
  await openChoice(choice);
  await expect(
    dialog.getByRole('menuitemradio', {
      name: 'Системный профиль · system-model · Квота: исчерпана',
      checked: true,
    }),
  ).toBeDisabled();
  await page.keyboard.press('Escape');
  const meta = dialog.getByRole('table');
  const quota = metaValue(meta, /^Квота$/);
  await expect(
    meta.getByRole('rowheader', { name: 'Название профиля' }),
  ).toHaveCount(0);
  await expect(meta.getByRole('rowheader').first()).toHaveText('Профиль');
  await expect(
    metaValue(meta, 'Профиль').getByRole('button', {
      name: /^Профиль:/,
    }),
  ).toBeVisible();
  const setupLinkText = { name: 'Создать ИИ-профиль', exact: true };
  const profiles = metaValue(meta, /^ИИ-профили$/);
  const setupLink = profiles.getByRole('link', setupLinkText);
  const request = profiles.getByRole('button', {
    name: 'Запросить подключение',
    exact: true,
  });
  await expect(metaValue(meta, /^Модель$/)).toHaveText('system-model');
  await expect(metaValue(meta, /^Провайдер$/)).toHaveText(
    'Cloudflare Workers AI',
  );
  await expect(metaValue(meta, /^Адрес сервиса$/)).toContainText(
    'https://system.example',
  );
  await expect(metaValue(meta, /^Адрес сервиса$/)).toContainText(
    'Фактический обработчик запроса определяется выбранным сервисом.',
  );
  await expect(quota).toHaveText(/^Исчерпана Следующая генерация/);
  await expect(quota.getByText(nextAvailableText)).toContainText(
    '00:00 · Europe/Moscow',
  );
  await expect(setupLink).toBeVisible();
  await expect(request).toBeVisible();
  await expect(dialog.getByRole('link', setupLinkText)).toHaveCount(1);
  await expect(setupLink).toHaveCSS('text-decoration-line', 'none');
  const disclosure = dialog.getByText(/^После подтверждения запроса/);
  const freeze = dialog.getByText(/^После создания запроса на ИИ-сводку/);
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    const gap = await disclosure.evaluate((node) =>
      Number.parseFloat(getComputedStyle(node.parentElement).rowGap),
    );
    const [above, below] = await Promise.all([
      disclosure.boundingBox(),
      freeze.boundingBox(),
    ]);
    expect(Math.abs(below.y - above.y - above.height - gap)).toBeLessThan(1);
    const [reset, link, requestBox] = await Promise.all([
      quota.getByText(nextAvailableText).boundingBox(),
      setupLink.boundingBox(),
      request.boundingBox(),
    ]);
    expect(link.y).toBeGreaterThanOrEqual(reset.y + reset.height);
    expect(Math.abs(link.x - reset.x)).toBeLessThan(1);
    if (width === 1440) {
      expect(requestBox.x).toBeGreaterThan(link.x + link.width);
      expect(Math.abs(requestBox.y - link.y)).toBeLessThan(1);
    }
    await dialog.screenshot({
      path: info.outputPath(`quota-setup-${width}.png`),
    });
  }
  await expect(
    dialog.getByRole('button', { name: 'Передать данные и создать' }),
  ).toBeDisabled();
  await openChoice(choice);
  await expect(
    dialog.getByRole('menuitemradio', {
      name: /^Системный профиль/,
      checked: true,
    }),
  ).toBeDisabled();
  await expect(
    dialog.getByRole('menuitemradio', {
      name: 'Fast summaries · Для профиля не задана модель',
    }),
  ).toBeDisabled();
  await page.keyboard.press('Escape');
  await dialog.getByRole('button', { name: 'Отмена', exact: true }).click();
  await expect(nextAvailable).toHaveCount(0);
  await regenerate.click();
  await setupLink.click();
  await expect(page).toHaveURL(/\/profile\?tab=ai$/);
  await expect(
    page.getByRole('tab', { name: 'ИИ-профили', exact: true }),
  ).toHaveAttribute('aria-selected', 'true');
  await expect(
    page.getByRole('dialog', { name: 'Новый профиль' }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Новый профиль' })).toHaveCount(
    0,
  );
  await expect(page.getByRole('heading', { name: 'ИИ-профили' })).toBeVisible();
  expect(fixture.previews).toEqual([]);
  expect(fixture.jobs).toEqual([]);
  expect(fixture.profileWrites).toEqual([]);
  expect(fixture.errors).toEqual([]);
});

test('consent switches explicitly between system and personal routes', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const fixture = await aiProfilesFixture(page, { theme: 'dark' });
  await page.goto('/myboards');
  await openAiViewer(page);
  const dialog = summaryDialog(page);
  await dialog
    .getByRole('button', { name: 'Create again', exact: true })
    .click();
  const meta = dialog.getByRole('table');
  const quota = metaValue(meta, /^Quota$/);
  const owner = metaValue(meta, /^Profile owner$/);

  await expect(routeChoice(dialog)).toHaveAccessibleName(/Fast summaries/);
  expect((await routeChoice(dialog).boundingBox()).height).toBe(36);
  await expect(owner).toHaveText('You');
  await expect(
    meta.getByRole('rowheader', { name: 'Profile name' }),
  ).toHaveCount(0);
  await expect(meta.getByRole('rowheader').first()).toHaveText('Profile');
  await expect(
    metaValue(meta, 'Profile').getByRole('button', {
      name: /^Profile:/,
    }),
  ).toBeVisible();
  await expect
    .poll(() => fixture.previews.at(-1)?.selection)
    .toEqual({
      source: 'profile',
      profileId: fastProfileId,
    });
  await expect(quota).toHaveText('Not applicable');
  await choose(dialog, routeChoice(dialog), /^System profile/);
  await expect(meta.getByRole('rowheader').last()).toHaveText('AI profiles');
  await expect(owner).toHaveText('System');
  await expect(quota).toHaveText('2 remaining today');
  await expect
    .poll(() => fixture.previews.at(-1)?.selection)
    .toEqual({ source: 'system' });
  await expect(routeChoice(dialog)).toHaveAccessibleName(/System profile/);
  expect(fixture.jobs).toEqual([]);

  await choose(dialog, routeChoice(dialog), /^Detailed summaries/);
  await expect
    .poll(() => fixture.previews.at(-1)?.selection)
    .toEqual({
      source: 'profile',
      profileId: detailedProfileId,
    });
  await expect(dialog).toContainText('detail-model');
  await expect(quota).toHaveText('Not applicable');
  expect(fixture.jobs).toEqual([]);
  await confirmGeneration(dialog).click();

  await expect
    .poll(() => fixture.acceptedJobs)
    .toEqual([{ source: 'profile', profileId: detailedProfileId }]);
  await expect(
    dialog.getByRole('button', { name: 'Cancel request', exact: true }),
  ).toBeVisible();
  expect(fixture.jobs).toHaveLength(1);
  expect(fixture.profileWrites).toEqual([]);
  expect(fixture.errors).toEqual([]);
});

test('rapid connection changes keep consent visible and accept only the latest signed preview', async ({
  page,
}) => {
  const fixture = await aiProfilesFixture(page);
  await page.goto('/myboards');
  await openAiViewer(page);
  const dialog = summaryDialog(page);
  await dialog
    .getByRole('button', { name: 'Create again', exact: true })
    .click();
  const confirm = confirmGeneration(dialog);
  await expect(confirm).toBeEnabled();
  const meta = dialog.getByRole('table');
  const model = metaValue(meta, /^Model$/);
  const provider = metaValue(meta, /^Provider$/);
  const address = metaValue(meta, /^Service address$/);
  const quota = metaValue(meta, /^Quota$/);
  await expect(model).toHaveText('fast-model');
  const originalMeta = await meta.elementHandle();
  const originalConfirm = await confirm.elementHandle();
  const original = fixture.previews[0];

  const detailed = fixture.deferNextPreview();
  const latest = fixture.deferNextPreview();
  try {
    await choose(dialog, routeChoice(dialog), /^Detailed summaries/);
    const staleResponse = await detailed.received;
    expect(staleResponse.selection).toEqual({
      source: 'profile',
      profileId: detailedProfileId,
    });
    await expect(model).toHaveText('detail-model');
    await expect(provider).toHaveText('—');
    await expect(address.getByRole('status')).toHaveText('Loading…');
    await expect(quota).toHaveText('—');
    await expect(meta).toBeVisible();
    await expect(confirm).toBeVisible();
    await expect(confirm).toBeDisabled();
    expect(
      await meta.evaluate((el, before) => el === before, originalMeta),
    ).toBe(true);
    expect(
      await confirm.evaluate((el, before) => el === before, originalConfirm),
    ).toBe(true);

    await choose(dialog, routeChoice(dialog), /^Fast summaries/);
    const currentResponse = await latest.received;
    expect(currentResponse.selection).toEqual({
      source: 'profile',
      profileId: fastProfileId,
    });
    expect(currentResponse.commandId).not.toBe(original.commandId);
    expect(currentResponse.commandId).not.toBe(staleResponse.commandId);
    detailed.release();
    await detailed.completed;
    await expect(model).toHaveText('fast-model');
    await expect(meta).toHaveAttribute('aria-busy', 'true');
    await expect(confirm).toBeDisabled();
    expect(fixture.jobs).toEqual([]);

    latest.release();
    await latest.completed;
    await expect(meta).toHaveAttribute('aria-busy', 'false');
    await expect(provider).toHaveText('OpenAI-compatible');
    await expect(address).toContainText('https://personal.example/v1');
    await expect(quota).toHaveText('Not applicable');
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await expect
      .poll(() => fixture.acceptedJobs)
      .toEqual([{ source: 'profile', profileId: fastProfileId }]);
    expect(fixture.jobs).toHaveLength(1);
    expect(fixture.jobs[0]).toMatchObject({
      commandId: currentResponse.commandId,
      previewToken: currentResponse.previewToken,
    });
    expect(fixture.profileWrites).toEqual([]);
    expect(fixture.errors).toEqual([]);
  } finally {
    detailed.release();
    latest.release();
  }
});

test('a profile without a model is disabled with the short Russian reason', async ({
  page,
}) => {
  const fixture = await aiProfilesFixture(page, {
    language: 'ru',
    detailedModel: null,
  });
  await page.goto('/myboards');
  await openAiViewer(page);
  const dialog = summaryDialog(page);
  await dialog
    .getByRole('button', { name: 'Создать заново', exact: true })
    .click();
  const confirm = dialog.getByRole('button', {
    name: 'Передать данные и создать',
    exact: true,
  });
  await expect(confirm).toBeEnabled();
  const routes = dialog.getByRole('button', { name: /^Профиль/ });
  await openChoice(routes);
  const unavailable = dialog.getByRole('menuitemradio', {
    name: 'Detailed summaries · Для профиля не задана модель',
    exact: true,
  });
  await expect(unavailable).toBeDisabled();
  expect(fixture.previews.map(({ selection }) => selection)).toEqual([
    { source: 'profile', profileId: fastProfileId },
  ]);
  expect(fixture.jobs).toEqual([]);
  expect(fixture.errors).toEqual([]);
});

test('a rejected confirmation for the current profile renews only its preview', async ({
  page,
}) => {
  const fixture = await aiProfilesFixture(page);
  let rejected;
  await page.route('**/api/boards/*/ai-summary/jobs', async (route) => {
    if (rejected) return route.fallback();
    const body = route.request().postDataJSON();
    rejected = body.previewToken;
    await route.fulfill({
      status: 409,
      json: {
        ok: false,
        status: 'rejected',
        commandId: body.commandId,
        code: 'AI_CONFIRMATION_CHANGED',
        message: 'AI_CONFIRMATION_CHANGED',
      },
    });
  });
  await page.goto('/myboards');
  await openAiViewer(page);
  const dialog = summaryDialog(page);
  await dialog
    .getByRole('button', { name: 'Create again', exact: true })
    .click();
  const confirm = confirmGeneration(dialog);
  await confirm.click();
  const retry = dialog.getByRole('button', { name: 'Try again', exact: true });
  await expect(retry).toBeEnabled();
  await expect(
    dialog.getByRole('heading', { name: 'Create AI Summary?' }),
  ).toBeVisible();
  expect(fixture.acceptedJobs).toEqual([]);
  const old = fixture.previews.at(-1);
  await retry.click();
  await expect(confirm).toBeEnabled();
  expect(fixture.previews.at(-1).selection).toEqual(old.selection);
  expect(fixture.previews.at(-1).commandId).not.toBe(old.commandId);
  expect(fixture.acceptedJobs).toEqual([]);
  await confirm.click();
  await expect.poll(() => fixture.acceptedJobs.length).toBe(1);
  expect(fixture.jobs[0].previewToken).not.toBe(rejected);
});

test('a revoked selection requires new consent without fallback', async ({
  page,
}) => {
  const fixture = await aiProfilesFixture(page);
  await page.goto('/myboards');
  await openAiViewer(page);
  const dialog = summaryDialog(page);
  await dialog
    .getByRole('button', { name: 'Create again', exact: true })
    .click();
  await expect(confirmGeneration(dialog)).toBeEnabled();
  await expect(routeChoice(dialog)).toHaveAccessibleName(/Fast summaries/);
  const original = fixture.previews.at(-1);
  expect(original.selection).toEqual({
    source: 'profile',
    profileId: fastProfileId,
  });

  fixture.removeProfile(fastProfileId);
  await confirmGeneration(dialog).click();
  await expect(dialog).toContainText(
    'The request details changed. Review the connection and confirm sending the data again.',
  );
  expect(fixture.jobs).toHaveLength(1);
  expect(fixture.jobs[0].commandId).toBe(original.commandId);
  expect(fixture.acceptedJobs).toEqual([]);
  const previewCount = fixture.previews.length;
  await dialog
    .getByRole('button', { name: 'Create again', exact: true })
    .click();
  await expect(routeChoice(dialog)).toHaveAccessibleName(
    'Profile: Choose a connection',
  );
  await expect(confirmGeneration(dialog)).toBeDisabled();
  expect(fixture.previews).toHaveLength(previewCount);
  expect(fixture.jobs).toHaveLength(1);
  expect(fixture.profileWrites).toEqual([]);
  expect(fixture.errors).toEqual([]);
});

test('disabled AI does not load personal profiles or start previews', async ({
  page,
}) => {
  const fixture = await aiProfilesFixture(page, { enabled: false });
  await page.goto('/profile');
  await expect(
    page.getByRole('tab', { name: 'Personalization' }),
  ).toBeVisible();
  await expect(
    page.getByRole('tab', { name: 'AI-features', exact: true }),
  ).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'AI profiles' })).toHaveCount(
    0,
  );
  expect(fixture.profileReads).toEqual([]);
  expect(fixture.profileWrites).toEqual([]);
  expect(fixture.previews).toEqual([]);
  expect(fixture.jobs).toEqual([]);
  expect(fixture.errors).toEqual([]);
});

test('analytics-only profile editor saves the connection then selects a model from its embedding catalog', async ({
  page,
}) => {
  const fixture = await aiProfilesFixture(page, {
    analytics: true,
    enabled: false,
  });
  await page.route('**/api/preferences/ai-profile-sharing', (r) =>
    r.fulfill({
      json: { incoming: [], outgoing: [], pendingIncomingCount: 0 },
    }),
  );
  await page.goto('/profile?tab=ai');
  await page.getByRole('button', { name: 'New profile', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New profile', exact: true });
  await dialog
    .getByLabel('Profile name', { exact: true })
    .fill('Synthetic embeddings');
  const provider = dialog.getByRole('button', { name: /^Provider:/ });
  await choose(dialog, provider, 'Anthropic');
  const type = dialog.getByRole('button', { name: /^Profile type:/ });
  await choose(dialog, type, 'Embedding');
  await expect(provider).toHaveAccessibleName('Provider: OpenAI');
  await provider.click();
  await expect(dialog.getByRole('menuitemradio')).toHaveCount(3);
  await expect(
    dialog.getByRole('menuitemradio', {
      name: 'OpenAI-compatible',
      exact: true,
    }),
  ).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(
    dialog.getByRole('button', { name: /^Connection:/ }),
  ).toHaveAccessibleName(/Global proxy/i);
  const model = dialog.getByLabel('Model', { exact: true });
  const catalog = dialog.getByRole('button', { name: /^Model list/ });
  const next = dialog.getByRole('button', { name: 'Continue', exact: true });
  await expect(model).toHaveCount(0);
  await expect(catalog).toHaveCount(0);
  await expect(next).toBeDisabled();
  await dialog.getByLabel('API key', { exact: true }).fill(syntheticKey);
  await next.click();
  await expect(type).toBeDisabled();
  await expect(model).toBeFocused();
  const save = dialog.getByRole('button', { name: 'Save', exact: true });
  await expect(save).toBeDisabled();
  await openChoice(catalog);
  await expect(dialog.getByRole('menuitemradio')).toHaveCount(1);
  await dialog
    .getByRole('menuitemradio', { name: /Synthetic embedding model/ })
    .click();
  await expect(model).toHaveValue('synthetic-embed-v1');
  await save.click();
  await expect(dialog).toHaveCount(0);
  await expect(profileRow(page, 'Synthetic embeddings')).toContainText(
    'Embedding',
  );
  expect(fixture.profileWrites).toHaveLength(2);
  const [create, update] = fixture.profileWrites;
  expect(create).toMatchObject({
    method: 'POST',
    body: {
      type: 'embedding',
      route: { provider: 'openai' },
      transportMode: 'global_proxy',
      apiKey: { operation: 'replace' },
    },
  });
  expect(create.body.route).not.toHaveProperty('model');
  expect(fixture.matchesKey(create, syntheticKey)).toBe(true);
  expect(fixture.catalogReads).toEqual([
    { id: createdProfileId, expectedRevision: '1' },
  ]);
  expect(update).toMatchObject({
    method: 'PUT',
    id: createdProfileId,
    body: {
      expectedRevision: '1',
      apiKey: { operation: 'keep' },
      route: { model: 'synthetic-embed-v1' },
    },
  });
});

test('a Cloudflare embedding profile saves the account and selects a Workers AI model', async ({
  page,
}) => {
  const accountId = 'a'.repeat(32);
  const modelId = '@cf/baai/bge-base-en-v1.5';
  const fixture = await aiProfilesFixture(page, {
    analytics: true,
    theme: 'dark',
  });
  await page.route('**/api/preferences/ai-profile-sharing', (r) =>
    r.fulfill({
      json: { incoming: [], outgoing: [], pendingIncomingCount: 0 },
    }),
  );
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('/profile?tab=ai');
  await page.getByRole('button', { name: 'New profile', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New profile', exact: true });
  await dialog.getByLabel('Profile name').fill('Cloudflare embeddings');
  await choose(
    dialog,
    dialog.getByRole('button', { name: /^Profile type:/ }),
    'Embedding',
  );
  await choose(
    dialog,
    dialog.getByRole('button', { name: /^Provider:/ }),
    'Cloudflare Workers AI',
  );
  await dialog.getByLabel('Cloudflare Account ID').fill(accountId);
  await dialog.getByLabel('API key', { exact: true }).fill(syntheticKey);
  await dialog.getByRole('button', { name: 'Continue', exact: true }).click();
  await openChoice(dialog.getByRole('button', { name: /^Model list/ }));
  await dialog
    .getByRole('menuitemradio', { name: /Synthetic embedding model/ })
    .click();
  await expect(dialog.getByLabel('Model', { exact: true })).toHaveValue(
    modelId,
  );
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(profileRow(page, 'Cloudflare embeddings')).toContainText(
    'Embedding',
  );
  const [create, update] = fixture.profileWrites;
  expect(create.body).toMatchObject({
    type: 'embedding',
    route: { provider: 'cloudflare-workers-ai', accountId, authMode: 'bearer' },
  });
  expect(fixture.matchesKey(create, syntheticKey)).toBe(true);
  expect(fixture.catalogReads).toEqual([
    { id: createdProfileId, expectedRevision: '1' },
  ]);
  expect(update.body.route).toMatchObject({ accountId, model: modelId });
});
