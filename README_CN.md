# RssFeedTeleBot v2.1

[English](README.md)

面向个人使用的 Cloudflare Worker，支持 RSS、Atom、X 和 YouTube。浏览器和 Telegram Mini App 共用内嵌的 `/console` 控制台，无需前端构建。运行数据全部存放在 D1。

## 本地预览与验证

使用 Node 22.13 或更高版本。运行 `npm ci` 和 `npm run dev`，访问 `http://localhost:8787/console?demo=1`。演示数据仅保存在浏览器内存中，刷新即可重置。无需凭据，也不会抓取线上订阅或发送 Telegram 消息。

使用本地 D1 时，先执行 `npm run db:migrate:local`，将测试凭据写入已忽略的 `.dev.vars`，再启动 Worker。退出演示模式后，即使使用本地 D1，轮询和试发也会访问真实服务。

```sh
npm test
npm run check
npx wrangler deploy --dry-run --outdir .wrangler/dry-run
```

## 配置与部署

在 `wrangler.toml` 中填入自己的 D1 数据库 ID，绑定名为 `SQL`。全新安装可以移除 `[[kv_namespaces]]`。从 v1 升级时，请保留原来的 `DB` 绑定，直到迁移完成。

| 配置项 | 用途 |
| --- | --- |
| `TELEGRAM_BOT_TOKEN` | 必填，BotFather 签发的机器人密钥 |
| `TELEGRAM_WEBHOOK_SECRET` | 必填，随机 Webhook 密钥，1–256 位英文字母、数字、下划线或连字符 |
| `ADMIN_USER_IDS` | Telegram 数字用户 ID，逗号分隔，用于命令授权和 Mini App 登录 |
| `ADMIN_TOKEN` | 浏览器登录的随机密钥，至少 16 个字符，保存在当前标签页的 sessionStorage，退出登录即清除 |
| `PUBLIC_BASE_URL` | 按钮使用的公开 HTTPS 基础地址，默认从 HTTPS 请求推导 |
| `RSS_BASE_URL` | X 和 YouTube 使用的 RSSHub 基础地址，默认 `https://rsshub.app` |
| `TELEGRAM_BOT_USERNAME` | 可选，用来忽略发给其他机器人的命令 |
| `ALLOWED_FEED_HOSTS` | 可选，逗号分隔的主机白名单，支持 `*.example.org`，每次重定向都会校验 |

至少配置一种控制台凭据。所有获准登录的管理员均可管理全部订阅和目标。Worker 校验 Telegram Mini App 的 `initData` 签名，有效期为 24 小时。未设置 `ADMIN_USER_IDS` 时，私聊用户和群管理员可以登记目标、查看统计，进入控制台仍需浏览器密钥。两种凭据均未配置时 API 返回 503。

先应用 D1 迁移，再发布 Worker。已有 v2 数据库只需应用新增的 `0004_native_sync_v2_1.sql`。GitHub 工作流会验证打包结果、执行迁移，并通过 `--keep-vars` 保留 Dashboard 变量。请配置 `CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID` 和两个 Telegram 密钥。可选的 `D1_ID`、`KV_ID` 会覆盖文件中的 ID。提供 `ADMIN_TOKEN` 时工作流会同步此密钥。

可在控制台顶部点击 **Webhook → 一键校准 Webhook**（或由 GitHub Actions 部署工作流自动同步已有 HTTPS 地址），直接使用 Worker 内置密钥完成 `setWebhook` 注册，自动将 `url` 设为 `/webhook` 并启用 `["message","channel_post","edited_channel_post","my_chat_member"]`。公开的 `GET /healthz` 返回 `{"ok":true}`。

## 订阅与推送

