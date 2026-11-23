import {
  boardPost,
  commandMeta,
  protocolUuid,
  sessionHeaders,
} from './board-api';
import { test, expect } from '@playwright/test';
import { io } from 'socket.io-client';
import { interceptBoard } from './r3-helpers';

async function login(page, name) {
  await page.goto('/');
  await page.getByPlaceholder('Ваше имя').fill(name);
  await page.getByRole('button', { name: 'Продолжить как гость' }).click();
  await expect(page).toHaveURL(/\/myboards$/);
}
async function join(page, url) {
  await page.goto(url);
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
}
async function create(page) {
  await login(page, 'Edit owner');
  const response = await boardPost(page, '/api/boards', {
    data: {
      board_name: 'Card editing',
      columns: ['0', '1'],
      column_names: ['Good', 'Next'],
    },
  });
  expect(response.ok()).toBe(true);
  const { boardId } = await response.json();
  await join(page, `/board/${boardId}`);
  await page
    .getByRole('button', { name: 'Начать сбор идей', exact: true })
    .click();
  return boardId;
}
const byId = (page, id) => page.locator(`[data-card-id="${id}"]`);
async function add(page, text) {
  const column = page.locator('.retro-column').first();
  await column.getByRole('textbox', { name: /Добавить карточку/ }).fill(text);
  await column
    .getByRole('button', { name: 'Добавить карточку', exact: true })
    .click();
  const card = column.locator('[data-card-id]').filter({
    has: page.locator('.card-text', { hasText: new RegExp(`^${text}$`) }),
  });
  await expect(card).toBeVisible();
  return card.getAttribute('data-card-id');
}
async function edit(page, id) {
  await expect(
    page.locator('.card-group-enter-active, .card-group-leave-active'),
  ).toHaveCount(0);
  await byId(page, id).locator('.card-menu > button').click();
  await page
    .getByRole('menuitem', { name: 'Редактировать карточку', exact: true })
    .click();
  await expect(
    byId(page, id).getByRole('textbox', {
      name: 'Редактировать карточку',
      exact: true,
    }),
  ).toBeFocused();
}
async function promoteObserver(owner, name) {
  const toggle = owner.locator('.participants-toggle');
  if ((await toggle.getAttribute('aria-expanded')) !== 'true')
    await toggle.click();
  const row = owner.locator('.participant-entry').filter({ hasText: name });
  await row.locator('.participant-trigger').click();
  await row
    .getByRole('menuitemradio', { name: 'Модератор', exact: true })
    .click();
  await expect(row.locator('.participant-role')).toHaveText('Модератор');
}
async function rawSocket(page, boardId) {
  const cookies = await page.context().cookies();
  const headers = await sessionHeaders(page);
  const socket = io(new URL(page.url()).origin, {
    autoConnect: false,
    forceNew: true,
    transports: ['websocket'],
    auth: { sessionId: headers['X-Session-Id'] },
    extraHeaders: {
      Origin: headers.Origin,
      Cookie: cookies
        .map((cookie) => `${cookie.name}=${cookie.value}`)
        .join('; '),
    },
  });
  await new Promise((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', reject);
    socket.connect();
  });
  const joinRequestId = protocolUuid();
  const snapshot = await new Promise((resolve) => {
    socket.once('board:state', resolve);
    socket.emit('board:join', {
      boardProtocol: 'presentation-v2',
      boardId,
      joinRequestId,
      requestId: protocolUuid(),
      admissionId: protocolUuid(),
      admissionMode: 'enter',
    });
  });
  const send = (event, payload) =>
    new Promise((resolve) => {
      const onError = (error) => {
        socket.off('exception', onError);
        resolve({ ok: false, message: error.message });
      };
      socket.once('exception', onError);
      socket
        .timeout(3000)
        .emit(
          event,
          { boardId, joinRequestId, ...commandMeta(), ...payload },
          (error, reply) => {
            socket.off('exception', onError);
            resolve(error ? { ok: false, message: 'TIMEOUT' } : reply);
          },
        );
    });
  return { socket, snapshot, send };
}

