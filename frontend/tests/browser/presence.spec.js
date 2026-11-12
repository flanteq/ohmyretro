import { test, expect } from '@playwright/test';
import jwt from 'jsonwebtoken';
import { randomUUID } from 'node:crypto';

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
const presence = (page) =>
  page
    .locator('.participant-row')
    .filter({ hasText: 'Logout participant' })
    .locator('.participant-presence');

test('explicit logout immediately ends all tabs of that session while another device stays online', async ({
  page,
  browser,
}) => {
  if (!process.env.DATABASE_URL?.endsWith('/retro_test'))
    throw new Error('Session tests require the isolated retro_test database');
  await login(page, 'Presence owner');
  const urls = [];
  for (const name of ['Presence one', 'Presence two']) {
    const result = await page.request.post('/api/boards', {
      data: {
        board_name: name,
        columns: ['0', '1'],
        column_names: ['Good', 'Next'],
      },
    });
    expect(result.ok()).toBe(true);
    urls.push(`/board/${(await result.json()).boardId}`);
  }
  await join(page, urls[0]);
  const otherOwnerTab = await page.context().newPage();
  await join(otherOwnerTab, urls[1]);
  const sharedSession = await browser.newContext();
  const otherDevice = await browser.newContext();
  try {
    const firstTab = await sharedSession.newPage();
    await login(firstTab, 'Logout participant');
    const { user } = await (await firstTab.request.get('/api/auth/me')).json();
    await join(firstTab, urls[0]);
    const secondTab = await sharedSession.newPage();
    await join(secondTab, urls[0]);
    const thirdTab = await sharedSession.newPage();
    await join(thirdTab, urls[1]);
    const anotherToken = jwt.sign(
      { sub: user.sub, name: user.name, type: user.type },
      process.env.JWT_SECRET,
      { expiresIn: '1h', jwtid: randomUUID() },
    );
    await otherDevice.addCookies([
      {
        name: 'token',
        value: anotherToken,
        url: new URL(page.url()).origin,
        httpOnly: true,
        sameSite: 'Lax',
      },
    ]);
    const devicePage = await otherDevice.newPage();
    await join(devicePage, urls[0]);
    await expect(presence(page)).toHaveAttribute('aria-label', 'В сети');
    await expect(presence(otherOwnerTab)).toHaveAttribute(
      'aria-label',
      'В сети',
    );
    await firstTab.getByRole('button', { name: 'Выйти', exact: true }).click();
    // This deadline is deliberately shorter than the 8-second reconnect grace period.
    await expect(presence(otherOwnerTab)).toHaveAttribute(
      'aria-label',
      'Не в сети',
      { timeout: 2000 },
    );
    await expect(presence(page)).toHaveAttribute('aria-label', 'В сети');
    await expect(devicePage.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    for (const tab of [firstTab, secondTab, thirdTab]) {
      await expect(tab.getByPlaceholder('Ваше имя')).toBeVisible();
      expect(
        (await (await tab.request.get('/api/auth/me')).json()).user,
      ).toBeNull();
    }
    await devicePage
      .getByRole('button', { name: 'Выйти', exact: true })
      .click();
    await expect(presence(page)).toHaveAttribute('aria-label', 'Не в сети', {
      timeout: 2000,
    });
    await expect(devicePage.getByPlaceholder('Ваше имя')).toBeVisible();
  } finally {
    await sharedSession.close();
    await otherDevice.close();
    await otherOwnerTab.close();
  }
});
