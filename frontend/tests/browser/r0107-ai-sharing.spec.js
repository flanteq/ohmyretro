import { expect, test } from '@playwright/test';
import {
  aiActor,
  aiBoard,
  consentTableValue,
  openAiViewer,
} from './r16-ai-summary-fixture';
import {
  aiProfilesFixture,
  detailedProfileId,
  fastProfileId,
} from './r0101-ai-profiles-fixture';

const ownerId = '82000000-0000-4000-8000-000000000001';
const grantId = '82000000-0000-4000-8000-000000000002';
const boardPath = '/api/boards/' + aiBoard + '/ai-summary';
const sharingPath = '/api/preferences/ai-profile-sharing';
const profilesPath = '/api/preferences/ai-profiles';
const profileOwner = { id: ownerId, name: 'Morgan' };
const requester = { id: aiActor, name: 'Alex' };
const pending = { id: grantId, status: 'pending', requester, profileOwner };
const option = {
  grantId,
  profileId: fastProfileId,
  profileName: 'Team summaries',
  profileOwnerName: 'Morgan',
  provider: 'openai-compatible',
  model: 'team-model',
  available: true,
  remaining: 2,
};

function sharingSession(route) {
  expect(route.request().headers()['x-session-id']).toBe('ai-fixture-session');
}

