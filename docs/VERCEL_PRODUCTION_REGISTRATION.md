# 鸭鸭日历 · Vercel 生产环境配置与部署操作单

**接手人：持有正式 Vercel 项目权限的同事。** 目标域名为 `calendar.alphapulsex.online`。部署源为 `codex/feishu-registration`，本次固定代码 **`1e2d9e61ea1d5c1b5b1a5ed6ed2e245dfd6b3306`**，包含功能提交 `30f30ae`、配置说明 `97e5e9b` 和旧站登记兼容修正。生产 SQL 已于北京时间 2026-11-30 提交。请从第 1 步开始。

## 1　确认域名、项目与代码

1. 登录持有生产域名的 Vercel Team，打开 **ducky-calendar → Settings → Domains**，核对完整域名。在 **Deployments → Production** 记录当前 deployment ID，供回退核对。11 月 30 日只读实测项目为 `sa-nb-o/ducky-calendar`，项目 ID 为 `prj_oFCTdUPIqolHSm8lNzLlNq30wMAQ`，当前旧版为 `dpl_9wTLP9xQwbXKgoCLBasdQ81qbQzT`。如项目所有权已经转移，以域名所在项目为准，先核实原部署的承接关系。
2. **Settings → Git** 实测为 **Not connected**。在此状态下没有自动追踪的生产分支，使用第 3 步的固定提交 CLI 部署。如果后台现在已连接 Git，再到 **Settings → Environments → Production → Branch Tracking** 记录实际分支；如需走 Git 发布，由团队先确认该分支、差异和发布窗口，再将同一版代码合入。仅看到 `main` 或 `codex/vercel-supabase-migration` 存在不能证明域名在追踪它。
3. 核对根目录为仓库根目录，保留仓库的 `vercel.json`（`npm ci --include=dev`、`npm run build:client`、`dist/client`）。本版共 **9/12** 个 Serverless Functions，两条飞书路径都 rewrite 到 `/api/feishu`。在新部署的 **Resources / Functions** 核对数量和 `api/feishu`。

## 2　配置 Production 环境变量

在 **项目 → Settings → Environment Variables**，逐项选择 **Production**。所有值按原文录入，去除复制产生的引号、空格和换行。已有值从团队生产密钥库核对；请通过团队凭据渠道交接，部署回执只记录变量名。打开飞书开放平台「开发者后台 → 企业自建应用 → 鸭鸭日历」后，按表中的位置取值。

| 变量 | 要求 | 从哪里取得、如何填写 |
| --- | --- | --- |
| `FEISHU_VERIFICATION_TOKEN` | **新增，必填** | 「开发配置 → 事件与回调 → 加密策略」复制 **Verification Token** 原文。握手中的 token 和业务事件的 header.token 都要逐字匹配。 |
| `FEISHU_ENCRYPT_KEY` | **新增，必填** | 同一「加密策略」页启用加密推送，复制 **Encrypt Key** 原文。代码自行派生 AES 密钥；填写后台原文，勿自行散列或 Base64 编码。明文握手及明文事件会被拒绝。 |
| `FEISHU_BOT_OPEN_ID` | **新增，启用群聊必填** | 机器人自身的 `ou_` 加字母数字。团队已用该应用的「获取机器人信息」取得结果，可从团队私密渠道领取。开放平台「开发工具 → API 调试台 → 获取机器人信息」选本应用、tenant_access_token，取顶层 `bot.open_id`。已有可信群事件也可取明确 @ 本机器人的 `event.message.mentions[].id.open_id`。 |
| `FEISHU_APP_ID` | 必填，复核 | 「凭证与基础信息 → 应用凭证 → App ID」。必须与仓库 `.env.example` 中的固定 `cli_…` 完全相同。校验覆盖网页登录与业务事件。 |
| `FEISHU_APP_SECRET` | 必填，复核 | 同页取该企业自建应用的 **App Secret**，与上一行配对，沿用现行生产值。 |
| `FEISHU_TENANT_KEY` | 必填，复核 | 使用同一企业现行生产值，团队已有本地副本。也可在「事件与回调 → 事件日志」打开该企业此前成功投递的 v2 事件，取 `header.tenant_key`，或用已验证的 OAuth user_info 中的 `tenant_key`。完整不透明字符串，区分大小写。tenant_access_token 会过期，不能填进本项。 |
| `APP_BASE_URL` | 必填，复核 | 精确填 `https://calendar.alphapulsex.online`。应用「开发配置 → 安全设置 → 重定向 URL」应已包含 `https://calendar.alphapulsex.online/api/auth/feishu/callback`。 |
| `SUPABASE_URL` | 必填，沿用 | 生产 Supabase 项目 Ducky Calendar 的 **Connect / Project URL**，HTTPS 项目根地址。项目 ref 核对 `ozmgmihgrasammeprolk`，无账号、密码和 REST 路径。 |
| `SUPABASE_SERVICE_ROLE_KEY` | 必填，沿用 | 同项目 **Settings → API Keys** 的服务端 secret（`sb_secret_…`）或 legacy `service_role` JWT。需具备服务角色读写权限，限服务端。 |
| `SESSION_JWT_SECRET` | 必填，沿用 | 团队的现行会话签名密钥，UTF-8 至少 32 字节。代码亦兼容旧名 `DUCKY_SESSION_SECRET`；两个同时存在时优先取新名。保留同一个值以延续已有会话。 |
| `FEISHU_BITABLE_APP_TOKEN` | 必填，沿用 | 团队原登记 Base 的 App Token。打开原 Base，取 `/base/` 后的 token；若处于 Wiki 外壳，从团队已有生产配置取得底层 Base token。须能访问配置表、节假日表及两张登记表。 |
| `CRON_SECRET` | 必填，沿用 | 团队已有调度密钥，至少 32 个字符。与生产 Supabase Vault 的 `ducky_cron_secret` 完全相同。保留既有调度。 |
| `LLM_API_KEY` | 新增，可选 | 来自团队批准的模型服务。留空即使用本地中文规则。配置后，员工原文、当前员工及成员姓名会送往该服务。 |
| `LLM_BASE_URL` | 新增，可选 | 提供方的 HTTPS API 根地址，默认 `https://api.openai.com/v1`。程序会追加 `/chat/completions`，要求支持 JSON Schema Structured Outputs。 |
| `LLM_MODEL` | 新增，可选 | 提供方可用的模型 ID，默认 `gpt-4o-mini`。模型超时 4500 毫秒或返回格式无效时，退回本地规则。 |
| `DUCKY_READ_ONLY` / `VERCEL_ENV` | 环境开关 | 正式可写环境移除 `DUCKY_READ_ONLY=1`；`VERCEL_ENV` 由 Vercel 注入为 `production`。Preview 自动只读。 |
| `DATABASE_URL` | 部署无需配置 | 供数据库操作人使用的 TLS PostgreSQL 连接串。此次生产迁移已经完成。 |

