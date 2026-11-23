import { boardPost, guestLoginRequest } from './board-api';
import { test, expect } from '@playwright/test';

const editorName = 'R1 moderator editor';
const cardById = (page, id) => page.locator(`[data-card-id="${id}"]`);
const editInput = (card) =>
  card.getByRole('textbox', { name: 'Редактировать карточку', exact: true });

// Observe the existing browser connection, without acquiring a second socket/lease.
function observeWire(page) {
  const wire = {
    connections: 0,
    closed: 0,
    commands: [],
    acknowledgements: [],
    events: [],
  };
  page.on('websocket', (socket) => {
    const connection = ++wire.connections;
    socket.on('close', () => wire.closed++);
    socket.on('framesent', (frame) => {
      const packet = String(frame.payload).match(/^42(\d*)(\[.*)$/s);
      if (!packet) return;
      const [event, payload] = JSON.parse(packet[2]);
      wire.commands.push({ connection, ack: packet[1], event, payload });
    });
    socket.on('framereceived', (frame) => {
      const value = String(frame.payload);
      const ack = value.match(/^43(\d+)(\[.*)$/s);
      if (ack) {
        wire.acknowledgements.push({
          connection,
          ack: ack[1],
          response: JSON.parse(ack[2])[0],
        });
        return;
      }
      const packet = value.match(/^42(\d*)(\[.*)$/s);
      if (!packet) return;
      const [event, payload] = JSON.parse(packet[2]);
      if (event === 'board:event') {
        for (const change of payload.changes)
          wire.events.push({ connection, ...change });
      } else wire.events.push({ connection, event, payload });
    });
  });
  return wire;
}
async function login(page, name) {
  const response = await guestLoginRequest(page, name);
  expect(response.ok()).toBe(true);
}
async function join(page, url) {
  await page.goto(url);
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
}
async function addCard(page, text) {
  const column = page.locator('.retro-column').first();
  const input = column.getByRole('textbox', { name: /Добавить карточку/ });
  await input.fill(text);
  await column
    .getByRole('button', { name: 'Добавить карточку', exact: true })
    .click();
  const card = column
    .locator('.retro-card')
    .filter({ has: page.locator('.card-text', { hasText: text }) });
  await expect(card).toBeVisible();
  await expect(input).toHaveValue('');
  return card.getAttribute('data-card-id');
}
async function setRole(owner, role, label) {
  const toggle = owner.locator('.participants-toggle');
  if ((await toggle.getAttribute('aria-expanded')) !== 'true')
    await toggle.click();
  const row = owner
    .locator('.participant-entry')
    .filter({ hasText: editorName });
  await row.locator('.participant-trigger').click();
  await row.getByRole('menuitemradio', { name: label, exact: true }).click();
  await expect(row.locator('.participant-role')).toHaveText(label);
  const userId = await row.getAttribute('data-user-id');
  return { userId, role };
}
async function expectRole(wire, userId, role) {
  await expect
    .poll(
      () =>
        wire.events
          .filter(
            (entry) =>
              entry.event === 'event:role:set' &&
              entry.payload.client === userId,
          )
          .at(-1)?.payload.role,
    )
    .toBe(role);
}
async function fixture(owner, browser) {
  await owner.setViewportSize({ width: 1440, height: 1000 });
  await login(owner, 'R1 lease owner');
  const response = await boardPost(owner, '/api/boards', {
    data: {
      board_name: 'R1 demotion leases',
      columns: ['0', '1'],
      column_names: ['Ideas', 'Next'],
    },
  });
  expect(response.ok()).toBe(true);
  const { boardId } = await response.json();
  await join(owner, `/board/${boardId}`);
  await owner
    .getByRole('button', { name: 'Начать сбор идей', exact: true })
    .click();
  await expect(owner.locator('.phase-label')).toHaveText('Сбор идей');
  const editorContext = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  try {
    const editor = await editorContext.newPage();
    const wire = observeWire(editor);
    await login(editor, editorName);
    await join(editor, owner.url());
    await expect.poll(() => wire.connections).toBe(1);
    const { userId } = await setRole(owner, 'moderator', 'Модератор');
    await expectRole(wire, userId, 'moderator');
    await expect(
      editor.getByRole('button', { name: 'Управление', exact: true }),
    ).toBeVisible();
    return { editorContext, editor, wire, userId, boardId };
  } catch (error) {
    await editorContext.close();
    throw error;
  }
}
async function beginEdit(editor, cardId, wire) {
  const card = cardById(editor, cardId);
  await card.locator('.card-menu > button').click();
  await editor
    .getByRole('menuitem', { name: 'Редактировать карточку', exact: true })
    .click();
  await expect(editInput(card)).toBeFocused();
  const starts = wire.commands.filter(
    (entry) =>
      entry.event === 'card:edit:start' && entry.payload.cardId === cardId,
  );
  expect(starts).toHaveLength(1);
  const start = starts[0];
  await expect
    .poll(() =>
      wire.acknowledgements.some(
        (entry) =>
          entry.connection === start.connection &&
          entry.ack === start.ack &&
          entry.response?.ok,
      ),
    )
    .toBe(true);
  const { edit } = wire.acknowledgements.find(
    (entry) => entry.connection === start.connection && entry.ack === start.ack,
  ).response;
  expect(edit.cardId).toBe(cardId);
  expect(edit.editId).toEqual(expect.any(String));
  return { card, start, edit };
}
const releases = (wire, editId) =>
  wire.events.filter(
    (entry) =>
      entry.event === 'event:card:editing' &&
      entry.payload.editId === editId &&
      entry.payload.released,
  );

test('R1 moderator demotion preserves the own-card editor, draft and same lease through a successful save', async ({
  page: owner,
  browser,
}) => {
  const { editorContext, editor, wire, userId } = await fixture(owner, browser);
  const errors = [];
  owner.on('pageerror', (error) => errors.push(error.message));
  editor.on('pageerror', (error) => errors.push(error.message));
  try {
    const id = await addCard(editor, 'Own original');
    const { card, start, edit } = await beginEdit(editor, id, wire);
    expect(edit.userId).toBe(userId);
    const input = editInput(card);
    await input.fill('Own retained draft');
    await input.evaluate((node) => {
      window.r1OriginalEditor = node;
    });
    await expect(cardById(owner, id).locator('.card-edit-badge')).toContainText(
      editorName,
    );
    await setRole(owner, 'participant', 'Участник');
    await expectRole(wire, userId, 'participant');
    await expect(
      editor.getByRole('button', { name: 'Управление', exact: true }),
    ).toHaveCount(0);
    await expect(input).toHaveValue('Own retained draft');
    expect(
      await input.evaluate((node) => node === window.r1OriginalEditor),
    ).toBe(true);
    await expect(
      card
        .locator('.card-edit-form')
        .getByRole('button', { name: 'Сохранить', exact: true }),
    ).toBeEnabled();
    await expect(cardById(owner, id).locator('.card-text')).toHaveText(
      'Own original',
    );
    await expect(cardById(owner, id).locator('.card-edit-badge')).toContainText(
      editorName,
    );
    expect(releases(wire, edit.editId)).toHaveLength(0);
    expect(
      wire.commands.filter((entry) => entry.event === 'card:edit:start'),
    ).toHaveLength(1);
    await input.press('Control+Enter');
    await expect(card.locator('.card-edit-form')).toHaveCount(0);
    await expect(card.locator('.card-text')).toHaveText('Own retained draft');
    await expect(cardById(owner, id).locator('.card-text')).toHaveText(
      'Own retained draft',
    );
    await expect(cardById(owner, id).locator('.card-edit-badge')).toHaveCount(
      0,
    );
    const saves = wire.commands.filter(
      (entry) => entry.event === 'card:edit:save',
    );
    expect(saves).toHaveLength(1);
    expect(saves[0]).toMatchObject({
      connection: start.connection,
      payload: { cardId: id, editId: edit.editId, text: 'Own retained draft' },
    });
    expect(wire.connections).toBe(1);
    expect(wire.closed).toBe(0);
    await editor.reload();
    await expect(cardById(editor, id).locator('.card-text')).toHaveText(
      'Own retained draft',
    );
    expect(errors).toEqual([]);
  } finally {
    await editorContext.close();
  }
});

test('R1 moderator demotion revokes a foreign-card edit and cannot publish its unsaved draft', async ({
  page: owner,
  browser,
}) => {
  const { editorContext, editor, wire, userId } = await fixture(owner, browser);
  const errors = [];
  owner.on('pageerror', (error) => errors.push(error.message));
  editor.on('pageerror', (error) => errors.push(error.message));
  try {
    const id = await addCard(owner, 'Foreign original');
    await expect(cardById(editor, id)).toBeVisible();
    const { card, edit } = await beginEdit(editor, id, wire);
    await editInput(card).fill('Foreign forbidden draft');
    const staleSave = await card
      .locator('.card-edit-form')
      .getByRole('button', { name: 'Сохранить', exact: true })
      .elementHandle();
    await expect(cardById(owner, id).locator('.card-edit-badge')).toContainText(
      editorName,
    );
    await setRole(owner, 'participant', 'Участник');
    await expectRole(wire, userId, 'participant');
    await expect(card.locator('.card-edit-form')).toHaveCount(0);
    await expect.poll(() => releases(wire, edit.editId).length).toBe(1);
    await expect(cardById(owner, id).locator('.card-edit-badge')).toHaveCount(
      0,
    );
    expect(await staleSave.evaluate((node) => node.isConnected)).toBe(false);
    // A stale UI activation cannot publish after the editor is invalidated.
    await staleSave.evaluate((button) => button.click());
    await editor.keyboard.press('Control+Enter');
    expect(
      wire.commands.filter((entry) => entry.event === 'card:edit:save'),
    ).toHaveLength(0);
    await expect(card.locator('.card-text')).toHaveText('Foreign original');
    await expect(cardById(owner, id).locator('.card-text')).toHaveText(
      'Foreign original',
    );
    // After foreign edit rights are revoked there are no remaining actions:
    // an empty menu trigger is intentionally absent.
    await expect(card.locator('.card-menu')).toHaveCount(0);
    await expect(
      editor.getByRole('menuitem', {
        name: 'Редактировать карточку',
        exact: true,
      }),
    ).toHaveCount(0);
    await editor.reload();
    await expect(cardById(editor, id).locator('.card-text')).toHaveText(
      'Foreign original',
    );
    expect(errors).toEqual([]);
  } finally {
    await editorContext.close();
  }
});