async function fits(page) {
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth,
    ),
  ).toBe(true);
  for (const dialog of await page.getByRole('dialog').all()) {
    expect(
      await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    ).toBe(true);
  }
}
test('request by exact ID without a local or server route, then select and confirm the shared destination', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const fixture = await aiProfilesFixture(page, { profileSharing: true });
  let outgoing = [],
    grants = [];
  let sent,
    job,
    previews = 0;
  const jobAttempts = [];
  const renewedId = '82000000-0000-4000-8000-000000000004';
  let renewOnEnqueue = false;
  let previewGate = Promise.resolve();
  await page.route('**' + sharingPath, (route) => {
    sharingSession(route);
    return route.fulfill({
      json: { incoming: [], outgoing, pendingIncomingCount: 0 },
    });
  });
  await page.route('**' + boardPath, (route) => {
    const snapshot = fixture.snapshot();
    return route.fulfill({
      json: {
        ...snapshot,
        capabilities: {
          ...snapshot.capabilities,
          canRequestSharedProfile: true,
        },
        routeOptions: {
          profiles: [],
          system: null,
          sharedProfiles: grants,
          unavailableReason: null,
        },
      },
    });
  });
  await page.route('**' + boardPath + '/sharing-recipients', (route) =>
    route.fulfill({ json: { recipients: [] } }),
  );
  await page.route('**' + boardPath + '/sharing-requests', (route) => {
    sharingSession(route);
    sent = route.request().postDataJSON();
    outgoing = [pending];
    return route.fulfill({ json: { sharing: pending } });
  });
  await page.route('**' + boardPath + '/preview', async (route) => {
    const body = route.request().postDataJSON();
    expect(body.selection).toEqual({
      source: 'shared',
      grantId: grants[0].grantId,
    });
    const number = ++previews;
    const remaining = grants[0].remaining;
    await previewGate;
    return route.fulfill({
      json: {
        ...body,
        protocol: 'ai-summary-v1',
        boardId: aiBoard,
        previewToken: 'sample-preview-' + number,
        expiresAt: new Date(Date.now() + 300000).toISOString(),
        profileName: option.profileName,
        profileOwnerName: 'Morgan',
        remaining,
        route: {
          source: 'user_override',
          provider: 'openai-compatible',
          model: 'team-model',
          transportMode: 'direct',
          authMode: 'none',
          recipient: {
            origin: 'https://team.example',
            basePath: '/v1',
            downstreamKnown: false,
          },
        },
      },
    });
  });
  await page.route('**' + boardPath + '/jobs', (route) => {
    const request = route.request().postDataJSON();
    jobAttempts.push(request.previewToken);
    if (renewOnEnqueue) {
      renewOnEnqueue = false;
      grants = [{ ...option, grantId: renewedId, remaining: 1 }];
      outgoing = [{ ...outgoing[0], id: renewedId, used: 1, remaining: 1 }];
      return route.fulfill({
        status: 429,
        json: { code: 'AI_SHARING_LIMIT_EXCEEDED' },
      });
    }
    job = request;
    fixture.queue();
    const snapshot = fixture.snapshot();
    return route.fulfill({
      json: {
        protocol: 'ai-summary-v1',
        ok: true,
        status: 'applied',
        boardId: aiBoard,
        revision: snapshot.revision,
        commandId: job.commandId,
        replayed: false,
        receipt: {
          jobId: snapshot.activeJob.id,
          acceptedRevision: snapshot.revision,
          status: 'applied',
        },
        aiSummary: snapshot,
      },
      status: 202,
    });
  });
  await page.goto('/myboards');
  await openAiViewer(page);
  const viewer = page.locator('.ai-summary-dialog');
  const requestButton = viewer.getByRole('button', {
    name: 'Request a connection',
  });
  await expect(requestButton).toHaveCount(0);
  await viewer.getByRole('button', { name: 'Create again' }).click();
  const setup = consentTableValue(viewer.getByRole('table'), 'AI profiles');
  await expect(
    setup.getByRole('link', { name: 'Create an AI profile' }),
  ).toBeVisible();
  await expect(
    setup.getByRole('button', { name: 'Request a connection' }),
  ).toBeVisible();
  await requestButton.click();
  const request = page.getByRole('dialog', { name: 'Request a connection' });
  const send = request.getByRole('button', { name: 'Send request' });
  await expect(send).toBeDisabled();
  await request.getByRole('textbox', { name: /User ID/ }).fill(aiActor);
  await expect(send).toBeDisabled();
  await request.getByRole('textbox', { name: /User ID/ }).fill(ownerId);
  await send.click();
  await expect(request).toHaveCount(0);
  expect(sent).toEqual({ profileOwnerId: ownerId });
  const shared = {
    ...pending,
    status: 'accepted',
    profileId: option.profileId,
    profileName: option.profileName,
    provider: option.provider,
    model: option.model,
    limit: 2,
    used: 0,
    remaining: 2,
  };
  outgoing = [shared];
  grants = [option];
  const granted = page.waitForResponse((response) =>
    response.url().endsWith(boardPath),
  );
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await granted;
  const choice = viewer.getByRole('button', { name: /^Profile/ });
  const sharedLabel = 'Delegated (Morgan) · Team summaries · Quota: 2';
  await choice.click();
  await viewer
    .getByRole('menuitemradio', { name: sharedLabel, exact: true })
    .click();
  await expect(choice).toHaveAccessibleName('Profile: ' + sharedLabel);
  await expect(
    viewer.getByText('https://team.example/v1', { exact: false }),
  ).toBeVisible();
  const meta = viewer.getByRole('table');
  const value = (label) => consentTableValue(meta, label);
  await expect(value(/^Profile owner$/)).toHaveText('Morgan');
  await expect(value(/^Quota$/)).toHaveText('2');
  await expect(
    meta.getByRole('rowheader', { name: /^(Scope|Runs remaining)$/ }),
  ).toHaveCount(0);
  expect(
    (await meta.getByRole('rowheader').allTextContents()).slice(-3),
  ).toEqual(['Data', 'Quota', 'AI profiles']);
  await expect(
    viewer.getByRole('button', { name: 'Send data and create' }),
  ).toBeEnabled();
  await expect(
    setup.getByRole('link', { name: 'Create an AI profile' }),
  ).toBeVisible();
  await expect(
    setup.getByRole('button', { name: 'Request a connection' }),
  ).toBeVisible();
  expect(previews).toBe(1);
  expect(job).toBeUndefined();
  await fits(page);
  await page.screenshot({ path: info.outputPath('recipient-consent.png') });

  const { promise: heldPreview, resolve: releasePreview } =
    Promise.withResolvers();
  previewGate = heldPreview;
  renewOnEnqueue = true;
  const submit = viewer.getByRole('button', { name: 'Send data and create' });
  try {
    await submit.click();
    await expect.poll(() => previews).toBe(2);
    await expect(choice).toHaveAccessibleName(
      'Profile: Delegated (Morgan) · Team summaries · Quota: 1',
    );
    await expect(submit).toBeDisabled();
    expect(jobAttempts).toEqual(['sample-preview-1']);
  } finally {
    releasePreview();
  }
  await expect(submit).toBeEnabled();
  await expect(value(/^Quota$/)).toHaveText('1');
  expect(job).toBeUndefined();

  grants = [
    {
      ...option,
      grantId: renewedId,
      remaining: 0,
      available: false,
      reason: 'AI_SHARING_LIMIT_EXCEEDED',
    },
  ];
  outgoing = [{ ...outgoing[0], used: 2, remaining: 0 }];
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(
    viewer.getByText('https://team.example/v1', { exact: false }),
  ).toHaveCount(0);
  expect(job).toBeUndefined();
  await choice.click();
  await expect(
    viewer.getByRole('menuitemradio', { name: /Team summaries/ }),
  ).toHaveCount(0);
  await page.keyboard.press('Escape');
  const nextId = '82000000-0000-4000-8000-000000000003';
  grants = [{ ...option, grantId: nextId }];
  outgoing = [{ ...shared, id: nextId, limit: 4, used: 2 }];
  const refreshed = page.waitForResponse((response) =>
    response.url().endsWith(boardPath),
  );
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await refreshed;
  await choice.click();
  await viewer
    .getByRole('menuitemradio', { name: sharedLabel, exact: true })
    .click();
  await viewer.getByRole('button', { name: 'Send data and create' }).click();
  await expect.poll(() => job?.confirmed).toBe(true);
  expect(jobAttempts).toEqual(['sample-preview-1', 'sample-preview-3']);
  expect(job.previewToken).toBe('sample-preview-3');
  expect(job).not.toHaveProperty('grantId');
  expect(job).not.toHaveProperty('profileName');
});