机器人 ID 已由部署协调人保存在本机仅本人可读的 `~/Library/Application Support/DuckyCalendar/cutover-20261130/bot-open-id.txt`，Tenant Key 在同一工作区忽略的 `.env.local`。持有生产账号的同事通过团队既有密钥库领取这两项。11 月 30 日独立租户信息接口缺少读取权限，首次已验签业务事件与网页登录用于确认生产值。

**Encrypt Key 是代码硬要求。** 业务回调还会验证 5 分钟内的时间戳、nonce、原始请求体签名，以及解密后的 Verification Token、App ID、Tenant Key。加密 URL 验证可以没有签名，但仍要解密并核对 token。握手成功后还要用受控业务事件验证 tenant 和机器人身份。

## 3　用新环境构建并部署

在上述生产项目完成变量保存之后，在装有 Git 和 Vercel CLI 的终端、可创建临时目录的位置运行。下列命令适用于第 1 步核实的当前 Team 和项目，使用该同事自己的 Vercel 登录。

```sh
(
  set -eu
  release_dir=$(mktemp -d)
  git clone --quiet --single-branch --branch codex/feishu-registration \
    https://github.com/SaNbO-zZZ/Duckduck-Calender-companyuse.git "$release_dir/source"
  cd "$release_dir/source"
  git checkout --quiet --detach 1e2d9e61ea1d5c1b5b1a5ed6ed2e245dfd6b3306
  test "$(git rev-parse HEAD)" = 1e2d9e61ea1d5c1b5b1a5ed6ed2e245dfd6b3306
  vercel whoami
  vercel link --yes --scope sa-nb-o --project ducky-calendar
  node -e "if(require('./.vercel/project.json').projectId !== 'prj_oFCTdUPIqolHSm8lNzLlNq30wMAQ') process.exit(1)"
  vercel deploy --scope sa-nb-o --prod --skip-domain
)
```

