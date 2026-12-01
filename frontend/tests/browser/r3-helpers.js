import { expect } from '@playwright/test';
import { boardPost, guestLoginRequest } from './board-api';

export async function loginGuest(page, username = 'R3 owner') {
  const response = await guestLoginRequest(page, username);
  expect(response.ok()).toBe(true);
}
export async function createBoard(
  page,
  name = 'R3 synchronization',
  password = null,
) {
  const response = await boardPost(page, '/api/boards', {
    data: {
      board_name: name,
      columns: ['0', '1'],
      column_names: ['Ideas', 'Next'],
      password,
    },
  });
  expect(response.ok()).toBe(true);
  return (await response.json()).boardId;
}
export async function joinBoard(page, id) {
  await page.goto(`/board/${id}`);
  await expect(page.locator('.board-page')).toHaveAttribute(
    'data-connection',
    'connected',
  );
}
export async function startBoard(page, id) {
  await joinBoard(page, id);
  await page
    .getByRole('button', { name: 'Начать сбор идей', exact: true })
    .click();
  await expect(page.locator('.phase-label')).toHaveText('Сбор идей');
}
export const cardByText = (page, text) =>
  page.locator('.retro-card').filter({
    has: page.locator('.card-text').filter({
      hasText: new RegExp(
        `^${text.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`,
      ),
    }),
  });
export async function addCard(page, text) {
  const column = page.locator('.retro-column').first();
  const input = column.getByRole('textbox', { name: /Добавить карточку/ });
  await input.fill(text);
  await column
    .getByRole('button', { name: 'Добавить карточку', exact: true })
    .click();
  const card = cardByText(page, text);
  await expect(card).toBeVisible();
  await expect(input).toHaveValue('');
  const id = await card.getAttribute('data-card-id');
  expect(id).toBeTruthy();
  return page.locator(`[data-card-id="${id}"]`);
}
export async function beginEdit(page, card) {
  const id = await card.getAttribute('data-card-id');
  expect(id).toBeTruthy();
  const target = page.locator(`[data-card-id="${id}"]`);
  await target.locator('.card-menu > button').click();
  await page
    .getByRole('menuitem', { name: 'Редактировать карточку', exact: true })
    .click();
  const input = target.getByRole('textbox', {
    name: 'Редактировать карточку',
    exact: true,
  });
  await expect(input).toBeFocused();
  return input;
}
export function parseSocketPacket(message) {
  const text = String(message),
    match = text.match(/^(42|43)(\d*)(\[.*)$/s);
  if (!match) return null;
  const packet = JSON.parse(match[3]);
  return match[1] === '42'
    ? { event: packet[0], payload: packet[1], ack: match[2] }
    : { response: packet[0], ack: match[2] };
}
export async function interceptBoard(page) {
  const wire = {
    commands: [],
    received: [],
    dropped: [],
    held: [],
    ready: false,
    connections: 0,
    filter: null,
  };
  let current, currentServer;
  await page.routeWebSocket('**/socket.io/**', (socket) => {
    const server = socket.connectToServer();
    currentServer = server;
    current = socket;
    wire.ready = false;
    const connection = ++wire.connections,
      acks = new Map();
    socket.onMessage((message) => {
      if (String(message) === '5') wire.ready = true;
      const packet = parseSocketPacket(message);
      if (packet?.event) {
        wire.ready = true;
        const entry = { ...packet, connection, time: Date.now() };
        wire.commands.push(entry);
        if (packet.ack) acks.set(packet.ack, entry);
      }
      server.send(message);
    });
    server.onMessage((message) => {
      const packet = parseSocketPacket(message);
      const entry = packet
        ? {
            ...packet,
            connection,
            command: packet.response ? acks.get(packet.ack) : undefined,
            raw: String(message),
            time: Date.now(),
          }
        : null;
      if (entry) wire.received.push(entry);
      const action = entry && wire.filter?.(entry);
      if (action === 'drop') {
        wire.dropped.push(entry);
        return;
      }
      if (action === 'hold') {
        wire.held.push({ ...entry, release: () => socket.send(message) });
        return;
      }
      socket.send(message);
    });
  });
  wire.injectCurrent = (raw) => current.send(raw);
  wire.disconnect = () => {
    current.close();
    currentServer.close();
  };
  wire.wait = async () => expect.poll(() => wire.ready).toBe(true);
  return wire;
}
export async function recordControls(page) {
  await page.evaluate(() => {
    const entries = [
      ...document.querySelectorAll(
        '.board-aside button,.phase-controls button',
      ),
    ].map((button) => ({
      button,
      disabled: button.disabled,
      opacity: getComputedStyle(button).opacity,
    }));
    window.r3Controls = { entries, frames: 0, errors: [], running: true };
    const sample = () => {
      const recording = window.r3Controls;
      if (!recording.running) return;
      recording.frames++;
      for (const entry of entries)
        if (
          !entry.button.isConnected ||
          entry.button.disabled !== entry.disabled ||
          getComputedStyle(entry.button).opacity !== entry.opacity
        )
          recording.errors.push(
            entry.button.getAttribute('aria-label') ||
              entry.button.textContent.trim(),
          );
      requestAnimationFrame(sample);
    };
    sample();
  });
}
export async function expectStableControls(page) {
  const result = await page.evaluate(() => {
    window.r3Controls.running = false;
    return {
      frames: window.r3Controls.frames,
      errors: window.r3Controls.errors,
    };
  });
  expect(result.frames).toBeGreaterThan(2);
  expect(result.errors).toEqual([]);
}