test('profile requests badge keeps personalization accessible and requests open only on demand', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await aiProfilesFixture(page, {
    language: 'ru',
    theme: 'dark',
    profileSharing: true,
  });
  const row = { ...pending, requester: profileOwner, profileOwner: requester };
  let accepted;
  await page.route('**' + sharingPath, (route) => {
    sharingSession(route);
    return route.fulfill({
      json: {
        incoming: [row],
        outgoing: [],
        pendingIncomingCount: row.status === 'pending' ? 1 : 0,
      },
    });
  });
  await page.route('**' + sharingPath + '/' + grantId + '/accept', (route) => {
    sharingSession(route);
    accepted = route.request().postDataJSON();
    Object.assign(row, {
      status: 'accepted',
      limit: accepted.limit,
      used: 0,
      remaining: accepted.limit,
      profileId: accepted.profileId,
      profileName: 'Fast summaries',
    });
    return route.fulfill({ json: { sharing: row } });
  });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/profile?tab=access');
  const profilesTab = page.getByRole('tab', { name: /^ИИ-профили/ });
  await expect(profilesTab).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tab', { name: 'Доступы' })).toHaveCount(0);
  await expect(
    page.getByRole('tabpanel').getByRole('heading', { name: 'Мои ИИ-профили' }),
  ).toBeVisible();
  const identity = page.locator('.profile-identity');
  await expect(identity.getByText('Мой ID:', { exact: false })).toBeVisible();
  await identity.getByRole('button', { name: 'Скопировать ID' }).click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toBe(aiActor);
  const requestButton = page.getByRole('button', {
    name: 'Запросы: 1',
  });
  const requestList = page.getByRole('dialog', {
    name: 'Запросы',
    exact: true,
  });
  const requestHint = requestList.getByText(
    'Пользователи ниже запросили доступ к вашим ИИ-профилям.',
  );
  await expect(requestList).toHaveCount(0);
  await expect(page.getByText(profileOwner.name, { exact: true })).toHaveCount(
    0,
  );
  await requestButton.click();
  await expect(
    requestList.getByText(profileOwner.name, { exact: true }),
  ).toBeVisible();
  await expect(requestHint).toBeVisible();
  const approveRequest = requestList.getByRole('button', {
    name: 'Предоставить подключение',
  });
  const closeRequests = requestList
    .locator('.modal-actions')
    .getByRole('button', { name: 'Закрыть' });
  await expect(
    requestList.getByRole('button', { name: 'Отклонить запрос' }),
  ).toBeVisible();
  const [approveBox, closeBox] = await Promise.all([
    approveRequest.boundingBox(),
    closeRequests.boundingBox(),
  ]);
  expect(closeBox.y - (approveBox.y + approveBox.height)).toBeLessThanOrEqual(
    16,
  );
  await fits(page);
  await requestList.screenshot({ path: info.outputPath('owner-requests.png') });
  await page.keyboard.press('Escape');
  await expect(requestList).toHaveCount(0);
  await expect(requestButton).toBeFocused();
  await page.goto('/myboards');
  const profileLink = page.getByRole('link', { name: /входящие запросы.*1/i });
  await expect(profileLink.locator('.incoming-count')).toHaveText('1');
  await profileLink.click();
  await expect(page).toHaveURL(/\/profile$/);
  await expect(
    page.getByRole('tab', { name: 'Персонализация' }),
  ).toHaveAttribute('aria-selected', 'true');
  await expect(requestList).toHaveCount(0);
  await expect(profilesTab).toHaveAccessibleName('ИИ-профили · Запросы: 1');
  await expect(profilesTab.locator('.status-badge')).toHaveText('1');
  await fits(page);
  await profilesTab.click();
  await expect(page).toHaveURL(/\/profile\?tab=ai$/);
  await expect(profilesTab).toHaveAttribute('aria-selected', 'true');
  await expect(requestList).toHaveCount(0);
  await requestButton.click();
  await requestList
    .getByRole('button', { name: 'Предоставить подключение', exact: true })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Предоставить подключение' });
  const confirm = dialog.getByRole('button', { name: 'Разрешить запуски' });
  await expect(confirm).toBeDisabled();
  const choose = dialog.getByRole('button', {
    name: /Ваш генеративный профиль/,
  });
  await choose.press('Enter');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await expect(choose).toBeFocused();
  await choose.click();
  await dialog.getByRole('menuitemradio', { name: /Fast summaries/ }).click();
  await dialog.getByRole('spinbutton', { name: 'Число запусков' }).fill('0');
  await expect(confirm).toBeDisabled();
  await dialog.getByRole('spinbutton', { name: 'Число запусков' }).fill('2');
  await fits(page);
  await page.screenshot({ path: info.outputPath('owner-consent.png') });
  await confirm.click();
  await expect(dialog).toHaveCount(0);
  expect(accepted).toEqual({
    profileId: fastProfileId,
    expectedProfileRevision: '1',
    limit: 2,
  });
  await expect(requestList).toBeVisible();
  await expect(requestHint).toHaveCount(0);
  await expect(
    requestList.getByText(profileOwner.name, { exact: true }),
  ).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(requestList).toHaveCount(0);
  await expect(profilesTab).toHaveAccessibleName('ИИ-профили');
  await expect(profilesTab.locator('.status-badge')).toHaveCount(0);
  await expect(page.getByText('Делегирован: 1', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('link', { name: /входящие запросы/i }),
  ).toHaveCount(0);
});

