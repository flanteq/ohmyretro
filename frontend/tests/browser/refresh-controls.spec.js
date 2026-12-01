import { test, expect } from '@playwright/test';
import {
  aiFixture,
  aiBoard,
  openAiBoard,
  openAiViewer,
} from './r16-ai-summary-fixture';
import { timerFixture } from './timer-fixture';
import { parseSocketPacket } from './r3-helpers';

test.use({ trace: 'off' });
const samples = [
  { language: 'en', theme: 'light', width: 1440 },
  { language: 'ru', theme: 'dark', width: 390 },
];
async function secondary(button) {
  await expect(button).toHaveClass(/button secondary/);
  await expect(button.locator('.lucide-refresh-cw')).toBeVisible();
}
async function fits(page, target) {
  const box = await target.boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize().width);
}
async function screenshot(page, name) {
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) });
}

for (const sample of samples) {
  const ru = sample.language === 'ru';
  test(`contextual AI settings reads ${sample.language}/${sample.theme}/${sample.width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: sample.width, height: 1100 });
    const mock = await aiFixture(page, {
      ...sample,
      override: {
        provider: 'openai-compatible',
        baseUrl: 'https://own.example/v1',
        authMode: 'bearer',
        model: 'saved-alias',
      },
    });
    let failProfile = true,
      holdCatalog = false,
      releaseCatalog;
    let catalogReads = 0;
    await page.route('**/api/preferences/ai-summary', async (route) => {
      if (route.request().method() === 'GET' && failProfile) {
        failProfile = false;
        return route.fulfill({ status: 500, json: { code: 'READ_FAILED' } });
      }
      await route.fallback();
    });
    await page.route(
      '**/api/preferences/ai-summary/models?*',
      async (route) => {
        catalogReads++;
        if (holdCatalog)
          await new Promise((resolve) => {
            releaseCatalog = resolve;
          });
        await route.fallback();
      },
    );
    await page.goto('/profile');
    await page
      .getByRole('tab', {
        name: ru ? 'ИИ-функции' : 'AI-features',
        exact: true,
      })
      .click();
    const profile = page.locator('.ai-profile');
    const retry = profile.locator('.read-retry-notice button');
    await secondary(retry);
    await retry.focus();
    await page.keyboard.press('Enter');
    const refresh = profile.locator('.ai-refresh-models');
    await secondary(refresh);
    const label = await refresh.textContent();
    const width = (await refresh.boundingBox()).width;
    holdCatalog = true;
    await refresh.focus();
    await page.keyboard.press('Enter');
    await expect(refresh).toBeDisabled();
    await expect.poll(() => Boolean(releaseCatalog)).toBe(true);
    expect(await refresh.textContent()).toBe(label);
    expect((await refresh.boundingBox()).width).toBe(width);
    holdCatalog = false;
    releaseCatalog();
    await expect(refresh).toBeEnabled();
    expect(catalogReads).toBe(1);
    expect(mock.profileMutations).toEqual([]);
    expect(mock.previews).toEqual([]);
    expect(mock.mutations).toEqual([]);
    await screenshot(page, 'models-refresh');

    const endpoint = page.getByLabel('Endpoint', { exact: true });
    await endpoint.fill('https://draft.example/v1');
    await expect(refresh).toBeDisabled();
    mock.conflictSettings();
    await profile.locator('.ai-save-connection').click();
    const load = profile.getByRole('button', {
      name: ru ? 'Загрузить текущие настройки' : 'Load current settings',
      exact: true,
    });
    await secondary(load);
    await expect(load.locator('..')).toHaveClass(/read-retry-notice/);
    await expect(endpoint).toHaveValue('https://draft.example/v1');
    await screenshot(page, 'settings-conflict');
    if (sample.width < 600) {
      await page.setViewportSize({ width: 320, height: 1100 });
      await fits(page, load);
      expect(
        await profile.evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true);
    }
    await load.focus();
    await page.keyboard.press('Enter');
    await expect(endpoint).toHaveValue('https://own.example/v1');
    await expect(load).toHaveCount(0);
    await expect(profile.locator('input[type="password"]')).toHaveCount(0);
    await expect(profile.locator('.ai-save-connection')).toBeDisabled();
    await expect(refresh).toBeEnabled();
    expect(mock.profileMutations).toHaveLength(1);
    expect(mock.errors).toEqual([]);
  });

  test(`summary and assignee read retry ${sample.language}/${sample.theme}/${sample.width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: sample.width, height: 1100 });
    const mock = await aiFixture(page, { ...sample, phase: 'discussion' });
    await page.route('**/api/boards/trash?*', (route) =>
      route.fulfill({
        json: { items: [], pagination: { total: 0, page: 1, pages: 1 } },
      }),
    );
    mock.failNextRead();
    await page.goto('/myboards');
    await openAiViewer(page);
    const summary = page.locator('.ai-summary-dialog');
    const retry = summary.locator('.read-retry-notice button');
    await secondary(retry);
    await retry.focus();
    await screenshot(page, 'summary-read-error');
    await page.keyboard.press('Enter');
    await expect(retry).toHaveCount(0);
    await expect(summary.locator('.ai-saved-result')).toBeVisible();
    expect(mock.mutations).toEqual([]);
    await page.keyboard.press('Escape');

    let candidateReads = 0;
    await page.route(
      '**/api/boards/*/action-items/assignee-candidates',
      (route) => {
        candidateReads++;
        return candidateReads === 1
          ? route.fulfill({ status: 500, json: { code: 'READ_FAILED' } })
          : route.fulfill({ json: { candidates: [] } });
      },
    );
    await openAiBoard(page);
    if (sample.width < 761) {
      await page.locator('.board-mobile-actions > button').click();
      await page
        .getByRole('menuitem', { name: ru ? /^Задачи:/ : /^Action items:/ })
        .click();
    } else await page.locator('.action-items-trigger').click();
    await page.locator('.action-items-section-actions button.primary').click();
    const editor = page.locator('.action-items-editor');
    const candidateRetry = editor.locator('.read-retry-notice button');
    await secondary(candidateRetry);
    await editor.locator('#action-item-title').fill('Preserved task draft');
    await editor.locator('textarea').fill('Preserved description');
    if (sample.width < 600)
      await page.setViewportSize({ width: 320, height: 1100 });
    await fits(page, candidateRetry);
    await screenshot(page, 'assignee-read-error');
    await candidateRetry.focus();
    await page.keyboard.press('Enter');
    await expect(candidateRetry).toHaveCount(0);
    await expect(editor.locator('#action-item-title')).toHaveValue(
      'Preserved task draft',
    );
    await expect(editor.locator('textarea')).toHaveValue(
      'Preserved description',
    );
    expect(candidateReads).toBe(2);
    expect(
      mock.commands.filter(({ event }) => event.startsWith('action-item:')),
    ).toEqual([]);
    expect(mock.errors).toEqual([]);
  });

  test(`page reload and connection retry remain distinct ${sample.language}/${sample.theme}/${sample.width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: sample.width, height: 1000 });
    const fixture = await timerFixture(page, { ...sample, role: 'owner' });
    // A protocol-rejected first admission; the normal fixture handles the reload.
    let rejected = false;
    const connections = new Map();
    await page.route('**/socket.io/**', async (route) => {
      const request = route.request(),
        url = new URL(request.url());
      const sid = url.searchParams.get('sid');
      if (rejected && !connections.has(sid)) return route.fallback();
      let body = 'ok';
      if (request.method() === 'POST') {
        const connection = connections.get(sid);
        for (const raw of (request.postData() || '').split('\x1e')) {
          if (raw.startsWith('40'))
            connection.packets.push(
              '40' + JSON.stringify({ sid: 'rejected-socket' }),
            );
          const packet = parseSocketPacket(raw);
          if (packet?.event === 'board:join') {
            rejected = true;
            connection.packets.push(
              `43${packet.ack}${JSON.stringify([{ ...packet.payload, ok: false, code: 'PROTOCOL_MISMATCH', message: 'PROTOCOL_MISMATCH' }])}`,
            );
          }
        }
        connection.waiting.splice(0).forEach((resolve) => resolve());
      } else if (!sid) {
        connections.set('rejected-engine', { packets: [], waiting: [] });
        body =
          '0' +
          JSON.stringify({
            sid: 'rejected-engine',
            upgrades: [],
            pingInterval: 600000,
            pingTimeout: 600000,
          });
      } else {
        const connection = connections.get(sid);
        if (!connection.packets.length)
          await new Promise((resolve) => connection.waiting.push(resolve));
        body = connection.packets.splice(0).join('\x1e');
      }
      await route.fulfill({ status: 200, contentType: 'text/plain', body });
    });
    await page.goto(`/board/${aiBoard}`);
    const banner = page.locator('.connection-banner');
    const refresh = banner.getByRole('button', {
      name: ru ? 'Обновить страницу' : 'Refresh page',
      exact: true,
    });
    await secondary(refresh);
    await screenshot(page, 'protocol-reload');
    if (sample.width < 600) {
      await page.setViewportSize({ width: 320, height: 1000 });
      await fits(page, refresh);
    }
    let navigations = 0;
    page.on('request', (request) => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame())
        navigations++;
    });
    await refresh.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    expect(navigations).toBe(1);
    fixture.disconnect();
    const retry = banner.getByRole('button', {
      name: ru ? 'Повторить' : 'Try again',
      exact: true,
    });
    await secondary(retry);
    await screenshot(page, 'connection-retry');
    await retry.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    expect(navigations).toBe(1);
    expect(
      fixture.commands.filter(({ event }) => event === 'board:join'),
    ).toHaveLength(2);
    expect(fixture.mock.errors).toEqual([]);
  });
}
