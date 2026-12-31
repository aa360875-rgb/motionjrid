import fastifyStatic from '@fastify/static';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.ts';
import { openDb } from './open.ts';
import { claude } from './claude.ts';

const model = claude();
const app = buildApp(openDb(process.env.DB_PATH ?? 'data/content-os.db'), model, { hosts: process.env.ALLOWED_HOST ? [process.env.ALLOWED_HOST] : [] });
app.register(fastifyStatic, { root: fileURLToPath(new URL('../web/dist', import.meta.url)) });
const port = Number(process.env.PORT || 4310);
const url = `http://localhost:${port}`;
const openBrowser = () => {
  if (process.env.OPEN_BROWSER && process.platform === 'win32') spawn('cmd', ['/c', 'start', '', url], { stdio: 'ignore' }).on('error', () => {});
};
try {
  await app.listen({ host: '127.0.0.1', port });
  console.log(`Content OS: ${url}  (Claude ${model ? 'connected' : 'not connected'})`);
} catch (e) {
  if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e;
  console.log(`Port ${port} is in use. Content OS is probably already open: ${url}`);
  await app.close();
}
openBrowser();
