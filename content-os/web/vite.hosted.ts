import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const file = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const script = (code: string) => code.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--').replaceAll('\uFFFD', '\\uFFFD'); // the host refuses a page holding that character itself
const ABOUT = 'A content workspace in Arabic for one short-video tech channel. It keeps video ideas on cover shelves, splits scripts into cards for the hook, scenes and closing call, draws covers, checks posts against a word list, and queues them for approval and posting. It is right to left, in bone, dark green and one lime dot. Also known as a content calendar, script studio or creator dashboard.';

/** Folds the build into one page, because a hosted page may not load files from this app's own server. */
const onePage: Plugin = {
  name: 'one-page', enforce: 'post',
  transformIndexHtml: { order: 'pre', handler: (html) => html.replace(/<link rel="icon"[^>]*>/, '').replace('</title>', `</title><meta name="claude:search" content="${ABOUT}">`) },
  generateBundle(_, bundle) {
    const page = bundle['index.html'] as any; let html = String(page.source);
    for (const [name, out] of Object.entries(bundle) as [string, any][]) {
      if (name.endsWith('.js')) {
        html = html.replace(/<script type="module"[^>]*><\/script>/, '');
        const engine = readFileSync(file('../node_modules/sql.js/dist/sql-asm-memory-growth.js'), 'utf8');
        html = html.replace('</body>', () => `<script>${script(engine)}</script>\n<script type="module">${script(out.code)}</script>\n</body>`);
      } else if (name.endsWith('.css')) {
        const css = String(out.source).replace(/,\s*url\([^)]*\)\s*format\(["']?woff["']?\)/g, '');
        html = html.replace(/<link rel="stylesheet"[^>]*>/, () => `<style>${css}</style>`);
      } else continue;
      delete bundle[name];
    }
    page.source = html;
  },
};

export default defineConfig({
  root: file('.'), publicDir: false, plugins: [react(), onePage],
  resolve: { alias: [
    { find: /^\.\/transport\.ts$/, replacement: file('./src/hosted/transport.ts') },
    { find: /^\.\/sqlite\.ts$/, replacement: file('./src/hosted/sqlite.ts') },
  ] },
  build: { outDir: file('../dist/hosted'), emptyOutDir: true, assetsInlineLimit: 1e8, cssCodeSplit: false, modulePreload: false },
});