test('model edits warn before saving only when that profile has active grants', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const fixture = await aiProfilesFixture(page, {
    language: 'ru',
    theme: 'dark',
    profileSharing: true,
  });
  await page.route('**' + sharingPath, (route) =>
    route.fulfill({
      json: {
        incoming: [
          {
            ...pending,
            status: 'accepted',
            profileId: fastProfileId,
            profileName: 'Fast summaries',
            limit: 1,
            used: 0,
            remaining: 0,
          },
          {
            ...pending,
            id: ownerId,
            status: 'accepted',
            profileId: detailedProfileId,
            profileName: 'Detailed summaries',
            limit: 1,
            used: 1,
            remaining: 0,
          },
        ],
        outgoing: [],
        pendingIncomingCount: 0,
      },
    }),
  );
  await page.goto('/profile?tab=ai');
  const edit = { name: 'Редактировать', exact: true };
  const row = (name) => page.getByRole('listitem').filter({ hasText: name });
  const delegated = row('Fast summaries');
  await expect(
    delegated.getByRole('button', { name: 'Доступы' }),
  ).toBeVisible();
  await delegated.getByRole('button', edit).click();

  const dialog = page.getByRole('dialog', { name: 'Редактировать профиль' });
  const model = dialog.getByLabel('Модель', { exact: true });
  const warning = dialog.getByText(
    'Изменение модели приведет к отзыву всех предоставленных доступов к этому профилю',
    { exact: true },
  );
  await expect(warning).toHaveCount(0);
  await dialog.getByLabel('Название профиля').fill('Renamed summaries');
  await expect(warning).toHaveCount(0);
  await dialog.getByRole('button', { name: /^Список моделей/ }).click();
  await dialog
    .getByRole('menuitemradio', { name: /Synthetic catalog model/ })
    .click();
  await expect(warning).toBeVisible();
  const [modelBox, warningBox] = await Promise.all([
    model.boundingBox(),
    warning.boundingBox(),
  ]);
  expect(warningBox.y - (modelBox.y + modelBox.height)).toBeGreaterThanOrEqual(
    12,
  );
  await expect(
    dialog.getByRole('button', { name: 'Сохранить профиль' }),
  ).toBeEnabled();
  expect(fixture.profileWrites).toHaveLength(0);
  await fits(page);

  await model.fill('fast-model');
  await expect(warning).toHaveCount(0);
  await dialog.getByLabel('Название профиля').fill('Fast summaries');
  await dialog
    .locator('form')
    .getByRole('button', { name: 'Закрыть', exact: true })
    .click();
  await row('Detailed summaries').getByRole('button', edit).click();
  await model.fill('new-model');
  await expect(warning).toHaveCount(0);
});

