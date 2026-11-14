import { test, expect } from '@playwright/test';
import {
  loginGuest,
  createBoard,
  startBoard,
  joinBoard,
  addCard,
  cardByText,
  interceptBoard,
} from './r3-helpers';

test('R3 SPA board navigation fences an old stream and isolates drafts by board and user', async ({
  page,
  browser,
}) => {
  const wire = await interceptBoard(page);
  await loginGuest(page, 'R3 navigating owner');
  const a = await createBoard(page, 'R3 board A'),
    b = await createBoard(page, 'R3 board B');
  await startBoard(page, b);
  await startBoard(page, a);
  await wire.wait();
  const input = () =>
    page
      .locator('.retro-column')
      .first()
      .getByRole('textbox', { name: /Добавить карточку/ });
  await input().fill('Draft only on A');
  const producerContext = await browser.newContext();
  try {
    const observer = await producerContext.newPage();
    await loginGuest(observer, 'R3 independent event producer');
    await joinBoard(observer, a);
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
        return 'hold';
      }
    };
    await addCard(observer, 'A event must not appear on B');
    await expect.poll(() => wire.held.length).toBe(1);
    const previousConnections = wire.connections;
    await page.getByRole('link', { name: 'Мои доски', exact: true }).click();
    await page.locator('a').filter({ hasText: 'R3 board B' }).click();
    await expect(page).toHaveURL(new RegExp(`/board/${b}$`));
    await expect(page.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    await input().fill('Draft only on B');
    await expect
      .poll(() => wire.connections)
      .toBeGreaterThan(previousConnections);
    await wire.wait();
    wire.injectCurrent(wire.held[0].raw);
    await page.waitForTimeout(150);
    await expect(cardByText(page, 'A event must not appear on B')).toHaveCount(
      0,
    );
    await expect(input()).toHaveValue('Draft only on B');
    await page.getByRole('link', { name: 'Мои доски', exact: true }).click();
    await page.locator('a').filter({ hasText: 'R3 board A' }).click();
    await expect(input()).toHaveValue('Draft only on A');
    await page.getByRole('button', { name: 'Выйти', exact: true }).click();
    await expect(page).toHaveURL((url) => url.pathname === '/');
    await loginGuest(page, 'Different R3 guest');
    await joinBoard(page, b);
    await expect(input()).toHaveValue('');
  } finally {
    await producerContext.close();
  }
});
