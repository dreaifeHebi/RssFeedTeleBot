import { loadConfig } from './src/config.js';
import { webhook } from './src/bot.js';
import { api, HttpError } from './src/api.js';
import { runScheduled } from './src/poller.js';
import { consoleResponse } from './src/ui.js';

const json = (body, status = 200) => Response.json(body, { status, headers: {
  'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'
} });

export async function workerFetch(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (request.method === 'GET') {
    if (path === '/' || path === '/console') return consoleResponse();
    if (path === '/healthz') return json({ ok: true });
  }
  try {
    if (path.startsWith('/api/')) return json(await api(request, url, env, loadConfig(env)));
    if (request.method === 'POST' && ['/', '/webhook'].includes(path))
      return await webhook(request, env, loadConfig(env));
    return new Response('Not Found', { status: 404 });
  } catch (error) {
    if (error instanceof HttpError) return json({ error: error.message }, error.status);
    if (/UNIQUE constraint failed/.test(error.message)) return json({ error: 'Already exists' }, 409);
    return json({ error: 'Internal Server Error' }, 500);
  }
}

export const workerScheduled = (_event, env) => runScheduled(env, loadConfig(env));
export default { fetch: workerFetch, scheduled: workerScheduled };