test('grants stay with their profile ID and show consumed units while reservations affect availability', async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 320, height: 900 });
  const fixture = await aiProfilesFixture(page, {
    language: 'ru',
    theme: 'light',
    profileSharing: true,
  });
  const duplicatedName = 'Одинаковое имя профиля';
  const profiles = [fastProfileId, detailedProfileId].map((id) => ({
    ...fixture.profileState(id),
    name: duplicatedName,
  }));
  await page.route('**' + profilesPath, (route) => {
    sharingSession(route);
    return route.fulfill({
      json: {
        profiles,
        allowedTransportModes: ['direct'],
        cryptoAvailable: true,
        globalEnabled: true,
      },
    });
  });
  function id(sequence) {
    return '83000000-0000-4000-8000-' + String(sequence).padStart(12, '0');
  }
  function incomingGrant(sequence, name, profileId, usage) {
    return {
      id: id(sequence),
      requester: { id: id(sequence + 100), name },
      profileOwner: requester,
      profileId,
      profileName: duplicatedName,
      status: 'accepted',
      limit: 5,
      used: 1,
      remaining: 2,
      ...usage,
    };
  }
  const revokeTarget = incomingGrant(1, 'Получатель Морган', fastProfileId, {
    limit: 8,
    used: 3,
    remaining: 4,
  });
  const remainingOwn = incomingGrant(2, 'Получатель Райли', fastProfileId, {
    limit: 2,
    used: 0,
    remaining: 1,
  });
  const otherOwn = incomingGrant(3, 'Получатель Тейлор', detailedProfileId);
  const incoming = [
    revokeTarget,
    remainingOwn,
    otherOwn,
    incomingGrant(4, 'Исчерпавший лимит', fastProfileId, {
      used: 5,
      remaining: 0,
    }),
    incomingGrant(5, 'Отозванный получатель', fastProfileId, {
      status: 'revoked',
      remaining: 4,
    }),
  ];
  function outgoingGrant(sequence, profileName, usage) {
    return {
      id: id(sequence),
      requester,
      profileOwner: { id: id(sequence + 100), name: 'Чужой владелец' },
      profileName,
      status: 'accepted',
      provider: 'openai-compatible',
      model: 'remote-team-model',
      limit: 5,
      used: 1,
      remaining: 2,
      ...usage,
    };
  }
  const availableReceived = outgoingGrant(10, 'Чужой профиль', {
    profileId: id(20),
    limit: 9,
    used: 3,
    remaining: 4,
  });
  const outgoing = [
    availableReceived,
    outgoingGrant(11, 'Профиль без остатка', { used: 5, remaining: 0 }),
    outgoingGrant(12, 'Профиль после отзыва', {
      status: 'revoked',
      remaining: 4,
    }),
    outgoingGrant(13, 'Профиль после изменения', { status: 'invalidated' }),
  ];
  await page.route('**' + sharingPath, (route) => {
    sharingSession(route);
    return route.fulfill({
      json: { incoming, outgoing, pendingIncomingCount: 0 },
    });
  });
  const { promise: revokeReceived, resolve: recordRevoke } =
    Promise.withResolvers();
  const { promise: replyAllowed, resolve: allowReply } =
    Promise.withResolvers();
  let revokeCalls = 0;
  await page.route(
    '**' + sharingPath + '/' + revokeTarget.id + '/revoke',
    async (route) => {
      sharingSession(route);
      revokeCalls++;
      recordRevoke(route.request().postDataJSON());
      await replyAllowed;
      revokeTarget.status = 'revoked';
      await route.fulfill({ json: { sharing: revokeTarget } });
    },
  );

  await page.goto('/profile?tab=ai');
  await expect(
    page.getByRole('heading', { name: 'Предоставленные профили' }),
  ).toBeVisible();
  const received = page
    .getByRole('listitem')
    .filter({ hasText: availableReceived.profileName });
  await expect(received.locator('dt')).toHaveText([
    'Владелец подключения:',
    'Использовано:',
    'Провайдер:',
    'Модель:',
  ]);
  const receivedValues = received.locator('dd');
  await expect(receivedValues).toHaveText([
    availableReceived.profileOwner.name,
    '3 из 9',
    'OpenAI-compatible',
    availableReceived.model,
  ]);
  for (const hidden of outgoing.slice(1))
    await expect(
      page.getByText(hidden.profileName, { exact: true }),
    ).toHaveCount(0);

  const ownRows = page
    .getByRole('listitem')
    .filter({ hasText: duplicatedName });
  const defaultBadge = page.getByText('По умолчанию', { exact: true });
  const fast = ownRows.filter({ has: defaultBadge });
  const other = ownRows.filter({ hasNot: defaultBadge });
  const accessName = 'Доступы';
  await expect(ownRows).toHaveCount(2);
  await expect(fast).toContainText('Делегирован: 2');
  await expect(other).toContainText('Делегирован: 1');
  for (const width of [1440, 761, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const [ownName, receivedName, details] = await Promise.all([
      fast.locator('.profile-row-name').boundingBox(),
      received.locator('.profile-row-name').boundingBox(),
      received.locator('dl').boundingBox(),
    ]);
    expect(receivedName.x).toBeCloseTo(ownName.x, 0);
    expect(receivedName.width).toBeCloseTo(ownName.width, 0);
    if (width > 760) {
      expect(details.x).toBeGreaterThan(receivedName.x + receivedName.width);
    } else {
      expect(details.y).toBeGreaterThan(receivedName.y + receivedName.height);
    }
    await fits(page);
  }
  await other.getByRole('button', { name: accessName }).click();
  const detail = page.getByRole('dialog', {
    name: 'Доступ к ИИ-профилю',
    exact: true,
  });
  await expect(detail.getByText('Профиль: ' + duplicatedName)).toBeVisible();
  await expect(
    detail.getByText(otherOwn.requester.name, { exact: true }),
  ).toBeVisible();
  await expect(
    detail.getByText(revokeTarget.requester.name, { exact: true }),
  ).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(detail).toHaveCount(0);
  await fast.getByRole('button', { name: accessName }).click();
  const target = detail
    .getByRole('listitem')
    .filter({ hasText: revokeTarget.requester.name });
  await expect(target).toHaveCount(1);
  const quota = target.getByText('Использовано: 3 из 8', { exact: true });
  const revokeEntry = target.getByRole('button', { name: 'Отозвать доступ' });
  await expect(quota).toBeVisible();
  await expect(revokeEntry).toHaveText('Отозвать');
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const [rowBox, usernameBox, quotaBox, buttonBox] = await Promise.all([
      target.boundingBox(),
      target
        .getByText(revokeTarget.requester.name, { exact: true })
        .boundingBox(),
      quota.boundingBox(),
      revokeEntry.boundingBox(),
    ]);
    const centerX = (box) => box.x + box.width / 2;
    const centerY = (box) => box.y + box.height / 2;
    if (width > 420) {
      expect(centerX(quotaBox)).toBeCloseTo(centerX(rowBox), 0);
      expect(quotaBox.x).toBeGreaterThanOrEqual(
        usernameBox.x + usernameBox.width,
      );
      expect(buttonBox.x).toBeGreaterThanOrEqual(quotaBox.x + quotaBox.width);
      expect(centerY(quotaBox)).toBeCloseTo(centerY(buttonBox), 0);
    } else {
      expect(quotaBox.x).toBeCloseTo(usernameBox.x, 0);
      expect(quotaBox.y).toBeGreaterThan(usernameBox.y + usernameBox.height);
      expect(buttonBox.x).toBeGreaterThanOrEqual(quotaBox.x + quotaBox.width);
      const detailsCenter = (usernameBox.y + quotaBox.y + quotaBox.height) / 2;
      expect(centerY(buttonBox)).toBeCloseTo(detailsCenter, 0);
    }
    await fits(page);
    await detail.screenshot({
      path: info.outputPath(`profile-access-${width}.png`),
    });
  }
  await expect(
    detail.getByText(remainingOwn.requester.name, { exact: true }),
  ).toBeVisible();
  await expect(
    detail.getByText(otherOwn.requester.name, { exact: true }),
  ).toHaveCount(0);
  for (const hidden of incoming.slice(3))
    await expect(
      detail.getByText(hidden.requester.name, { exact: true }),
    ).toHaveCount(0);
  await fits(page);
  await target.getByRole('button', { name: /^Отозвать доступ/ }).click();
  const confirmation = page.getByRole('dialog', { name: 'Отозвать доступ' });
  const revoke = confirmation.getByRole('button', { name: 'Отозвать доступ' });
  try {
    await revoke.click();
    expect(await revokeReceived).toEqual({});
    await expect(revoke).toBeDisabled();
  } finally {
    allowReply();
  }
  await expect(confirmation).toHaveCount(0);
  expect(revokeCalls).toBe(1);
  await expect(fast).toContainText('Делегирован: 1');
  await expect(other).toContainText('Делегирован: 1');
  await expect(
    detail.getByText(remainingOwn.requester.name, { exact: true }),
  ).toBeVisible();
  await expect(
    detail.getByText(revokeTarget.requester.name, { exact: true }),
  ).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(detail).toHaveCount(0);
  remainingOwn.remaining = 0;
  availableReceived.remaining = 0;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const fastAccess = fast.getByRole('button', {
    name: accessName,
    exact: true,
  });
  await expect(fast).not.toContainText('Делегирован:');
  await expect(fastAccess).toBeVisible();
  await expect(received).toHaveCount(0);
  await fastAccess.click();
  const reserved = detail
    .getByRole('listitem')
    .filter({ hasText: remainingOwn.requester.name });
  await expect(
    reserved.getByText('Использовано: 0 из 2', { exact: true }),
  ).toBeVisible();
  await reserved.getByRole('button', { name: 'Отозвать доступ' }).click();
  await expect(revoke).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(detail).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(detail).toHaveCount(0);

  remainingOwn.remaining = 1;
  availableReceived.remaining = 4;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(fast).toContainText('Делегирован: 1');
  await expect(receivedValues.nth(1)).toHaveText('3 из 9');

  remainingOwn.used = remainingOwn.limit;
  remainingOwn.remaining = 0;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(fastAccess).toHaveCount(0);
  await expect(other.getByRole('button', { name: accessName })).toBeVisible();
  await fits(page);
});

