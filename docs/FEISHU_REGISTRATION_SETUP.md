# 鸭鸭日历机器人配置与验收

适用于 Supabase 主库版本。操作人需要能够管理原飞书企业自建应用、原多维表格和目标 Vercel 项目。正式迁移、生产部署、应用发布和员工通知按项目切流清单分别批准。

2026-11-30 生产 SQL 已执行。负责正式 Vercel 部署的同事请直接使用[生产环境配置与部署操作单](VERCEL_PRODUCTION_REGISTRATION.md)，其中记录了部署提交、变量来源、匿名探测、生产数据和权限复核结果。

## 一、准备数据与服务端配置

1. 在隔离库先应用现有迁移，再应用 `supabase/migrations/20261130000100_registration_bot.sql`。新迁移在一个事务内执行。在隔离 PostgreSQL 可用 `tests/registration-bot.sql` 检查权限、默认 Mentor、知会任务与同步租约。
2. 切换前暂停旧端登记写入，备份两张原表和 Supabase 回执，按登记编号与飞书记录 ID 对账。旧版有回执且确认建行的登记进入团队动态；未确认的历史尝试留待人工核对。逐月加载月历会把仅在原表中的记录（含无编号行）保存为 `calendar_runtime_cache` 的 `legacy:YYYY-MM` 快照。核对涉及的所有月份，含跨月及未来登记。核对时要求原表可读。额度耗尽且月份尚无快照时，月历暂时只显示主库登记；节假日也会优先用之前成功刷新过的月快照。核对数量后再开放写入。切换后以主库修改登记。
3. 在 Supabase 核实 `calendar_runtime_cache.key='hr_open_id'` 的 JSON 字符串值对应当前在职人事。迁移从最近成功登记中的有效人事初始化。没有历史或需更换收件人时，配置该行并设未来有效期。无有效缓存时，服务会尝试读取原表中的全局人事配置；预先配置可使首笔登记也脱离飞书读取。默认 Mentor 从申请人最近一次有有效 Mentor 的成功登记回填。
4. 在 Vercel 服务端按环境设置 `.env.example` 中的配置。飞书应用后台的 Verification Token 和 Encrypt Key 分别对应 `FEISHU_VERIFICATION_TOKEN`、`FEISHU_ENCRYPT_KEY`。启用加密推送。核对 `FEISHU_APP_ID`、`FEISHU_TENANT_KEY`、`FEISHU_BOT_OPEN_ID`，最后一项是本应用机器人自己的 open_id，可通过机器人信息接口核实。设置原有 Base 凭证、Supabase 服务凭证和调度密钥。Preview 自动只读，可信本地可用 `DUCKY_READ_ONLY=1` 验证。
5. 可选模型通过 `LLM_API_KEY`、`LLM_BASE_URL` 和 `LLM_MODEL` 配置。Base URL 填 Chat Completions 兼容服务的 HTTPS API 根路径。启用后，员工原文、北京时间、当前员工姓名和有效成员姓名会发往该服务。使用企业批准的模型端点。留空 API Key 时使用本地中文规则；模型超时或输出无效也走本地规则。

## 二、飞书开放平台后台

进入原企业应用，打开「应用能力 → 机器人」。确保可用范围覆盖测试员工、Mentor 和人事。进入「权限管理」核对下表中的应用身份权限，同时将机器人应用加入原 Base 对应的数据访问范围。

| 用途 | 权限 Scope |
| --- | --- |
| 用户与机器人单聊 | `im:message.p2p_msg:readonly` |
| 群中提及机器人 | `im:message.group_at_msg:readonly` |
| 发送、回复消息及更新本应用发出的卡片 | `im:message:send_as_bot`（更新卡片接口也接受 `im:message:update`） |
| 原表对账、设置与节假日读取、登记行新增和更新 | 现有 `bitable:app`；若采用细分权限，配齐 `base:record:retrieve`、`base:record:create`、`base:record:update` |

在「事件与回调」中选择发送至开发者服务器。两个公开路径重写到同一个 Serverless Function。保存地址时验证服务需要能返回原始 challenge。

| 后台位置 | 请求地址 | 添加项 |
| --- | --- | --- |
| 事件配置 | `https://calendar.alphapulsex.online/api/feishu/events` | `application.bot.menu_v6`、`im.message.receive_v1` |
| 回调配置 | `https://calendar.alphapulsex.online/api/feishu/cards` | 新版卡片交互回调 `card.action.trigger` |

