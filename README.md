# RssFeedTeleBot v2

[简体中文](README_CN.md)

A single-owner Cloudflare Worker for RSS, Atom, X and YouTube. Manage feeds and Telegram destinations at `/console` or open the same console inside Telegram. HTML, CSS and JavaScript ship with the Worker. D1 holds all runtime state.

## Try it locally

Use Node 22.13+ and install dependencies with `npm ci`. Start `npm run dev` and visit `http://localhost:8787/console?demo=1`. The demo uses in-memory browser data. Reload to reset it. No credentials, network feeds or Telegram messages are needed.

For a working local database, run `npm run db:migrate:local` before starting the Worker. Put test credentials in an ignored `.dev.vars` file. Outside demo mode, polling and sample sends call real services even with local D1.

```sh
npm test
npm run check
npx wrangler deploy --dry-run --outdir .wrangler/dry-run
```

## Configure the Worker

Use your own D1 database ID in `wrangler.toml` and bind it as `SQL`. For a new installation remove the optional `[[kv_namespaces]]` block. For an upgrade keep the existing `DB` namespace until migration finishes.

| Setting | Purpose |
| --- | --- |
| `TELEGRAM_BOT_TOKEN` | Required BotFather secret |
| `TELEGRAM_WEBHOOK_SECRET` | Required random webhook secret, 1–256 letters, digits, underscores or hyphens |
| `ADMIN_USER_IDS` | Comma-separated numeric Telegram user IDs for commands and Mini App access |
| `ADMIN_TOKEN` | Optional random browser bearer secret, at least 16 characters, kept in session storage until logout or tab close |
| `PUBLIC_BASE_URL` | Optional public HTTPS base for buttons, defaults to the HTTPS request origin |
| `RSS_BASE_URL` | RSSHub base for X and YouTube, defaults to `https://rsshub.app` |
| `TELEGRAM_BOT_USERNAME` | Optional bot username to reject commands addressed to other bots |
| `ALLOWED_FEED_HOSTS` | Optional comma-separated hosts, including patterns such as `*.example.org`. Checked at each redirect |

Set at least one console credential. Every allowed admin can manage all feeds and destinations. Telegram signs Mini App `initData`, which the Worker authenticates for up to 24 hours. Without `ADMIN_USER_IDS`, private users and group administrators can register chats and see counts. They still need a browser token to manage the console. With neither method configured the API returns 503.

Apply D1 migrations before publishing. The GitHub workflow verifies the bundle, applies migrations and deploys with `--keep-vars` to preserve Dashboard settings. Provide `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` and both Telegram secrets. Optional `D1_ID` and `KV_ID` override the checked-in IDs. Optional `ADMIN_TOKEN` updates the Worker secret when supplied.

Register the public HTTPS URL with Telegram's `setWebhook` method. Set `url` to the Worker root or `/webhook`, `secret_token` to the exact webhook secret, and `allowed_updates` to `["message","channel_post","my_chat_member"]`. The public `GET /healthz` endpoint returns `{"ok":true}`.

## Route and monitor posts

1. Add the bot with posting rights. Send `/id` in a chat, topic or channel to see IDs. With `ADMIN_USER_IDS` set, only listed users can register a new destination via `/id` or by adding the bot. Anonymous channel posts can refresh an existing destination. Leaving keeps its settings.
2. Send `/panel` in private chat (`/menu` and `/start` also work), or open the Worker in a browser. In groups these commands register the group or topic.
3. Preview a feed URL, X handle or YouTube username, handle or `UC…` channel ID. Check one or more destinations. Each URL is stored once and can reach many chats and topics. New feeds skip existing items by default. Skipping the initial fetch defers that baseline to the first successful poll. Changing an existing URL resets its history and may send existing items.
4. Test a feed or send its latest item immediately. Test sends bypass deduplication. Use the outbox to retry failed deliveries. Removing a route stops future enqueueing. Already queued deliveries retain their original target.

Cron runs every three minutes (`*/3 * * * *`). A D1 lease prevents overlapping polls. Each run rotates through up to five enabled feeds with targets and attempts up to 30 Telegram sends. Each fetch allows two redirects, 10 seconds, 1 MiB and 20 items. ETag and Last-Modified avoid reparsing unchanged XML. D1 retains up to 500 aliases per feed after processing. Telegram 4xx errors go straight to the failed queue, except for 429, which stops sending for this run. Rate limits, server errors and network failures retry with exponential backoff for up to ten attempts. Sent deliveries and processed updates expire after seven days, failed deliveries after 30 days.

## Upgrade from v1 without downtime

Apply `0003_web_console_v2.sql` after the two original migrations while v1 is still running. Keep the original D1 and KV bindings for the switch. Avoid editing subscriptions during the cutover.

The first authenticated state request, accepted webhook or poll imports any remaining KV subscriptions, resolves D1 routing before legacy forwarding defaults, and merges destinations by feed URL. It copies `sent_guids:*`, delivery identities and the poll cursor before committing the `v2_flat_routing_migrated_v1` marker in `app_meta`. An interrupted migration can retry. Check the marker and routes before removing the KV binding. V2 never writes KV and stops reading it after migration. Legacy tables remain available for inspection. Subsequent v2 edits are stored only in the new tables.