test('card edits are explicit, exclusive to a tab, preserve comments and survive reload only after save', async ({
  page,
  browser,
}) => {
  let heartbeatCount = 0;
  page.on('websocket', (socket) =>
    socket.on('framesent', (frame) => {
      if (String(frame.payload).includes('card:edit:heartbeat'))
        heartbeatCount++;
    }),
  );
  await page.setViewportSize({ width: 1600, height: 950 });
  const boardId = await create(page);
  const id = await add(page, 'Original card');
  const otherId = await add(page, 'Other card');
  const card = byId(page, id);
  await card.getByRole('button', { name: 'Показать комментарии' }).click();
  await card
    .getByPlaceholder('Напишите комментарий...')
    .fill('Keep this comment');
  await card.getByRole('button', { name: 'Отправить', exact: true }).click();
  await expect(card.locator('.comment-row')).toContainText('Keep this comment');
  const observer = await browser.newPage();
  await login(observer, 'Edit observer');
  await join(observer, page.url());
  await edit(page, id);
  await expect(byId(observer, id).locator('.card-edit-badge')).toContainText(
    'Edit owner',
  );
  await expect(card).toHaveAttribute('draggable', 'false');
  await expect(byId(observer, id)).toHaveAttribute('draggable', 'false');
  const input = card.getByRole('textbox', {
    name: 'Редактировать карточку',
    exact: true,
  });
  await input.fill('Unpublished draft');
  await page.screenshot({ path: '/app/test-results/card-editor-light.png' });
  await observer.screenshot({
    path: '/app/test-results/card-editing-badge.png',
  });
  await expect(byId(observer, id).locator('.card-text')).toHaveText(
    'Original card',
  );
  await promoteObserver(page, 'Edit observer');
  const boardUrl = page.url();
  const raw = await rawSocket(observer, boardId);
  await expect(observer).toHaveURL(/\/myboards$/);
  try {
    const lease = raw.snapshot.edits.find((edit) => edit.cardId === id);
    const fromColumn = await card
      .locator('xpath=ancestor::section[1]')
      .getAttribute('data-column-id');
    const toColumn = await page
      .locator('.retro-column')
      .nth(1)
      .getAttribute('data-column-id');
    expect(await raw.send('card:edit:start', { cardId: id })).toMatchObject({
      ok: false,
      message: 'CARD_EDIT_LOCKED',
    });
    expect(
      await raw.send('card:edit:save', {
        cardId: id,
        editId: lease.editId,
        text: 'Stolen',
      }),
    ).toMatchObject({ ok: false, message: 'CARD_EDIT_EXPIRED' });
    for (const [event, payload] of [
      ['card:move', { cardId: id, fromColumn, toColumn }],
      ['card:delete', { cardId: id }],
      [
        'card:group',
        { cardId: otherId, fromColumn, toColumn: fromColumn, toCard: id },
      ],
    ])
      expect(await raw.send(event, payload)).toMatchObject({
        ok: false,
        message: 'CARD_EDIT_LOCKED',
      });
  } finally {
    raw.socket.disconnect();
  }
  await join(observer, boardUrl);
  await input.fill('   ');
  await expect(
    card
      .locator('.card-edit-form')
      .getByRole('button', { name: 'Сохранить', exact: true }),
  ).toBeDisabled();
  await input.fill('Updated card');
  await input.press('Control+Enter');
  await expect(card.locator('.card-text')).toHaveText('Updated card');
  await expect(byId(observer, id).locator('.card-text')).toHaveText(
    'Updated card',
  );
  await expect(card.locator('.comment-row')).toContainText('Keep this comment');
  await expect(card.locator('.card-edit-badge')).toHaveCount(0);
  await edit(page, id);
  await input.fill('Discarded draft');
  await input.press('Escape');
  await expect(card.locator('.card-text')).toHaveText('Updated card');
  await expect(byId(observer, id).locator('.card-edit-badge')).toHaveCount(0);
  await page.reload();
  await expect(card.locator('.card-text')).toHaveText('Updated card');
  heartbeatCount = 0;
  await edit(page, id);
  await expect
    .poll(() => heartbeatCount, { timeout: 15000 })
    .toBeGreaterThan(0);
  await expect(input).toHaveValue('Updated card');
  await card
    .locator('.card-edit-form')
    .getByRole('button', { name: 'Отмена', exact: true })
    .click();
  await observer.close();
});

test('disconnect and explicit logout discard unsaved edits and free the card for other users', async ({
  page,
  browser,
}) => {
  test.setTimeout(70000);
  await create(page);
  const boardUrl = page.url();
  const editorContext = await browser.newContext();
  try {
    const editor = await editorContext.newPage();
    const transport = await interceptBoard(editor);
    await login(editor, 'Edit participant');
    await join(editor, page.url());
    await transport.wait();
    const id = await add(editor, 'Participant original');
    await edit(editor, id);
    await byId(editor, id)
      .getByRole('textbox', { name: 'Редактировать карточку', exact: true })
      .fill('Lost connection draft');
    await expect(byId(page, id).locator('.card-edit-badge')).toBeVisible();
    await editorContext.setOffline(true);
    // Current Chromium keeps an established WS alive under setOffline alone.
    transport.disconnect();
    await expect(editor.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'offline',
    );
    await expect(byId(editor, id).locator('.card-edit-form')).toHaveCount(0);
    await expect(byId(editor, id).locator('.card-text')).toHaveText(
      'Participant original',
    );
    await expect(byId(page, id).locator('.card-edit-badge')).toHaveCount(0, {
      timeout: 40000,
    });
    await editorContext.setOffline(false);
    await expect(editor.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
      { timeout: 20000 },
    );
    await expect(byId(editor, id).locator('.card-edit-form')).toHaveCount(0);
    await edit(editor, id);
    await byId(editor, id)
      .getByRole('textbox', { name: 'Редактировать карточку', exact: true })
      .fill('Logout draft');
    await editor.getByRole('button', { name: 'Выйти', exact: true }).click();
    await expect(byId(page, id).locator('.card-edit-badge')).toHaveCount(0, {
      timeout: 2000,
    });
    await expect(byId(page, id).locator('.card-text')).toHaveText(
      'Participant original',
    );
    await edit(page, id);
    await byId(page, id)
      .getByRole('textbox', { name: 'Редактировать карточку', exact: true })
      .fill('Navigation draft');
    await page.goto('/myboards');
    await join(page, boardUrl);
    await expect(byId(page, id).locator('.card-edit-badge')).toHaveCount(0);
    await expect(byId(page, id).locator('.card-text')).toHaveText(
      'Participant original',
    );
  } finally {
    await editorContext.close();
  }
});

