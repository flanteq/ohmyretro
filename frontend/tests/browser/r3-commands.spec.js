import { test, expect } from '@playwright/test';
import {
  loginGuest,
  createBoard,
  startBoard,
  addCard,
  beginEdit,
  cardByText,
  interceptBoard,
  recordControls,
  expectStableControls,
} from './r3-helpers';

function loseOneAck(wire, event) {
  let armed = true;
  wire.filter = (packet) => {
    if (armed && packet.command?.event === event && packet.response?.ok) {
      armed = false;
      return 'drop';
    }
  };
}
test('R3 lost create ACK retries one immutable ID and never erases newer composer input', async ({
  page,
}) => {
  const wire = await interceptBoard(page);
  await loginGuest(page);
  const id = await createBoard(page);
  await startBoard(page, id);
  await wire.wait();
  loseOneAck(wire, 'card:create');
  const column = page.locator('.retro-column').first(),
    input = column.getByRole('textbox', { name: /Добавить карточку/ });
  await input.fill('Committed once');
  await column
    .getByRole('button', { name: 'Добавить карточку', exact: true })
    .click();
  await expect(cardByText(page, 'Committed once')).toBeVisible();
  await input.fill('New unsent composer text');
  await expect(
    column.getByRole('button', { name: 'Добавить карточку', exact: true }),
  ).toBeEnabled({ timeout: 18000 });
  const calls = wire.commands.filter(
    (command) => command.event === 'card:create',
  );
  expect(calls).toHaveLength(2);
  expect(calls[1].payload.commandId).toBe(calls[0].payload.commandId);
  expect(calls[1].payload.issuedAt).toBe(calls[0].payload.issuedAt);
  await expect(input).toHaveValue('New unsent composer text');
  await expect(cardByText(page, 'Committed once')).toHaveCount(1);
  await page.reload();
  await expect(cardByText(page, 'Committed once')).toHaveCount(1);
  await expect(
    page
      .locator('.retro-column')
      .first()
      .getByRole('textbox', { name: /Добавить карточку/ }),
  ).toHaveValue('New unsent composer text');
});
test('R3 lost comment ACK keeps a newer comment draft and creates one server comment', async ({
  page,
}) => {
  const wire = await interceptBoard(page);
  await loginGuest(page);
  const id = await createBoard(page);
  await startBoard(page, id);
  const card = await addCard(page, 'Discussion root');
  await wire.wait();
  await card
    .getByRole('button', { name: 'Показать комментарии', exact: true })
    .click();
  const input = card.getByPlaceholder('Напишите комментарий...');
  loseOneAck(wire, 'comment:create');
  await input.fill('Committed comment');
  await card.getByRole('button', { name: 'Отправить', exact: true }).click();
  await expect(
    card.locator('.comment-row p', { hasText: 'Committed comment' }),
  ).toBeVisible();
  await input.fill('New unsent comment');
  await expect(
    card.getByRole('button', { name: 'Отправить', exact: true }),
  ).toBeEnabled({ timeout: 18000 });
  const calls = wire.commands.filter(
    (command) => command.event === 'comment:create',
  );
  expect(calls).toHaveLength(2);
  expect(calls[1].payload.commandId).toBe(calls[0].payload.commandId);
  await expect(input).toHaveValue('New unsent comment');
  await expect(
    card.locator('.comment-row p', { hasText: 'Committed comment' }),
  ).toHaveCount(1);
});
test('R3 desired like survives a lost ACK without toggling or pulsing management controls', async ({
  page,
}) => {
  const wire = await interceptBoard(page);
  await loginGuest(page);
  const id = await createBoard(page);
  await startBoard(page, id);
  const card = await addCard(page, 'Vote once');
  await page.getByRole('button', { name: 'Управление', exact: true }).click();
  await page.locator('.phase-next').click();
  await expect(page.locator('.phase-label')).toHaveText('Голосование');
  await wire.wait();
  await recordControls(page);
  loseOneAck(wire, 'card:like');
  const vote = card.getByRole('button', {
    name: 'Проголосовать за карточку',
    exact: true,
  });
  await vote.click();
  await expect(vote).toHaveAttribute('aria-pressed', 'true');
  await expect(vote).toBeEnabled({ timeout: 18000 });
  await expect(vote).toHaveText('1');
  const calls = wire.commands.filter(
    (command) => command.event === 'card:like',
  );
  expect(calls).toHaveLength(2);
  expect(calls.map((command) => command.payload.liked)).toEqual([true, true]);
  expect(calls[0].payload.commandId).toBe(calls[1].payload.commandId);
  await expectStableControls(page);
});
test('R3 persistent HTTP create reuses its identity after the committed response is lost', async ({
  page,
}) => {
  const bodies = [],
    results = [];
  await loginGuest(page);
  await page.goto('/myboards');
  await page.route('**/api/boards', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    bodies.push(route.request().postDataJSON());
    const response = await route.fetch();
    results.push(await response.json());
    if (bodies.length === 1) await route.abort('failed');
    else await route.fulfill({ response });
  });
  await page.getByRole('button', { name: 'Новая доска', exact: true }).click();
  await page
    .getByRole('dialog')
    .getByPlaceholder('Например, ретро спринта 24')
    .fill('HTTP receipt board');
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /Создать/ })
    .click();
  await expect(page).toHaveURL(/\/board\//, { timeout: 18000 });
  expect(bodies).toHaveLength(2);
  expect(bodies[1].commandId).toBe(bodies[0].commandId);
  expect(bodies[1].issuedAt).toBe(bodies[0].issuedAt);
  expect(results[1].boardId).toBe(results[0].boardId);
});

test('R3 pending SAVE keeps its textarea disabled until the specific outcome is known', async ({
  page,
}) => {
  const wire = await interceptBoard(page);
  await loginGuest(page);
  const id = await createBoard(page);
  await startBoard(page, id);
  const card = await addCard(page, 'Before save');
  const input = await beginEdit(page, card);
  await input.fill('Captured save text');
  await wire.wait();
  wire.filter = (packet) =>
    (packet.event === 'board:event' &&
      packet.payload.changes.some(
        (change) => change.event === 'event:card:update',
      )) ||
    packet.command?.event === 'card:edit:save'
      ? 'hold'
      : undefined;
  await input.press('Control+Enter');
  await expect.poll(() => wire.held.length).toBeGreaterThanOrEqual(2);
  await expect(input).toBeDisabled();
  await page.keyboard.type('must not replace captured text');
  await expect(input).toHaveValue('Captured save text');
  for (const packet of wire.held) packet.release();
  await expect(cardByText(page, 'Captured save text')).toBeVisible();
  await page.reload();
  await expect(cardByText(page, 'Captured save text')).toBeVisible();
});
