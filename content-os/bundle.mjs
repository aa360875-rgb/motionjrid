// Packs the server and its libraries into one file: the finished app needs only Node, not npm install.
import { build } from 'esbuild';
await build({
  entryPoints: ['server/main.ts'], outfile: 'dist/server.mjs', bundle: true, platform: 'node', format: 'esm', target: 'node22.18',
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" }, logLevel: 'warning',
});