for (const width of [320, 390]) {
  for (const theme of ['light', 'dark']) {
    test(`sharing approval fits at ${width}px in ${theme} with a long profile route`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      const fixture = await aiProfilesFixture(page, {
        language: 'en',
        theme,
        profileSharing: true,
        fastName: 'Synthetic shared connection',
        fastModel: 'qa-granted-model',
      });
      const address = 'https://llm.example.invalid/v1/' + 'tenant'.repeat(18);
      const profile = fixture.profileState(fastProfileId);
      profile.route.baseUrl = address;
      await page.route('**' + profilesPath, (route) => {
        sharingSession(route);
        return route.fulfill({
          json: {
            profiles: [profile],
            allowedTransportModes: ['direct'],
            cryptoAvailable: true,
            globalEnabled: true,
          },
        });
      });
      await page.route('**' + sharingPath, (route) => {
        sharingSession(route);
        return route.fulfill({
          json: {
            incoming: [
              { ...pending, requester: profileOwner, profileOwner: requester },
            ],
            outgoing: [],
            pendingIncomingCount: 1,
          },
        });
      });
      await page.goto('/profile?tab=ai');
      await fits(page);
      await page.getByRole('button', { name: 'Requests: 1' }).click();
      const requestList = page.getByRole('dialog', {
        name: 'Requests',
        exact: true,
      });
      await expect(
        requestList.getByText(
          'The users below have requested access to your AI profiles.',
        ),
      ).toBeVisible();
      await fits(page);
      await requestList
        .getByRole('button', { name: 'Share a connection' })
        .click();
      const dialog = page.getByRole('dialog', { name: 'Share a connection' });
      const trigger = dialog.getByRole('button', {
        name: /Your generative profile/,
      });
      await trigger.click();
      await dialog
        .getByRole('menuitemradio', {
          name: 'Synthetic shared connection · qa-granted-model',
        })
        .click();
      await expect(dialog.getByText(address, { exact: false })).toHaveCount(0);
      const disclosure = dialog.locator('.ai-notice.ai-disclosure');
      await expect(disclosure).toBeVisible();
      await expect(disclosure).toHaveCSS('border-left-width', '3px');
      await expect(disclosure).toHaveCSS('padding', '10px 12px');
      await expect(disclosure).toHaveCSS('font-size', '14px');
      await expect(disclosure).toHaveCSS('line-height', '21px');
      const layout = await dialog.evaluate((panel) => {
        const form = panel.querySelector('form');
        const rect = form.getBoundingClientRect();
        const overflows = [
          ...form.querySelectorAll(
            'dl,.form-field, .choice-trigger, input, p, .modal-actions > button',
          ),
        ]
          .filter(
            (el) =>
              el.getBoundingClientRect().right > rect.right + 1 ||
              el.getBoundingClientRect().left < rect.left - 1,
          )
          .map((el) => el.className || el.tagName);
        return {
          panelWidth: panel.clientWidth,
          scrollWidth: panel.scrollWidth,
          overflows,
        };
      });
      expect(layout.scrollWidth, JSON.stringify(layout)).toBeLessThanOrEqual(
        layout.panelWidth + 1,
      );
      expect(layout.overflows).toEqual([]);
      await expect(
        dialog.getByRole('button', { name: 'Allow runs' }),
      ).toBeEnabled();
    });
  }
}

