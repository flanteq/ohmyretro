'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { Worker } = require('node:worker_threads');
async function main() {
  const origin = 'http://127.0.0.1:3000';
  for (const path of [
    '/api/health/ready',
    '/api/ui',
    '/icon.png',
    '/myboards',
  ]) {
    assert.ok((await fetch(origin + path)).ok, path);
  }
  const html = await (await fetch(origin)).text();
  const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^\"]+)"/g)].map(
    (match) => match[1],
  );
  assert.ok(assets.length >= 2);
  for (const path of assets) {
    const response = await fetch(origin + path);
    assert.ok(response.ok);
    assert.deepEqual(
      Buffer.from(await response.arrayBuffer()),
      fs.readFileSync('/app/client-dist' + path),
    );
  }
  // Execute the compiled worker with real bundled fonts, not a mocked renderer.
  const worker = new Worker('/app/dist/boards/export/pdf.worker.js', {
    workerData: {
      options: { format: 'pdf', locale: 'ru', includeAuthors: false },
      report: {
        participants: ['Анна', 'Борис'],
        participantsMayBeIncomplete: false,
        title: 'Проверка отчёта',
        created: '2026-01-01',
        captured: '2026-01-01',
        phase: 'closed',
        columns: [
          {
            name: 'Идеи',
            cards: [
              {
                text: 'Карточка',
                votes: 1,
                comments: [{ text: 'Комментарий', created: '2026-01-01' }],
                children: [],
              },
            ],
          },
        ],
      },
    },
  });
  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('PDF_TIMEOUT')), 20000);
      const finish = (error) => {
        clearTimeout(timeout);
        error ? reject(error) : resolve();
      };
      worker.once('error', finish);
      worker.once('exit', (code) => {
        if (code !== 0) finish(Error('PDF_WORKER_EXIT'));
      });
      worker.once('message', (message) => {
        try {
          assert.ok(!message.error);
          const bytes = Buffer.from(message.bytes);
          assert.ok(bytes.length > 1000);
          assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
          finish();
        } catch (error) {
          finish(error);
        }
      });
    });
  } finally {
    await worker.terminate();
  }
  for (const path of [
    '/app/.env',
    '/app/.env.example',
    '/app/config',
    '/app/.git',
    '/app/docs-internal',
    '/app/.codex',
    '/app/.agents',
  ])
    assert.ok(
      !fs.existsSync(path),
      'Private/build-only input in image: ' + path,
    );
  console.log(
    'IMAGE_SMOKE_PASS: readiness, SPA/assets, compiled PDF worker and fonts',
  );
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
