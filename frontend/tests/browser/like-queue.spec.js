import { boardPost, guestLoginRequest } from './board-api';
import { test, expect } from '@playwright/test';

async function holdFirstLikeAck(page) {
  const gate = { commands: [], held: 0, releasedAt: null };
  let targetAck, sendHeld;
  await page.routeWebSocket('**/socket.io/**', (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((message) => {
      const match = String(message).match(/^42(\d+)(\[.*)$/s);
      if (match) {
        const [event, data] = JSON.parse(match[2]);
        gate.commands.push({ event, data, time: Date.now() });
        if (event === 'card:like' && targetAck === undefined)
          targetAck = match[1];
      }
      server.send(message);
    });
    server.onMessage((message) => {
      if (
        targetAck !== undefined &&
        String(message).startsWith(`43${targetAck}[`) &&
        !sendHeld
      ) {
        gate.held++;
        sendHeld = () => socket.send(message);
      } else socket.send(message);
    });
  });
  gate.release = () => {
    expect(gate.held).toBe(1);
    gate.releasedAt = Date.now();
    sendHeld();
  };
  return gate;
}
async function login(page, name) {
  const response = await guestLoginRequest(page, name);
  expect(response.ok()).toBe(true);
}
async function openVotingBoard(page) {
  await page.setViewportSize({ width: 1440, height: 950 });
  await login(page, 'Queue owner');
  const response = await boardPost(page, '/api/boards', {
    data: {
      board_name: 'Like queue regression',
      columns: ['0', '1'],
      column_names: ['Good', 'Next'],
      column_colors: ['blue', 'coral'],
    },
  });
  expect(response.ok()).toBe(true);
  const { boardId } = await response.json();
  await page.goto(`/board/${boardId}`);
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
  await page
    .getByRole('button', { name: 'Начать сбор идей', exact: true })
    .click();
  const column = page.locator('.retro-column').first();
  await column
    .getByRole('textbox', { name: /Добавить карточку/ })
    .fill('Queue topic');
  await column
    .getByRole('button', { name: 'Добавить карточку', exact: true })
    .click();
  await expect(
    page.locator('.card-text', { hasText: 'Queue topic' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Управление', exact: true }).click();
  await page.locator('.phase-next').click();
  await expect(page.locator('.phase-label')).toHaveText('Голосование');
  return boardId;
}
const voteButton = (page) =>
  page
    .locator('.retro-card')
    .first()
    .getByRole('button', { name: 'Проголосовать за карточку', exact: true });
async function watchControls(page) {
  await page.evaluate(() => {
    const buttons = [
      ...document.querySelectorAll(
        '.board-aside button,.phase-controls button',
      ),
    ];
    window.controlWatch = { errors: [], frames: 0, recording: true };
    const initial = buttons.map((button) => ({
      button,
      disabled: button.disabled,
      opacity: getComputedStyle(button).opacity,
    }));
    const check = () => {
      for (const entry of initial) {
        if (
          !entry.button.isConnected ||
          entry.button.disabled !== entry.disabled ||
          getComputedStyle(entry.button).opacity !== entry.opacity
        )
          window.controlWatch.errors.push(
            entry.button.getAttribute('aria-label') ||
              entry.button.textContent.trim(),
          );
      }
    };
    window.controlWatch.observer = new MutationObserver(check);
    window.controlWatch.observer.observe(
      document.querySelector('.board-aside'),
      { subtree: true, attributes: true, attributeFilter: ['disabled'] },
    );
    const frame = () => {
      if (!window.controlWatch.recording) return;
      window.controlWatch.frames++;
      check();
      requestAnimationFrame(frame);
    };
    frame();
  });
}
async function stopWatching(page) {
  const result = await page.evaluate(() => {
    const watch = window.controlWatch;
    watch.recording = false;
    watch.observer.disconnect();
    return { frames: watch.frames, errors: watch.errors };
  });
  expect(result.frames).toBeGreaterThan(2);
  expect(result.errors).toEqual([]);
}

test('own and remote likes keep sidebar controls stable and queued timer management really executes', async ({
  page,
  browser,
}) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const gate = await holdFirstLikeAck(page);
  const boardId = await openVotingBoard(page);
  const visitorContext = await browser.newContext();
  try {
    const visitor = await visitorContext.newPage();
    visitor.on('pageerror', (error) => errors.push(error.message));
    const remoteGate = await holdFirstLikeAck(visitor);
    await login(visitor, 'Queue participant');
    await visitor.goto(`/board/${boardId}`);
    await expect(visitor.locator('.board-page')).toHaveAttribute(
      'data-connection',
      'connected',
    );
    const start = page.getByRole('button', { name: 'Запустить', exact: true });
    await page
      .getByRole('spinbutton', { name: 'Минуты', exact: true })
      .fill('3');
    await expect(start).toBeEnabled();
    await expect(page.locator('.phase-next')).toBeEnabled();
    await watchControls(page);
    await voteButton(page).click();
    await expect.poll(() => gate.held).toBe(1);
    await expect(voteButton(page)).toBeDisabled();
    await page.waitForTimeout(150);
    await stopWatching(page);
    await expect(start).toBeEnabled();
    await start.click();
    await expect(start).toBeDisabled();
    expect(
      gate.commands.filter((item) => item.event === 'timer:start'),
    ).toHaveLength(0);
    gate.release();
    await expect
      .poll(
        () =>
          gate.commands.filter((item) => item.event === 'timer:start').length,
      )
      .toBe(1);
    const timer = gate.commands.find((item) => item.event === 'timer:start');
    expect(timer.time).toBeGreaterThanOrEqual(gate.releasedAt);
    expect(timer.data.minutes).toBe(3);
    await expect(page.locator('.timer-pill')).toBeVisible();
    await expect(page.locator('.timer-pill')).not.toHaveClass(/is-stopped/);
    await expect(start).toBeEnabled();
    await watchControls(page);
    await voteButton(visitor).click();
    await expect.poll(() => remoteGate.held).toBe(1);
    await expect(voteButton(page)).toHaveText('2');
    await page.waitForTimeout(150);
    remoteGate.release();
    await expect(voteButton(visitor)).toBeEnabled();
    await stopWatching(page);
    expect(errors).toEqual([]);
  } finally {
    await visitorContext.close();
  }
});

test('confirmed close waits for the pending like ACK and existing reopen still works', async ({
  page,
}) => {
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const gate = await holdFirstLikeAck(page);
  const boardId = await openVotingBoard(page);
  const http = [];
  page.on('request', (request) => {
    if (
      request.method() === 'POST' &&
      new RegExp(`/api/boards/${boardId}/(close|reopen)$`).test(request.url())
    )
      http.push({ url: request.url(), time: Date.now() });
  });
  await voteButton(page).click();
  await expect.poll(() => gate.held).toBe(1);
  await page
    .getByRole('button', { name: 'Другие переходы', exact: true })
    .click();
  await page
    .getByRole('menuitem', { name: 'Завершить ретро', exact: true })
    .click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Завершить ретро', exact: true })
    .click();
  await expect(page.locator('.phase-next')).toBeDisabled();
  await page.waitForTimeout(150);
  expect(http).toEqual([]);
  gate.release();
  await expect(page.locator('.phase-label')).toHaveText('Ретро завершено');
  expect(http).toHaveLength(1);
  expect(http[0].time).toBeGreaterThanOrEqual(gate.releasedAt);
  await page
    .getByRole('button', { name: 'Открыть снова', exact: true })
    .click();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Открыть снова', exact: true })
    .click();
  await expect(page.locator('.phase-launch')).toBeVisible();
  expect(http).toHaveLength(2);
  expect(http[1].url).toMatch(/\/reopen$/);
  expect(errors).toEqual([]);
});