在「机器人 → 机器人自定义菜单」依次建立三个一级菜单。「请假」设为展开子菜单，其余可点击项选择「推送事件」，自定义事件标识逐字填入下表。

| 一级 | 二级 | event_key | 员工点击后的结果 |
| --- | --- | --- | --- |
| 晚到 | | `quick_late` | 打开表单，预计到达默认填点击时刻加一小时。可调整日期、时间和 Mentor，确认后登记。 |
| 早退 | | `quick_early` | 打开表单，离开时间预填当前北京时间。可调整日期、时间和 Mentor，确认后登记至所选日 24:00。 |
| 请假 | 病假 | `leave_sick` | 病假表单 |
| 请假 | 事假 | `leave_personal` | 事假表单 |
| 请假 | 出差 | `leave_business` | 出差表单 |

两张原表为 `tbl8QsErHASp6bc8` 与 `tbl1LXmtRrR93JYe`。在「状态」单选字段保留「已登记」并预置「已撤销」。确认「通知状态」支持「发送中」「已发送」「待核对」，登记编号可搜索，机器人具备两表的行读写权限。

验收时先点菜单，核对月历登记数和知会任务数均无变化，再在收到的卡片内选择日期并确认。消息发送接口返回 99991403 时，菜单事件仍可到达，表单无法送入会话。此时可直接从工作台的鸭鸭日历网页登记。

## 三、分环境验证

- **只读 Preview**　验证两条 URL 的握手，签名错误应拒绝。Preview 下有效业务事件应返回 403。用隔离数据库、测试应用及测试收件人验证可写链路。
- **员工操作**　先用无默认 Mentor 的测试成员点击晚到，再点击早退，核对只需首次选择。逐个提交三个请假子菜单。单聊测试「明天 11 点半晚到」「明天上午九点到后天下午两点请年假」「查我的登记」。群聊只响应该机器人的提及，后续卡片发给申请人私聊。
- **修改和撤销**　用回执修改时间或 Mentor，检查修订号、原地刷新和两类收件人。相同收件人只生成一项知会。用另一员工操作应被拒绝。撤销后核对月历移除、卡片锁定、台账状态变为「已撤销」。
- **额度故障**　模拟 429、建行后响应超时、同一事件重复投递与双击旧回执。先核对主库回执，再看知会和台账各自状态。IM 同样受限时，知会保存在 `registration_notice` 中等待补发；申请人也可用网页查看主库动态。
- **批准上线**　完成测试租户真机验收和数据对账后，按切流清单批准生产 SQL、部署和飞书应用版本发布，记录版本及提交号。批量员工知会单独批准。

## 四、补偿与核查

现有带 Bearer `CRON_SECRET` 的 16:00 提醒任务同时尝试补偿。单独补偿可由受信调度器请求 `POST /api/cron/duty-reminder?syncOnly=1`，使用同一 Authorization 头。该模式只处理登记知会、台账副本及未完成机器人事件。每轮分批领取到期任务，可按积压量重复运行；`dryRun=1` 保持只读。更改生产调度频率前按清单批准。

`calendar_submission.base_sync_state='pending'` 表示待补齐。检查 `base_sync_attempts`、`base_sync_error`、`base_lease_until`、`base_synced_at` 及当前修订号。429 和超时保留待补齐，首次创建使用稳定的 client token；重试创建前先查业务编号。查到多条时置为 `failed`，由人事核实唯一行后设置正确 `record_id` 并恢复 `pending`。历史未确认回执须先对账。单次 IM 受理以知会任务的 `sent_at` 为准。

在额度耗尽期间观察主库登记数及活跃动态，在恢复后比对每个登记编号的唯一台账行、最新修订和撤销状态。若需回退，先停止新入口写入、清点期间所有新建/变更/撤销并补齐原表，再恢复旧入口。

[飞书机器人自定义菜单](https://open.larksuite.com/document/uAjLw4CM/ukTMukTMukTM/bot-v3/bot-customized-menu) · [Card 2.0 组件](https://open.feishu.cn/document/feishu-cards/card-json-v2-components/component-json-v2-overview) · [飞书事件加密](https://open.feishu.cn/document/ukTMukTMukTM/uYDNxYjL2QTM24iN0EjN/event-subscription-configure-/encrypt-key-encryption-configuration-case) · [Vercel waitUntil](https://vercel.com/docs/functions/functions-api-reference/vercel-functions-package)
