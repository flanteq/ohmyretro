'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { Worker } = require('node:worker_threads');
async function checkDisabledAiWorker() {
  const worker = new Worker(
    `
    const {parentPort}=require('node:worker_threads');
    const denied=()=>{throw Error('DISABLED_AI_ATTEMPTED_IO')};
    require('pg').Pool=class {constructor(){denied()}};
    for(const [name,methods] of [
      ['node:http',['request','get']],['node:https',['request','get']],
      ['node:net',['connect','createConnection']],['node:tls',['connect']],
      ['node:dns',['lookup','resolve4','resolve6']]
    ]) for(const method of methods) require(name)[method]=denied;
    require('node:net').Socket.prototype.connect=denied;
    const dns=require('node:dns');
    for(const api of [dns,dns.promises,dns.Resolver.prototype,dns.promises.Resolver.prototype])
      for(const method of Object.getOwnPropertyNames(api))
        if(/^(lookup|resolve|reverse)/.test(method) && typeof api[method]==='function') api[method]=denied;
    globalThis.fetch=denied;
    require('/app/dist/ai-summary/worker-main.js').workerMain(['--config','/config/disabled.yml']).then(
      ()=>parentPort.postMessage({ok:true}),
      ()=>parentPort.postMessage({ok:false})
    );
  `,
    { eval: true },
  );
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(Error('DISABLED_AI_WORKER_TIMEOUT')),
        5000,
      );
      const finish = (error) => {
        clearTimeout(timer);
        error ? reject(error) : resolve();
      };
      worker.once('error', () => finish(Error('DISABLED_AI_WORKER_ERROR')));
      worker.once('message', (message) =>
        finish(message.ok ? undefined : Error('DISABLED_AI_WORKER_IO')),
      );
      worker.once('exit', (code) => {
        if (code !== 0) finish(Error('DISABLED_AI_WORKER_EXIT'));
      });
    });
  } finally {
    await worker.terminate();
  }
}
function attributes(tag) {
  return Object.fromEntries(
    [...tag.matchAll(/([\w:-]+)\s*=\s*["']([^"']*)["']/g)].map((match) => [
      match[1].toLowerCase(),
      match[2],
    ]),
  );
}
function checkShell(html, origin, prefix) {
  const bases = [...html.matchAll(/<base\b[^>]*>/gi)];
  assert.equal(bases.length, 1, 'ONE_HTML_BASE_REQUIRED');
  const base = attributes(bases[0][0]);
  assert.equal(base.id, 'ohmyretro-base');
  assert.equal(base.href, prefix + '/');
  const metadata = [...html.matchAll(/<meta\b[^>]*>/gi)].filter(
    (match) => attributes(match[0]).name === 'ohmyretro-base-path',
  );
  assert.equal(metadata.length, 1, 'ONE_MOUNT_META_REQUIRED');
  assert.equal(attributes(metadata[0][0]).content, prefix);
  const documentBase = new URL(base.href, origin);
  const assets = new Map();
  const icons = new Set();
  const iconTypes = new Map([
    ['/icon.png', 'image/png'],
    ['/assets/favicon-dark.png', 'image/png'],
    ['/assets/favicon.svg', 'image/svg+xml'],
  ]);
  for (const tag of html.matchAll(/<(?:script|link)\b[^>]*>/gi)) {
    const attr = attributes(tag[0]);
    const target = attr.src || attr.href;
    if (!target) continue;
    assert.ok(bases[0].index < tag.index, 'BASE_MUST_PRECEDE_ASSETS');
    assert.ok(metadata[0].index < tag.index, 'META_MUST_PRECEDE_ASSETS');
    const resolved = new URL(target, documentBase);
    assert.equal(resolved.origin, origin, 'UNEXPECTED_ASSET_ORIGIN');
    const local = resolved.pathname.slice(prefix.length);
    assert.ok(
      resolved.pathname.startsWith(prefix + '/'),
      'ASSET_ESCAPED_MOUNT',
    );
    if (attr.rel === 'icon') {
      assert.ok(iconTypes.has(local), 'UNEXPECTED_ICON_PATH');
      assert.equal(attr.type, iconTypes.get(local), 'ICON_TYPE_MISMATCH');
      icons.add(local);
    } else assert.ok(local.startsWith('/assets/'), 'UNEXPECTED_ASSET_PATH');
    assets.set(resolved.pathname, local);
  }
  assert.ok(icons.has('/icon.png'), 'PNG_FAVICON_FALLBACK_REQUIRED');
  assert.ok(icons.has('/assets/favicon.svg'), 'ADAPTIVE_SVG_FAVICON_REQUIRED');
  assert.ok(assets.size >= 4, 'SCRIPT_STYLE_AND_ICONS_REQUIRED');
  return assets;
}
async function main() {
  const origin = 'http://127.0.0.1:3000';
  const config = require('/app/scripts/app-config.cjs').loadConfig();
  assert.equal(config.ai.summary.enabled, true, 'SMOKE_REQUIRES_ENABLED_AI');
  await checkDisabledAiWorker();
  const prefix = config.app.basePath;
  assert.equal(typeof prefix, 'string');
  const mounted = (path) => prefix + path;
  for (const path of [
    '/api/health/ready',
    '/api/ui',
    '/icon.png',
    '/myboards',
  ]) {
    assert.ok((await fetch(origin + mounted(path))).ok, path);
  }
  const ui = await (await fetch(origin + mounted('/api/ui'))).json();
  assert.equal(ui.basePath, prefix);
  const html = await (await fetch(origin + mounted('/'))).text();
  assert.ok(!html.includes(config.auth.jwtSecret), 'CONFIG_SECRET_IN_HTML');
  const assets = checkShell(html, origin, prefix);
  for (const [path, local] of assets) {
    const response = await fetch(origin + path);
    assert.ok(response.ok);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.deepEqual(bytes, fs.readFileSync('/app/client-dist' + local));
    if (local === '/assets/favicon.svg') {
      assert.match(
        response.headers.get('content-type') || '',
        /image\/svg\+xml/,
      );
      assert.match(bytes.toString('utf8'), /prefers-color-scheme/);
    }
    if (local === '/icon.png' || local === '/assets/favicon-dark.png') {
      assert.deepEqual(
        bytes.subarray(0, 8),
        Buffer.from('89504e470d0a1a0a', 'hex'),
      );
      assert.equal(bytes.readUInt32BE(16), 16, 'FAVICON_PNG_WIDTH');
      assert.equal(bytes.readUInt32BE(20), 16, 'FAVICON_PNG_HEIGHT');
    }
  }
  const deep = await fetch(
    origin + mounted('/board/00000000-0000-4000-8000-000000000001'),
    { headers: { Accept: 'text/html' } },
  );
  assert.equal(deep.status, 200);
  checkShell(await deep.text(), origin, prefix);
  const missingPage = await fetch(origin + mounted('/unknown-page'), {
    headers: { Accept: 'text/html' },
  });
  assert.equal(missingPage.status, 404);
  checkShell(await missingPage.text(), origin, prefix);
  for (const path of ['/api/unknown-route', '/assets/unknown-file.js']) {
    const response = await fetch(origin + mounted(path), {
      headers: { Accept: 'text/html' },
    });
    assert.equal(response.status, path.startsWith('/api/') ? 401 : 404);
    assert.ok(!/<!doctype html|<html/i.test(await response.text()));
  }
  if (prefix) {
    const canonical = await fetch(origin + prefix + '?mount=probe', {
      redirect: 'manual',
    });
    assert.equal(canonical.status, 308);
    assert.equal(
      new URL(canonical.headers.get('location'), origin).href,
      origin + prefix + '/?mount=probe',
    );
    for (const path of [
      '/api/health/ready',
      '/api/ui',
      '/myboards',
      '/socket.io/?EIO=4&transport=polling',
      prefix + 'x/api/ui',
    ]) {
      const response = await fetch(origin + path);
      assert.equal(response.status, 404, 'UNEXPECTED_ROOT_ALIAS ' + path);
    }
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
  assert.deepEqual(
    fs.readdirSync('/app').sort(),
    [
      'LICENSE',
      'THIRD_PARTY_NOTICES.md',
      'assets',
      'build-revision',
      'client-dist',
      'dist',
      'entrypoint.sh',
      'migrations',
      'node_modules',
      'package.json',
      'scripts',
      'src',
      'static',
    ],
    'Unexpected runtime image contents',
  );
  assert.match(
    fs.readFileSync('/app/build-revision', 'utf8').trim(),
    /^[a-zA-Z0-9._-]{0,128}$/,
  );
  assert.deepEqual(fs.readdirSync('/app/src'), ['i18n']);
  assert.deepEqual(fs.readdirSync('/app/src/i18n'), ['lang']);
  for (const name of ['@nestjs/cli', '@playwright/test', 'jest', 'vite']) {
    assert.throws(() => require.resolve(name), { code: 'MODULE_NOT_FOUND' });
  }
  console.log(
    'IMAGE_SMOKE_PASS: mounted readiness, SPA/assets, compiled PDF worker/fonts, disabled AI worker without database/network',
  );
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