test('editing a nested card locks its stack, and role/phase changes revoke editors without saving drafts', async ({
  page,
  browser,
}) => {
  const boardId = await create(page);
  const parentId = await add(page, 'Parent');
  const ownerId = await add(page, 'Owner card');
  const participantContext = await browser.newContext();
  try {
    const participant = await participantContext.newPage();
    await login(participant, 'Nested editor');
    await join(participant, page.url());
    // A foreign card has no permitted actions for this participant. The shared
    // menu is intentionally absent rather than exposing an empty trigger.
    await expect(byId(participant, ownerId).locator('.card-menu')).toHaveCount(
      0,
    );
    await expect(
      participant.getByRole('menuitem', {
        name: 'Редактировать карточку',
        exact: true,
      }),
    ).toHaveCount(0);
    await expect(
      byId(participant, ownerId).locator('.card-edit-form'),
    ).toHaveCount(0);
    const childId = await add(participant, 'Child original');
    const probe = await browser.newPage();
    await login(probe, 'Nested lease probe');
    await join(probe, page.url());
    await promoteObserver(page, 'Nested lease probe');
    const raw = await rawSocket(probe, boardId);
    try {
      const column = await page
        .locator('.retro-column')
        .first()
        .getAttribute('data-column-id');
      expect(
        await raw.send('card:group', {
          cardId: childId,
          fromColumn: column,
          toColumn: column,
          toCard: parentId,
        }),
      ).toMatchObject({ ok: true });
      await byId(participant, parentId)
        .getByRole('button', { name: 'Показать группу' })
        .click();
      await edit(participant, childId);
      await byId(participant, childId)
        .getByRole('textbox', { name: 'Редактировать карточку', exact: true })
        .fill('Nested draft');
      await expect(byId(page, parentId)).toHaveAttribute('draggable', 'false');
      await expect(
        byId(page, parentId).locator(':scope > .card-face > .card-edit-badge'),
      ).toContainText('Nested editor');
      const destination = await page
        .locator('.retro-column')
        .nth(1)
        .getAttribute('data-column-id');
      expect(
        await raw.send('card:move', {
          cardId: parentId,
          fromColumn: column,
          toColumn: destination,
        }),
      ).toMatchObject({ ok: false, message: 'CARD_EDIT_LOCKED' });
      const row = page
        .locator('.participant-entry')
        .filter({ hasText: 'Nested editor' });
      await row.locator('.participant-trigger').click();
      await page
        .getByRole('menuitemradio', { name: 'Только просмотр', exact: true })
        .click();
      await expect(
        byId(participant, childId).locator('.card-edit-form'),
      ).toHaveCount(0);
      await expect(byId(participant, childId).locator('.card-text')).toHaveText(
        'Child original',
      );
      await expect(byId(page, parentId)).toHaveAttribute('draggable', 'true');
      await row.locator('.participant-trigger').click();
      await page
        .getByRole('menuitemradio', { name: 'Участник', exact: true })
        .click();
      await edit(participant, childId);
      await byId(participant, childId)
        .getByRole('textbox', { name: 'Редактировать карточку', exact: true })
        .fill('Phase draft');
      expect((await boardPost(page, `/api/boards/${boardId}/close`)).ok()).toBe(
        true,
      );
      await expect(
        byId(participant, childId).locator('.card-edit-form'),
      ).toHaveCount(0);
      await expect(byId(participant, childId).locator('.card-text')).toHaveText(
        'Child original',
      );
      await expect(
        byId(page, parentId).locator('.card-edit-badge'),
      ).toHaveCount(0);
    } finally {
      raw.socket.disconnect();
      await probe.close();
    }
  } finally {
    await participantContext.close();
  }
});
