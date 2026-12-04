'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { chromium, expect } = require('@playwright/test');

const {
  SMOKE_ORIGIN: origin,
  SMOKE_BASE_PATH: mount,
  SMOKE_PROXY_SPKI: pin,
  SMOKE_RUN_DIR: runDir,
  SMOKE_ARTIFACTS: artifacts,
  PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH: executablePath,
} = process.env;
const phase = process.argv[2];
const boardName = 'Release smoke board';

async function api(page, { method = 'GET', path, body, status = 200 }) {
  const result = await page.evaluate(
    async ({ method, path, body, sessionId, mount }) => {
      const headers = { 'X-Session-Id': sessionId };
      if (body === 'avatar') {
        const icon = await fetch(mount + '/icon.png');
        if (!icon.ok) throw new Error('Failed to download the avatar fixture');
        body = new FormData();
        body.append('avatar', await icon.blob(), 'smoke.png');
      } else if (body) {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(body);
      }
      const response = await fetch(mount + path, { method, headers, body });
      return { status: response.status, json: await response.json() };
    },
    { method, path, body, sessionId, mount },
  );
  assert.equal(
    result.status,
    status,
    `${method} ${path}: ${JSON.stringify(result.json)}`,
  );
  return result.json;
}

async function avatarHash(page, path) {
  return page.evaluate(async (path) => {
    const response = await fetch(path, { cache: 'no-store' });
    if (!response.ok || response.headers.get('content-type') !== 'image/png')
      throw new Error('Expected the published PNG avatar');
    const bytes = await response.arrayBuffer();
    const bitmap = await createImageBitmap(
      new Blob([bytes], { type: 'image/png' }),
    );
    try {
      if (bitmap.width !== 16 || bitmap.height !== 16)
        throw new Error('Invalid rendered avatar dimensions');
    } finally {
      bitmap.close();
    }
    return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).toHex();
  }, path);
}

function command() {
  const issuedAt = Date.now();
  return { commandId: `${issuedAt}:${randomUUID()}`, issuedAt };
}

async function checkBoard(page, boardId) {
  let probeReceived = false;
  let upgraded = false;
  const socketUrl = new URL(origin);
  socketUrl.protocol = 'wss:';
  socketUrl.pathname = mount + '/socket.io/';
  page.on('websocket', (socket) => {
    const actual = new URL(socket.url());
    if (
      actual.origin !== socketUrl.origin ||
      actual.pathname !== socketUrl.pathname
    )
      return;
    socket.on('framereceived', ({ payload }) => {
      if (String(payload) === '3probe') probeReceived = true;
    });
    socket.on('framesent', ({ payload }) => {
      if (String(payload) === '5') upgraded = true;
    });
  });
  const response = await page.goto(origin + mount + '/board/' + boardId);
  assert.equal(response.status(), 200);
  await expect(
    page.getByRole('heading', { name: boardName, exact: true }),
  ).toBeVisible({
    timeout: 15_000,
  });
  await expect
    .poll(() => probeReceived && upgraded, {
      message:
        'Socket.IO polling must upgrade to WebSocket through the TLS proxy',
      timeout: 15_000,
    })
    .toBe(true);
}

const { token, sessionId } = JSON.parse(
  readFileSync(join(runDir, 'session.json')),
);

async function main() {
  const browser = await chromium.launch({
    executablePath,
    args: [
      '--disable-dev-shm-usage',
      '--ignore-certificate-errors-spki-list=' + pin,
    ],
  });
  try {
    const context = await browser.newContext();
    await context.addCookies([
      {
        name: 'token',
        value: token,
        domain: '127.0.0.1',
        path: '/',
        httpOnly: true,
        secure: true,
      },
    ]);
    await context.tracing.start({ screenshots: true, snapshots: true });
    try {
      const page = await context.newPage();
      const response = await page.goto(origin + mount + '/myboards');
      assert.equal(response.status(), 200);
      const me = await api(page, { path: '/api/auth/me' });
      assert.equal(me.user?.name, 'Release smoke');

      const stateFile = join(runDir, 'state.json');
      if (phase === 'before') {
        const board = await api(page, {
          method: 'POST',
          path: '/api/boards',
          status: 201,
          body: {
            ...command(),
            board_name: boardName,
            columns: ['0', '1'],
            column_names: ['What worked', 'What to improve'],
          },
        });
        const { avatarUrl } = await api(page, {
          method: 'POST',
          path: '/api/users/avatar',
          status: 201,
          body: 'avatar',
        });
        const hash = await avatarHash(page, avatarUrl);
        assert.ok(avatarUrl.startsWith(mount + '/avatars/'));
        assert.ok(new URL(avatarUrl, origin).pathname.includes(hash));
        await checkBoard(page, board.boardId);
        writeFileSync(
          stateFile,
          JSON.stringify({ boardId: board.boardId, avatarUrl, hash }),
        );
        console.log(
          'SMOKE_BROWSER_PASS: TLS SPA, Socket.IO upgrade, avatar upload and rendering',
        );
      } else {
        assert.equal(phase, 'after');
        const { boardId, avatarUrl, hash } = JSON.parse(
          readFileSync(stateFile),
        );
        assert.equal(me.user.avatarUrl, avatarUrl);
        assert.equal(await avatarHash(page, avatarUrl), hash);
        await checkBoard(page, boardId);
        await expect(
          page.getByText('Synthetic release smoke card', { exact: true }),
        ).toBeVisible();
        const path = '/api/boards/' + boardId + '/ai-summary';
        const intent = command();
        const preview = await api(page, {
          method: 'POST',
          path: path + '/preview',
          body: intent,
        });
        assert.ok(preview.previewToken);
        const job = await api(page, {
          method: 'POST',
          path: path + '/jobs',
          body: {
            ...intent,
            previewToken: preview.previewToken,
            confirmed: true,
          },
          status: 202,
        });
        assert.equal(job.aiSummary.status, 'queued');
        await expect
          .poll(
            async () => {
              const summary = await api(page, { path });
              return summary.savedResult?.text;
            },
            {
              message:
                'Enabled Compose worker must publish the synthetic result',
              timeout: 30_000,
            },
          )
          .toBe('Synthetic release smoke summary.');
        console.log(
          'SMOKE_BROWSER_PASS: TLS SPA, Socket.IO upgrade, persistent avatar, completed synthetic AI job',
        );
      }
      await context.tracing.stop();
    } catch (error) {
      await context.tracing.stop({
        path: join(artifacts, phase + '-trace.zip'),
      });
      throw error;
    }
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