test('analytics-only grants filter by purpose and use analytics readiness, keeping the legacy approval body', async ({
  page,
}) => {
  const fixtures = await aiProfilesFixture(page, {
    analytics: true,
    enabled: false,
  });
  const base = fixtures.profileState(fastProfileId);
  const vectorId = '81000000-0000-4000-8000-000000000009';
  const profiles = [
    {
      ...base,
      id: vectorId,
      type: 'embedding',
      name: 'Vectors',
      analyticsReadiness: { generationRouteReady: true },
    },
    {
      ...base,
      type: 'generative',
      name: 'Report writer',
      personalReadiness: { generationRouteReady: false },
      analyticsReadiness: { generationRouteReady: true },
    },
  ];
  await page.route('**' + profilesPath, (r) =>
    r.fulfill({
      json: {
        profiles,
        allowedTransportModes: ['direct'],
        generativeEnabled: true,
        generativeAllowedTransportModes: ['direct'],
        embeddingEnabled: true,
        embeddingAllowedTransportModes: ['global_proxy'],
        cryptoAvailable: true,
        globalEnabled: false,
      },
    }),
  );
  const pendingRows = ['embedding', 'generative'].map((type, i) => ({
    ...pending,
    id: i ? ownerId : grantId,
    requester: profileOwner,
    profileOwner: requester,
    operation: 'analytics_' + type,
    profileType: type,
  }));
  const approvals = [];
  await page.route('**' + sharingPath, (r) =>
    r.fulfill({
      json: {
        incoming: pendingRows.filter((row) => row.status === 'pending'),
        outgoing: [],
        pendingIncomingCount: pendingRows.filter(
          (row) => row.status === 'pending',
        ).length,
      },
    }),
  );
  await page.route('**' + sharingPath + '/*/accept', (r) => {
    const row = pendingRows.find((item) => r.request().url().includes(item.id));
    row.status = 'accepted';
    approvals.push([row.operation, r.request().postDataJSON()]);
    return r.fulfill({ json: { sharing: row } });
  });
  await page.goto('/profile?tab=ai');
  await page.getByRole('button', { name: 'Requests: 2' }).click();
  for (const [operation, label, profile] of [
    ['embedding', 'card embeddings', profiles[0]],
    ['generative', 'report generation', profiles[1]],
  ]) {
    const row = page
      .locator('.sharing-list li')
      .filter({ hasText: 'Series analytics · ' + label });
    await row
      .getByRole('button', { name: 'Share a connection', exact: true })
      .click();
    const dialog = page.getByRole('dialog', { name: 'Share a connection' });
    await expect(dialog.getByText('Series analytics · ' + label)).toBeVisible();
    await dialog
      .getByRole('button', { name: /Your (embedding|generative) profile:/ })
      .click();
    await expect(
      dialog.getByRole('menuitemradio', { name: /Report writer|Vectors/ }),
    ).toHaveCount(1);
    await dialog
      .getByRole('menuitemradio', { name: new RegExp(profile.name) })
      .click();
    await dialog.getByRole('button', { name: 'Allow runs' }).click();
    await expect(dialog).toHaveCount(0);
    expect(approvals.at(-1)).toEqual([
      'analytics_' + operation,
      { profileId: profile.id, expectedProfileRevision: '1', limit: 1 },
    ]);
  }
});
