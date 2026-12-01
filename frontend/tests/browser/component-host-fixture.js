import { readFile } from 'node:fs/promises';
import { resolve, sep, extname } from 'node:path';
const types = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.html': 'text/html',
  '.svg': 'image/svg+xml',
};
export async function installComponentHost(page, kind) {
  const root = process.env.PUBLIC_COMPONENT_HOST_DIR;
  if (!root)
    throw Error(
      'BUILD_COMPONENT_HOSTS_REQUIRED: set PUBLIC_COMPONENT_HOST_DIR and run component-hosts/build-hosts.mjs',
    );
  const directory = resolve(root);
  const html = await readFile(resolve(directory, kind, 'index.html'));
  await page.route('**/__component-hosts/**', async (route) => {
    const path = decodeURIComponent(
      new URL(route.request().url()).pathname,
    ).split('/__component-hosts/')[1];
    const file = resolve(directory, path);
    if (!file.startsWith(directory + sep))
      throw Error('COMPONENT_HOST_PATH_INVALID');
    await route.fulfill({
      contentType: types[extname(file)] || 'application/octet-stream',
      body: await readFile(file),
    });
  });
  await page.route(
    kind === 'group' ? '**/board/r7g' : '**/author-board*',
    (route) => route.fulfill({ contentType: 'text/html', body: html }),
  );
}
