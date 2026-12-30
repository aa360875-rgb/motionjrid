import fastifyStatic from '@fastify/static';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.ts';
import { openDb } from './db.ts';
import { claude } from './model.ts';

const model = claude();
const app = buildApp(openDb(process.env.DB_PATH ?? 'data/content-os.db'), model, { hosts: process.env.ALLOWED_HOST ? [process.env.ALLOWED_HOST] : [] });
app.register(fastifyStatic, { root: fileURLToPath(new URL('../web/dist', import.meta.url)) });
const port = Number(process.env.PORT ?? 4310);
await app.listen({ host: '127.0.0.1', port });
console.log(`Content OS: http://localhost:${port}  (Claude ${model ? 'connected' : 'not connected'})`);
