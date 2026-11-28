import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Response } from 'express';

export function renderShell(html: string, basePath: string): string {
  if (!basePath) return html;
  const base = /<base id="ohmyretro-base" href="\/"\s*\/?>/g;
  const meta = /<meta name="ohmyretro-base-path" content=""\s*\/?>/g;
  if ([base, meta].some((field) => [...html.matchAll(field)].length !== 1))
    throw new Error('SPA_SHELL_INVALID');
  return html
    .replace(base, `<base id="ohmyretro-base" href="${basePath}/">`)
    .replace(meta, `<meta name="ohmyretro-base-path" content="${basePath}">`);
}

export function sendShell(res: Response, basePath: string) {
  res.setHeader('Cache-Control', 'no-cache');
  const html = readFileSync(
    join(process.cwd(), 'client-dist', 'index.html'),
    'utf8',
  );
  return res.type('html').send(renderShell(html, basePath));
}
