# 版本与来源

此表优先使用真实妙搭 Git 提交与发布记录。Tag 指向**当时的运行工程快照**，后续归档提交不改变这些提交的 SHA。更新说明的图文版见[飞书文档](https://alphapulse.feishu.cn/docx/I7epdYKpToh4xrxckU1cCXTNnDe)。

| 版本 | 日期 | 类型 | 真实提交 | 主要结果 |
| --- | --- | --- | --- | --- |
| 快捷菜单确认修复 | 2026-11-30 | Vercel Production，飞书 1.0.6 | [70f43e9](https://github.com/SaNbO-zZZ/Duckduck-Calender-companyuse/commit/70f43e9cd332fb8820d81db41939a8666f6c05b1) | 晚到和早退均须在表单确认后登记。已核实双端菜单，与测试批次相符的 26 笔登记已撤销。IM 通道月度额度恢复后验收真机表单。[生产部署](https://vercel.com/sa-nb-o/ducky-calendar/AZ8N5prZ7oPCDy6mfSWw8iWRKhdG) |
| 飞书企业应用 1.0.6 | 2026-11-30 | Vercel Production 与飞书机器人发布 | [1e2d9e6](https://github.com/SaNbO-zZZ/Duckduck-Calender-companyuse/commit/1e2d9e61ea1d5c1b5b1a5ed6ed2e245dfd6b3306)，部署 `dpl_Hw5tSwcsNS31vuFudTp2Mag8w5VJ` | 正式域名已切换。事件和卡片加密握手均返回 200，机器人悬浮菜单已发布。原表对账、补偿同步与真机验收待月度额度恢复。[发布回执](VERCEL_CUTOVER_CHECKLIST.md) |
| UI V2 正式版 | 2026-11-25 | Vercel Production | [6e85096](https://github.com/SaNbO-zZZ/Duckduck-Calender-companyuse/commit/6e8509627c7f8679506a0c978c480ee6597d279d)，部署 `dpl_9wTLP9xQwbXKgoCLBasdQ81qbQzT` | 16:36 切换正式站。实景天气、互动鸭与双端日历已上线，生产生日加列另批。[正式站](https://calendar.alphapulsex.online/) · [生产部署](https://vercel.com/sa-nb-o/ducky-calendar/9wTLP9xQwbXKgoCLBasdQ81qbQzT) · [飞书发布回执](https://alphapulse.feishu.cn/docx/I7epdYKpToh4xrxckU1cCXTNnDe#doxcnoW6biVD0dUQvNrtWdzTZep) |
| UI V2 候选 | 2026-11-25 | Vercel 只读预发，正式发布待批 | [6e85096](https://github.com/SaNbO-zZZ/Duckduck-Calender-companyuse/commit/6e8509627c7f8679506a0c978c480ee6597d279d)；Preview `dpl_E7oYw5MaSZJhuGCyiFmdmKvQHXpJ` | 电脑及手机飞书实测通过，21 组布局与 23 次详情检查通过。九表、原定时提醒与五个关闭主题已核对，生产生日加列另批。[验收清单及截图](engineering/UI_V2_PREVIEW_ACCEPTANCE.md) · [飞书回执](https://alphapulse.feishu.cn/docx/I7epdYKpToh4xrxckU1cCXTNnDe#doxcnlRFAdyIjWwUjmYgk4CGbsg) |
| 飞书企业应用 1.0.5 | 2026-11-24 | Vercel + Supabase 正式切流 | 运行提交 `fada875`，Vercel 部署 `dpl_tJxzHXhP95isBCKsi9g6UMwu9g7D` | 原桌面左栏和手机工作台直达正式站，原表登记与私聊通过真实验收。手机工作台已置顶，妙搭助手私聊 19/19 获平台受理。[员工使用指南](https://alphapulse.feishu.cn/docx/I7epdYKpToh4xrxckU1cCXTNnDe#doxcn5jctn9TbDYHPXBf970KwJb) · [发布回执](VERCEL_CUTOVER_CHECKLIST.md) |
| v4.0.0 | 2026-11-13 | 已发布；值日鸭鸭舞台、稳定人员绑定、受控通知和应用数据库迁移 | GitHub `1954376`，Tag `v4.0.0`；妙搭 release `7707564231004244981`；妙搭 commit `3582784` | 发布到 [鸭鸭日历妙搭应用](https://ycn3zdw6f1p7.feishuapp.com/app/app_17fstqsqv1c)。七只鸭鸭动作资源和 `duty-ducks-v2.1` manifest 已接入，7 条 active 绑定已回读；经用户授权 16:00 触发器已启用，并完成一次受控真实收件人单人消息投递核验。 |

> 2026-11-13 复核：对妙搭 runtime 发送受控 `url_verification` 请求，dispatch 成功但响应固定为 `code=200/message=success`，未返回 challenge；本地 `@lark-apaas/nestjs-trigger` 合同确认 `/innerapi/automation/invoke` 为异步接收接口，handler 返回值只进观测日志。最终阻塞记录为妙搭缺少 challenge 响应体合同或官方事件桥接插件；两个触发器继续 disabled。
> 2026-11-13 调研：阻塞只影响 `card.action.trigger` 实时换班闭环，不影响日历、数据库、鸭鸭绑定、16:00 cron 和单人提醒模拟。替代路径按兼容性排序为妙搭应用内 `open_url` 确认页（推荐）、`feishu-approval` 审批自动化、官方 SDK 长连接桥接（需架构例外）和公网 Webhook 中继（不采用）。
> 2026-11-13 open_url：换班卡片改为打开妙搭登录确认页；新增数据库状态机接口、`duty_override` 事务落库和受控状态机测试。触发器 disabled，未发送真实员工消息。
> 2026-11-13 增量：官方妙搭 Webhook 桥接已发布并完成受控合成事件验收。release `7707612599382461472` 修复 `DutyModule` 注册，release `7707613395072044059` 修复 Miaoda wrapper 解包，最终运行代码 commit `040de37`；`dutyCardCallbackBridge` 与 `duty16hReminder` 均最终 disabled。飞书开发者服务器模式保存时返回“Challenge code没有返回”，回调地址未保存；未发送真实员工消息。
> 2026-11-16 修复：舞台通过 React portal 脱离妙搭宿主滚动容器并固定在 viewport；七只鸭鸭统一显示正面 `idle-00`，妙搭 release `7708609200532802549` finished，运行 commit `83136622a2b7b138dce1f1838879f70067c88ce9`。
> 2026-11-16 微调：按截图比例将桌面舞台 `left` 从 `8vw` 校准为 `5vw`；妙搭 release `7708609200532802549` finished，运行 commit `83136622a2b7b138dce1f1838879f70067c88ce9`。
> 2026-11-16 修复：值日鸭鸭舞台改为 fixed 固定于截图红框区域，值日配置暂不可用时按周次显示已批准鸭鸭角色并移除 Unicode emoji 回退；妙搭 release `7708609200532802549` finished，运行 commit `83136622a2b7b138dce1f1838879f70067c88ce9`，触发器 disabled，未发送真实员工消息。
> 2026-11-16 宿主滚动修复：发现飞书打开后应用文档自身仍可滚动，导致固定舞台随 iframe 整体移动；日历路由现在锁定 `html/body/#root` 滚动并将全屏壳设为 `overflow:hidden`，同时保留 portal + fixed 舞台和七只鸭鸭正面 `idle-00`。GitHub `3b90ab0`，妙搭 `1abe1e4`，release `7708612070854462457` finished，未发送真实员工消息。
> 2026-11-16 二次修复：用户复测仍看到宿主滚轮跟随，新增妙搭祖先容器滚动锁，并将日历壳改为 `position:fixed; inset:0`，不再参与文档流高度。GitHub `c2b4157`，妙搭 `26f5b43`，release `7708617439454039041` finished，触发器 disabled，未发送真实员工消息。
> 2026-11-16 终修：将 7 条周排班写入妙搭 `duty_weekly_rule` 并回读稳定人员 ID；日接口空 duty 进入受控回退，点击鸭鸭触发巡场状态机。日历路由固定 body 视口并捕获滚轮，妙搭 release `7708633292102601671` finished，GitHub `5c940c8`，妙搭提交 `8fe6071`；触发器保持 disabled，未发送真实员工消息。
> 2026-11-14 上线：完整 v4.0.0 应用代码同步至妙搭 `sprint/default`，release `7707976878716537855` 回读 `finished`，运行 commit `b8a766f2afc79ee4b29a12e85517c2f78bd3e49e`；应用内 `open_url` 换班确认页与数据库状态机正式上线。两个触发器保持 `disabled`，未发送真实员工消息。
| v3.3.2 | 2026-11-06 | 已发布；天气实况字段兼容；鸭鸭动画恢复 | 妙搭 `3582784`；release `7704718438245649675` | 兼容中央气象台实况 `info:"-"` 的有效响应；保留合肥天气、风速与更新时间；背景降级时仍运行轻量鸭鸭帧循环。 |
| v3.3.1 | 2026-10-26 | 已发布；万圣节视觉修复；更新私聊受理 20/20 | 妙搭 `b4b919a`；GitHub 等价提交见本版 Tag | 桌面日夜边框改为等比呈现，九只独立精细鸭鸭替换旧贴图；修复上线时发现的素材地址与导出语法问题。 |
| v3.3.0 | 2026-10-26 | 已发布；万圣节限时主题；更新私聊受理 20/20 | 妙搭 `5f93928`；GitHub 等价提交 `7647da9` | 10 月 26 日至 11 月 1 日自动显示白天南瓜集市、夜晚月下小镇；11 月 2 日恢复日常主题。 |
| v3.2.1 | 2026-10-21 | 已发布；更新私聊受理 20/20 | `cb2d905`、`bf9ebfb`、`c97af44` | 首页团队文案；正式通讯录核对 20 人，妙搭助手逐人私聊并按版本防重复。 |
| v3.2.0 | 2026-10-21 | 已发布 | `6b79d32` | 区分晚到、请假与提前离开，预计到达时自动更新；插画异步加载，日历先显示。 |
| v3.1.0 | 2026-10-20 | 已发布、试运行 | `8331e9a` | 合肥站实况天气及“合肥天气”文案。 |
| v3.0.6 | 2026-10-20 | 已发布 | `6653ab0` | 新增出差知会，保留历史调休语义。 |
| v3.0.5 | 2026-10-11 | 已发布 | `6c8c196` | 缩短登记等待链路并并行通知。 |
| v3.0.4 | 2026-10-11 | 已发布 | `b10c269` | 晚到知会可选日期和预计到达时间。 |
| v3.0.3 | 2026-10-10 | 已发布 | `2439206` | 修正通知身份与自由作息用语。 |
| v3.0.2 | 2026-10-10 | 已发布 | `480d5b7` | 修复首笔真实登记和读取问题；此标签覆盖该轮多个连续修复提交。 |
| v3.0.1 | 2026-10-10 | 已发布 | `5ffb32d` | 飞书妙搭首次接入并开放全员；包含其后的布局修复。 |

前期归档按时间顺序为：

1. `v1.0.0`：最初视觉设计，见 `archive/local-history/最初视觉设计/leave-calendar.html`。
2. `v1.1.x`：固定人事、全员入口与文案调整，依据飞书文档和会话归档；本机没有逐版完整代码快照。
3. `v2.0.0—v2.1.0`：动态天气与风的本地候选，见 `archive/local-history/第二轮复核工程/` 和 `archive/visual-review/weather-2.0/`；不能把这些文件断言为每一版的完整源码。
4. `v3.0.0`：Claude 协作后的本地视觉基线，见 `archive/claude-prompts/`、`archive/local-history/上线前源文件快照/` 和 `archive/visual-review/claude-3.0/`。Claude 云端会话及未导出的沙箱产物不存在于本机归档。

前期编号为事后整理的历史归档，**没有伪造原提交日期或虚构逐版 Git 提交**。本仓库后来加入这些文件的 `docs(archive)` 提交日期，就是实际归档日期。

## 发布链路与当前来源

- 妙搭原工程的真实提交顺序保留；原 `sprint/default` 分支在本仓库作为 `main` 延续。
- `source/鸭鸭日历.html` 是本地单文件源的当前归档。妙搭的 React/Nest 适配工程位于 `client/` 与 `server/`，两者不能互相冒充自动同步。
- `v3.2.1` Tag 保留首次上线提交 `cb2d905`；`v3.2.1+roster.1` Tag 对应本轮最终工程快照 `c97af44`。实际运行代码发布提交为 `bf9ebfb`，随后将名单读取策略作为数据库迁移发布。GitHub `main` 还包含历史归档、图文和工程文档提交，不能将其 `HEAD` 当作线上发布 SHA。
- `v3.3.0` 妙搭正式发布提交 `5f93928`，release ID `7700877917384330495`。GitHub 对应运行工程提交 `7647da9` 是从妙搭提交 cherry-pick 而来，代码等价但 SHA 不同；原提交号在提交说明中保留。限时素材由妙搭应用文件存储提供，GitHub 同时留有公开归档副本，不包含员工登记数据。
- `v3.3.1` 妙搭最终提交 `b4b919a`，release ID `7700920271985659142`。同轮前两次候选发布在烟雾测试中分别暴露生成 HTML 语法错误与素材内部路径不可访问，均在最终发布前修复并保留提交历史。飞书 CDN 素材签名有效期覆盖 2026 年试点周；主题限制为该年度。
- 飞书妙搭 release ID、问题根因与验收边界记录在 `docs/engineering/`；机器人“已发送”与用户“已阅读”仍是不同状态。
> 2026-11-16 修复：值日鸭鸭舞台“发起换班”接入登录态员工选择、`POST /api/duty/exchange-requests` 和 `open_url` 确认页；妙搭 release `7708645470713875457` finished，GitHub `f892bb8`，妙搭 `06ae021`。`duty16hReminder` 与 `dutyCardCallbackBridge` 继续 disabled，未发送真实员工消息。
> 2026-11-16 启用：按用户授权启用 `duty16hReminder`（`0 16 * * *`，`Asia/Shanghai`）；先向张三波完成受控测试提醒并回读成功，再向今日排班选中的 Mia 发送“已启动值日表”并回读成功，均由“鸭鸭日历”应用身份发送。消息接受不等同于已读，未在 Git 保存 open_id 或凭证。
> 2026-11-16 线上数据修复：首次 16:00 `duty16hReminder` 触发链路成功但 online 排班为空，handler 返回 `needs_review`；已将 7 条周排班和 7 条鸭鸭绑定写入 online 并回读确认，触发器保持 enabled，下一次 16:00 继续验收自动投递。
> 2026-11-16 UI 修复：换班选择面板改为 body portal 的独立固定对话层，提升下拉层级并锁定背景滚轮；妙搭 release `7708696974699613216` finished，GitHub `4af49a0`，妙搭 `1982753`。
> 2026-11-16 线上核验：只读回读确认 `duty16hReminder` 为 `enabled`（`0 16 * * *`，`Asia/Shanghai`），online active 周排班/鸭鸭绑定均为 7 条；修复前首次 16:00 安全返回 `needs_review` 且当天投递记录为 0，下一次 16:00 作为数据修复后的自动投递验收点。
