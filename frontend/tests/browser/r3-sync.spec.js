import { test, expect } from '@playwright/test';
import pg from 'pg';
import { lookup } from 'node:dns/promises';
import { boardPost, boardDelete } from './board-api';
import {
  loginGuest,
  createBoard,
  joinBoard,
  startBoard,
  addCard,
  beginEdit,
  cardByText,
  interceptBoard,
} from './r3-helpers';

test('R3 restores a last lost create while keeping the exact own editor and unsaved text', async ({
  page,
  browser,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const wire = await interceptBoard(page);
  await loginGuest(page);
  const id = await createBoard(page);
  await startBoard(page, id);
  await wire.wait();
  const card = await addCard(page, 'Editing root');
  const input = await beginEdit(page, card);
  await input.fill('Unsent editor draft');
  await input.evaluate((node) => {
    window.r3Editor = node;
  });
  const connections = wire.connections;
  const lease = wire.received.find(
    (packet) =>
      packet.command?.event === 'card:edit:start' && packet.response?.ok,
  )?.response.edit;
  expect(lease?.editId).toEqual(expect.any(String));
  const observer = await browser.newPage();
  await loginGuest(observer, 'R3 independent observer');
  await joinBoard(observer, id);
  const initialSyncs = wire.commands.filter(
    (command) => command.event === 'board:sync',
  ).length;
  await expect
    .poll(
      () =>
        wire.received.filter(
          (packet) =>
            packet.command?.event === 'board:progress' && packet.response?.ok,
        ).length,
      { timeout: 7000 },
    )
    .toBeGreaterThan(0);
  await page.waitForTimeout(100);
  expect(
    wire.commands.filter((command) => command.event === 'board:sync'),
  ).toHaveLength(initialSyncs);
  let armed = true;
  wire.filter = (packet) => {
    if (
      armed &&
      packet.event === 'board:event' &&
      packet.payload.changes.some(
        (change) => change.event === 'event:card:create',
      )
    ) {
      armed = false;
      return 'drop';
    }
  };
  await addCard(observer, 'Recovered without another event');
  await expect.poll(() => wire.dropped.length).toBe(1);
  const droppedAt = wire.dropped[0].time;
  await expect(cardByText(page, 'Recovered without another event')).toBeVisible(
    { timeout: 15000 },
  );
  expect(Date.now() - droppedAt).toBeLessThanOrEqual(15000);
  expect(await input.evaluate((node) => node === window.r3Editor)).toBe(true);
  await expect(input).toHaveValue('Unsent editor draft');
  expect(
    wire.commands.filter((command) => command.event === 'card:edit:start'),
  ).toHaveLength(1);
  expect(
    wire.commands.filter((command) => command.event === 'card:edit:cancel'),
  ).toHaveLength(0);
  await expect(
    card.getByRole('button', { name: 'Сохранить', exact: true }),
  ).toBeEnabled();
  expect(wire.connections).toBe(connections);
  await input.press('Control+Enter');
  await expect(cardByText(page, 'Unsent editor draft')).toBeVisible();
  expect(
    wire.commands.filter((command) => command.event === 'card:edit:save').at(-1)
      .payload.editId,
  ).toBe(lease.editId);
  await observer.close();
});

test('R3 ignores a held old-subscription update after latest snapshot recovery', async ({
  page,
  browser,
}) => {
  const wire = await interceptBoard(page);
  await loginGuest(page);
  const id = await createBoard(page);
  await startBoard(page, id);
  await wire.wait();
  const observer = await browser.newPage();
  await loginGuest(observer, 'R3 independent editor');
  await joinBoard(observer, id);
  await addCard(observer, 'Original text');
  let armed = true;
  wire.filter = (packet) => {
    if (
      armed &&
      packet.event === 'board:event' &&
      packet.payload.changes.some(
        (change) => change.event === 'event:card:update',
      )
    ) {
      armed = false;
      return 'hold';
    }
  };
  const first = await beginEdit(
    observer,
    cardByText(observer, 'Original text'),
  );
  await first.fill('Intermediate text');
  await first.press('Control+Enter');
  await expect(cardByText(observer, 'Intermediate text')).toBeVisible();
  const second = await beginEdit(
    observer,
    cardByText(observer, 'Intermediate text'),
  );
  await second.fill('Latest text');
  await second.press('Control+Enter');
  await expect(cardByText(page, 'Latest text')).toBeVisible({ timeout: 15000 });
  expect(wire.held).toHaveLength(1);
  wire.held[0].release();
  await page.waitForTimeout(200);
  await expect(cardByText(page, 'Latest text')).toBeVisible();
  await expect(cardByText(page, 'Intermediate text')).toHaveCount(0);
  await observer.close();
});

test('R3 detects a lost final delete after the server subscription disappears', async ({
  page,
  context,
}) => {
  const wire = await interceptBoard(page);
  await loginGuest(page);
  const id = await createBoard(page);
  await startBoard(page, id);
  await addCard(page, 'Must disappear');
  await wire.wait();
  const actor = await context.newPage();
  // Owner HTTP deletion does not require opening another board subscription.
  await actor.goto('/myboards');
  wire.filter = (packet) =>
    packet.event === 'board:event' &&
    packet.payload.changes.some(
      (change) => change.event === 'event:board:delete',
    )
      ? 'drop'
      : undefined;
  const started = Date.now(),
    response = await boardDelete(actor, `/api/boards/${id}`);
  expect(response.ok()).toBe(true);
  await expect.poll(() => wire.dropped.length).toBe(1);
  await expect(page).toHaveURL(/\/myboards$/, { timeout: 15000 });
  expect(Date.now() - started).toBeLessThanOrEqual(15000);
  await expect(page.getByText('Must disappear', { exact: true })).toHaveCount(
    0,
  );
  expect(
    wire.commands.some((command) => command.event === 'board:progress'),
  ).toBe(true);
  await actor.close();
});

test('R3 progress rechecks read access and clears a protected board after membership revocation', async ({
  page,
  browser,
}) => {
  const databaseUrl = new URL(process.env.DATABASE_URL || 'invalid:');
  if (
    !['postgres:', 'postgresql:'].includes(databaseUrl.protocol) ||
    databaseUrl.hostname !== 'db' ||
    databaseUrl.port !== '5432' ||
    databaseUrl.pathname !== '/retro_test'
  )
    throw new Error('Requires the isolated db:5432/retro_test database');
  await loginGuest(page);
  const id = await createBoard(
    page,
    'Protected R3 board',
    'test-only-password',
  );
  await startBoard(page, id);
  await addCard(page, 'Private existing card');
  const viewerContext = await browser.newContext();
  try {
    const viewer = await viewerContext.newPage();
    await loginGuest(viewer, 'R3 viewer');
    const granted = await boardPost(viewer, '/api/boards/auth', {
      data: { boardId: id, password: 'test-only-password' },
    });
    expect(granted.ok()).toBe(true);
    const { user } = await (await viewer.request.get('/api/auth/me')).json();
    await joinBoard(viewer, id);
    await expect(cardByText(viewer, 'Private existing card')).toBeVisible();
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
    try {
      const {
        rows: [identity],
      } = await pool.query(
        'SELECT current_database() AS database, host(inet_server_addr()) AS address, inet_server_port() AS port',
      );
      const addresses = await lookup('db', { all: true });
      if (
        identity.database !== 'retro_test' ||
        identity.port !== 5432 ||
        !addresses.some(({ address }) => address === identity.address)
      )
        throw new Error('Isolated database identity check failed');
      await pool.query(
        'DELETE FROM board_members WHERE board_id=$1 AND user_id=$2',
        [id, user.sub],
      );
    } finally {
      await pool.end();
    }
    await expect(viewer).toHaveURL(/\/myboards$/, { timeout: 15000 });
    await expect(
      viewer.getByText('Private existing card', { exact: true }),
    ).toHaveCount(0);
  } finally {
    await viewerContext.close();
  }
});
