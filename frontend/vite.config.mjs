import { defineConfig } from 'vitest/config';
import vue from '@vitejs/plugin-vue';
import { fileURLToPath } from 'node:url';

// One audited, browser-safe shared CJS codec; keep its source and semantics
// identical in Vite dev, Rollup production and Vitest's module pipeline.
const summaryCodecPath = fileURLToPath(
  new URL('../scripts/ai-summary-document.cjs', import.meta.url),
);
const summaryCodec = {
  name: 'summary-document-commonjs',
  enforce: 'pre',
  transform(source, id) {
    if (id.split('?')[0] !== summaryCodecPath) return null;
    const code = source.replace(
      /require\((['"])markdown-it\1\)/g,
      '__summaryMarkdownIt',
    );
    if (/\brequire\s*\(/.test(code))
      throw new Error(
        'Unexpected dependency in the shared summary document codec',
      );
    return {
      code: `import __summaryMarkdownIt from 'markdown-it';\nconst module = { exports: {} }; const exports = module.exports;\n${code}\nexport default module.exports;`,
      map: null,
    };
  },
};

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  base: './',
  plugins: [summaryCodec, vue()],
  optimizeDeps: { include: ['markdown-it'] },
  build: { outDir: '../client-dist', emptyOutDir: true },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:3000',
      '/socket.io': { target: 'http://127.0.0.1:3000', ws: true },
      '/avatars': 'http://127.0.0.1:3000',
    },
  },
  test: { include: ['tests/**/*.test.js'], environment: 'node' },
});
