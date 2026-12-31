import Fastify from 'fastify';
import type { DB } from './db.ts';
import { fetchPublic } from './fetch.ts';
import type { Model } from './model.ts';
import { failure, routes, type Api } from './routes.ts';

const refuse = (message: string) => Object.assign(new Error(message), { statusCode: 403 });

export function buildApp(db: DB, model: Model | null, opts: { hosts?: string[]; fetchFeed?: (url: string) => Promise<string> } = {}) {
  const app = Fastify({ bodyLimit: 1_000_000 });
  const hosts = new Set(['localhost', '127.0.0.1', ...(opts.hosts ?? [])]);

  // A website open in the same browser must not be able to drive this app.
  app.addHook('onRequest', async (req) => {
    if (!hosts.has(req.hostname.replace(/:\d+$/, ''))) throw refuse('Host not allowed');
    const origin = req.headers.origin;
    if (origin && req.method !== 'GET' && !(URL.canParse(origin) && hosts.has(new URL(origin).hostname))) throw refuse('Origin not allowed');
  });
  app.setErrorHandler((err: any, req, reply) => {
    const known = failure(err);
    if (known) return reply.code(known.code).send({ error: known.error });
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: err.message });
    console.error(req.method, req.url, err);
    return reply.code(500).send({ error: 'صار خطأ داخلي. التفاصيل بنافذة التشغيل.' });
  });
  app.register(async (api) => routes(api as unknown as Api, db, { model: () => model, feed: opts.fetchFeed ?? fetchPublic }), { prefix: '/api/v1' });
  return app;
}
