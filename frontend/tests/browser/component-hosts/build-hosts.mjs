import { build, mergeConfig } from 'vite';
import config from '../../../vite.config.mjs';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('.', import.meta.url));
if (!process.env.PUBLIC_COMPONENT_HOST_DIR)
  throw Error('PUBLIC_COMPONENT_HOST_DIR_REQUIRED');
await build(
  mergeConfig(config, {
    configFile: false,
    root,
    base: '/__component-hosts/',
    build: {
      outDir: process.env.PUBLIC_COMPONENT_HOST_DIR,
      emptyOutDir: true,
      rollupOptions: {
        input: {
          group: root + 'group/index.html',
          af: root + 'af/index.html',
        },
      },
    },
  }),
);