1. 给机器人授予发送权限。在聊天、话题或频道发送 `/id` 查看 ID。设置 `ADMIN_USER_IDS` 后，只有名单内的用户可以通过 `/id` 或邀请机器人登记新目标。匿名频道帖子可以更新已有目标。机器人离开后保留配置。
2. 在私聊发送 `/panel`、`/menu` 或 `/start` 打开控制台，也可在浏览器访问 Worker。在群里发送这些命令会登记当前群或话题。
3. 输入订阅网址、X 账号、YouTube 用户名、昵称或 `UC…` 频道 ID，预览后勾选目标。一个网址只保存一次，可关联多个聊天和话题。新增订阅默认跳过已有文章。选择跳过首次抓取时，首次成功轮询才会记录已有文章。修改网址会重置历史，同一 X 账号仅调整 RSSHub 路由参数时保留历史。
4. 可以实时测试抓取，或将最新一条直接试发到指定目标。试发不参与去重。发件箱支持重试失败记录。移除关联后不再生成新任务，已入队消息仍按原目标发送。

### 呈现模式与个人频道

- **紧凑标题卡片**（`card`）显示带链接的标题，可选链接预览。已有订阅和新增的 RSS、YouTube 订阅默认使用卡片。新增 X 订阅默认使用**原生正文 + 媒体直出**（`native`），保留正文格式，最多附带 10 张图片或视频。超过全文上限（默认 280 字，可设 80–2000 字）则发送摘要和大图预览。
- X 可分别筛选引帖、转帖和回复。输入账号后自动生成包含 `includeReplies`、`includeRts` 和 `includeReplyContext` 的 RSSHub 路由。开启回复后可附带父帖上下文。粘贴的自定义网址会保留原样。上游已返回但被筛掉的帖子仍会记为已读。
- 使用 `/id` 获取频道数字 ID。D1 的 `channel_posts` 为每个已登记聊天保留最近 7 天内最多 50 条手发或代投记录，并跟踪编辑。开启**查重同步**后，投递时比对最近 72 小时内的最新 30 条帖子。相似度最高且达到阈值（默认 65%）时，机器人在原帖追加同步链接。无法编辑时可选择引用回复或静默跳过。
- 私聊代投仅限 `ADMIN_USER_IDS` 名单内的用户。未设置名单时，机器人会向 Telegram 核实身份，仅允许目标聊天或频道的创建者和管理员代投。可指定一个**私聊代投**目标。私聊发送的非命令文字、图片和视频会直接发布到该目标。订阅出现相同内容时，机器人可以原地编辑自己发送的正文或媒体说明。

Cron 每三分钟运行一次（`*/3 * * * *`）。D1 租约防止轮询重叠。每次轮换抓取最多 5 个已启用且有目标的订阅，最多尝试发送 30 条消息。每次抓取默认最多跳转两次，超时 10 秒，上限 1 MiB，读取前 20 条。ETag 和 Last-Modified 用于跳过未变化的 XML。处理后每个订阅最多保留 500 个去重标识。Telegram 无法抓取媒体时改发文字。未能处理的 4xx 错误除 429 外立即转入失败队列。遇到 429 停止本轮发送。限流、服务器错误和网络故障采用指数退避，默认最多尝试 10 次。已发送记录和已处理更新保留 7 天，失败记录保留 30 天。

## 从 v1 平滑升级

保持 v1 运行，在前两个迁移文件之后依次应用 `0003_web_console_v2.sql` 和 `0004_native_sync_v2_1.sql`。切换时保留原有 D1 和 KV 绑定，避免同时修改订阅。

首次通过认证读取状态、接收有效 Webhook 或执行轮询时，Worker 导入尚未迁移的 KV 订阅。优先采用 D1 的订阅级路由，再处理旧版转发规则，按网址合并目标。复制 `sent_guids:*`、投递记录中的标识和轮询游标后，在 `app_meta` 写入 `v2_flat_routing_migrated_v1` 标记。中断后可重试。核对标记和目标关联后即可移除 KV 绑定。v2 不写 KV，迁移成功后也不再读 KV。旧表保留以便核查，后续修改只写入新表。