等待部署 **Ready**。在 Deployments 打开刚构建的 **Production** 部署，核对时间、提交源和 9 个函数。记录新 deployment ID。在约定切流窗口对这次构建选择 **Promote → 确认**，核对正式域名已指向新 ID。如果采用 Dashboard 的 **Redeploy**，必须选择包含本次固定代码的部署、目标 Production；在旧版部署上点 Redeploy 会重建旧代码。配置值每次更改都要重新构建并部署。[Vercel 分阶段生产发布](https://vercel.com/docs/cli/deploying-from-cli) · [Production 环境与 Git 跟踪](https://vercel.com/docs/deployments/promoting-a-deployment)

## 4　当场自检并移交飞书配置

以下请求均匿名，无有效业务负载。两条正式 URL 都应返回 **HTTP 403** 和 JSON 错误「回调身份校验失败。」；这一步验证路由和拒绝路径。404 或 HTML 请查域名和 rewrites，503 请查函数日志和两个加密变量，鉴权登录页请查 Deployment Protection。

```sh
for route in events cards; do
  curl --silent --show-error --max-time 12 --write-out ' HTTP %{http_code}\n' \
    -H 'Content-Type: application/json' -H 'X-Lark-Signature: invalid' \
    --data '{}' "https://calendar.alphapulsex.online/api/feishu/$route"
done
```

**完成 Production 重新部署、正式域名切换和上述两项 403 后，通知飞书配置人。** 回传新 deployment ID、固定 Git SHA、函数数、两条探测结果和北京时间。飞书在保存 URL 时会立即发加密 `url_verification`；只有得到 HTTP 200 和原 challenge 才能保存成功。

## 5　飞书配置人接手

1. 打开同一应用「事件与回调」，选择发送至开发者服务器。在「事件配置」保存 `https://calendar.alphapulsex.online/api/feishu/events`，订阅 `application.bot.menu_v6`、`im.message.receive_v1`。在「回调配置」保存 `https://calendar.alphapulsex.online/api/feishu/cards`，添加新版卡片回调 `card.action.trigger`。
2. 在「机器人 → 自定义菜单」配置晚到 `quick_late`、早退 `quick_early`、请假 → 病假 `leave_sick` / 事假 `leave_personal` / 出差 `leave_business`。核对 IM 和 Base 权限、应用可用范围，到「版本管理与发布」创建并发布版本，按企业流程等待生效。[权限、菜单与真机验收](FEISHU_REGISTRATION_SETUP.md)
3. 11 月 30 日，两张原表分页列举均成功，90 笔带编号登记逐笔匹配，另有 3 条无编号历史行。「已撤销」单选值已在两表实读确认。两表的 `records/search` 均返回 HTTP 429 / `99991403`。**12 月 1 日额度恢复后立即复跑原表对账、复核两表「已撤销」（若缺失即补）、核对并执行积压补偿。** 当前基线为 90 synced、0 pending。若仍限流，保留待补齐状态，待两个接口实测恢复再验收。
4. 在受信工作区、装载该应用服务端配置后运行下列只读对账，期望 `matched == receipts`，重复、编号不一致、人员不一致均为 0。覆盖 3 条无编号行对应的历史月份，并核对跨月、未来登记。补偿由既有 16:00 调度处理；需提前排空时，使用生产调度凭据调用 `POST /api/cron/duty-reminder?syncOnly=1`。该调用会实际写入副本并投递待发知会，先看队列，空队列无需手动触发。[补偿与回退步骤](FEISHU_REGISTRATION_SETUP.md#四补偿与核查)
5. 双端真机用约定测试人员及收件人，验证菜单、单聊、群 @ 私聊回卡、首次 Mentor 选择与记忆、修改、撤销、月历移除、知会和台账唯一行。两个握手可在部署完成后立即进行；额度受限时，将依赖 IM 和台账恢复的端到端验收留到接口成功后。回退时先暂停新入口，核对切换后主库增改撤并补齐副本，再恢复旧部署。

```sh
npm run build:auth && node --env-file=.env.local scripts/audit_registration_receipts.cjs
```

## 生产迁移回执 · 2026-11-30

迁移通过目标项目的 SQL Editor 执行，已确认 COMMIT。后续使用 CLI 统一迁移历史时先核实 migration history，避免再次执行同一份 DDL。

生产项目 Free 套餐无托管备份。已私有保存迁移前 13 张应用表的双读一致快照、两张原表与字段，并在独立 PostgreSQL 库恢复应用数据归档，13 表 302 行计数及逐表摘要全部匹配。备份范围为应用业务数据，不含托管 Auth、Storage、Vault 或整个实例的 PITR。事务在锁内复核两张待变更表的备份摘要，再执行迁移和断言。旧站可在部署交接期间完成在途登记；新旧写入分别标记，旧站未确认回执不会进入补偿，旧站已发知会不会重新入队。

| 项目 | 生产复核结果 |
| --- | --- |
| 原九张业务表 | calendar_submission 90；calendar_release_announcement 7；calendar_release_delivery 137；calendar_release_roster 7；duty_weekly_rule 11；duty_avatar_binding 7；duty_exchange_request 0；duty_override 0；duty_notification_delivery 13 |
| 其余四表 | feishu_users 20；company_charter_docs 5；charter_acknowledgements 0；festival_themes 5。13 张表迁移前已有字段逐行复核一致 |
| 新表 | calendar_runtime_cache 1（当前有效在职 HR，与原表实读一致）；feishu_bot_event 0；registration_notice 0 |
| 默认 Mentor | 8 人逐笔匹配最近成功登记中的有效 Mentor；另 12 人无可继承记录，首次选择 |
| 授权 | 16/16 表启用 RLS；anon、authenticated 无表权限；service_role 有 SELECT/INSERT/UPDATE/DELETE。开放策略 0；同步领取函数仅向服务角色开放，已核对两个客户端角色无执行权 |
