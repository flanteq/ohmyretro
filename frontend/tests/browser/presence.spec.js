import { boardPost } from './board-api';
import { test, expect } from '@playwright/test';
import { issueExistingUserBrowserSession } from './r4-session-fixture';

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
const onlinePresence = (page) => presence(page).and(page.locator('.online'));

test('explicit logout immediately ends all tabs of that session while another device stays online', async ({
  page,
  browser,
}) => {
  if (!process.env.DATABASE_URL?.endsWith('/retro_test'))
    throw new Error('Session tests require the isolated retro_test database');
  await login(page, 'Presence owner');
  const urls = [];
  for (const name of ['Presence one', 'Presence two']) {
    const result = await boardPost(page, '/api/boards', {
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
    const { user, sessionId } = await (
      await firstTab.request.get('/api/auth/me')
    ).json();
    await join(firstTab, urls[0]);
    const secondTab = await sharedSession.newPage();
    await join(secondTab, urls[0]);
    await expect(firstTab).toHaveURL(/\/myboards$/);
    const thirdTab = await sharedSession.newPage();
    await join(thirdTab, urls[1]);
    const anotherSession = await issueExistingUserBrowserSession(
      otherDevice,
      user.sub,
      new URL(page.url()).origin,
    );
    expect(anotherSession.user.sub).toBe(user.sub);
    expect(anotherSession.sessionId).not.toBe(sessionId);
    const devicePage = await otherDevice.newPage();
    await join(devicePage, urls[0]);
    await expect(secondTab).toHaveURL(/\/myboards$/);
    await expect(thirdTab.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    await expect(presence(page)).toHaveAttribute('aria-label', 'В сети');
    await expect(presence(otherOwnerTab)).toHaveAttribute(
      'aria-label',
      'В сети',
    );
    await firstTab.getByRole('button', { name: 'Выйти', exact: true }).click();
    // A snapshot can omit guests without a lasting roster entry.
    // The deadline is deliberately shorter than the 8-second reconnect grace.
    await expect(onlinePresence(otherOwnerTab)).toHaveCount(0, {
      timeout: 2000,
    });
    await expect(otherOwnerTab.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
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
    await expect(presence(page)).toHaveAttribute('aria-label', 'В сети');
    await devicePage
      .getByRole('button', { name: 'Выйти', exact: true })
      .click();
    await expect(onlinePresence(page)).toHaveCount(0, {
      timeout: 2000,
    });
    await expect(page.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    await expect(devicePage.getByPlaceholder('Ваше имя')).toBeVisible();
  } finally {
    await sharedSession.close();
    await otherDevice.close();
    await otherOwnerTab.close();
  }
});
