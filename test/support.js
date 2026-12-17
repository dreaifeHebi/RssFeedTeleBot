import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { workerFetch } from '../index.js';

function createSqliteD1(database) {
  const prepare = (sql, params = []) => ({
    sql,
    params,
    bind(...nextParams) {
      return prepare(sql, nextParams);
    },
    async first() {
      return database.prepare(sql).get(...params) ?? null;
    },
    async all() {
      return { results: database.prepare(sql).all(...params) };
    },
    async run() {
      const result = database.prepare(sql).run(...params);
      return {
        meta: {
          changes: Number(result.changes)
        }
      };
    }
  });
  const binding = {
    prepare(sql) {
      return prepare(sql);
    },
    async batch(statements) {
      database.exec('BEGIN IMMEDIATE');
      try {
        const results = statements.map((statement) => {
          const result = database
            .prepare(statement.sql)
            .run(...statement.params);
          return {
            meta: {
              changes: Number(result.changes)
            }
          };
        });
        database.exec('COMMIT');
        return results;
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    },
    withSession() {
      return binding;
    }
  };
  return binding;
}

export function fixture(t, options = {}) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('PRAGMA foreign_keys=OFF');
  const dir = new URL('../migrations/', import.meta.url);
  for (const file of readdirSync(dir).sort()) db.exec(readFileSync(new URL(file, dir), 'utf8'));
  const env = {
    TELEGRAM_BOT_TOKEN: '123:fake', TELEGRAM_WEBHOOK_SECRET: 'webhook',
    ADMIN_TOKEN: 'test-secret-token-123', ADMIN_USER_IDS: '7,8',
    SQL: createSqliteD1(db), ...options
  };
  const query = (sql, ...args) => db.prepare(sql).all(...args).map(row => ({ ...row }));
  const one = (...args) => query(...args)[0];
  const api = async (path, method='GET', body, headers = { Authorization: 'Bearer '+env.ADMIN_TOKEN }) => {
    const response = await workerFetch(new Request('https://worker.test/api/'+path,
      { method, headers, body: JSON.stringify(body) }), env);
    return { status: response.status, headers: response.headers, ...await response.json() };
  };
  return { db, env, query, one, api };
}

export const rss = (...ids) => '<rss><channel><title>Daily &amp; Tech</title>' +
  ids.map(id => '<item><title>Story ' + id + '</title><link>https://site.test/' + id +
  '?utm_source=feed</link><guid>' + id + '</guid></item>').join('') + '</channel></rss>';

export function fakeFetch(t, feed = () => new Response(rss('a')), telegram = () => Response.json({ ok: true })) {
  const sent = [], fetched = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (url.startsWith('https://api.telegram.org/')) {
      const payload = JSON.parse(opts.body);
      sent.push(payload);
      return telegram(payload, url);
    }
    fetched.push({ url, opts });
    return feed(url, opts);
  });
  return { sent, fetched };
}
