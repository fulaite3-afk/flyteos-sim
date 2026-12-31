# GSYS Core — 公司治理系统 P0 MVP

对应需求：SRS v0.2.1（P0 范围：席位/通道、任务闭环 FR-10~12、决议台账 FR-15~17、保密红线 FR-23~24、FR-39 下行触达闭环、12-27 安全整改令 S1/S2/S3/M1-M4/L2、12-30 CEO 系统整改 R1~R7 + 验收条件 A 值守闭环）

## 技术栈

- Node.js 24+（内置 `node:sqlite`）
- Express ^4.19.2（唯一 npm 依赖，运行前需 `npm install`）
- 数据主权：SQLite 本地存储，无 SaaS 依赖

## 运行

```bash
npm install
node server.js          # 默认 http://127.0.0.1:8090
# 指定数据库路径（测试隔离）：
#   Windows PowerShell: $env:GSYS_DB="gsys-test.db"; node server.js
```

- 首登强制改密（S2）：初始化账号使用初始口令 `GSYS_INIT_PASSWORD`（默认 `Flyteos@2026`）登录后 `must_change_password=true`，必须先调用 `POST /api/change-password` 改为强口令（≥10 位，含大小写字母+数字+特殊字符，且不得为初始口令/弱口令）方可访问业务接口；改密后旧会话立即失效。
- 席位密钥（S3）：库中仅存 `sha256` 哈希，明文不可取回（`GET /api/seats/:id/key` 返回 410）；由 chairman/admin 调用 `POST /api/seats/:id/key/rotate` 一次性换发新密钥（旧钥立即失效），`DELETE /api/seats/:id/key` 吊销并停用。
- CSRF/写请求守卫（L2 + 12-30 R2）：Cookie 写请求强制携带与会话绑定的 `X-CSRF-Token`（恒定时间比较）；有效 Cookie 会话同时带非空 `x-seat-key` 一律 403 `AMBIGUOUS_AUTH`（消除双主体错位）；仅无 Cookie 且 `verifySeatKey` 验真通过才免 Token；无效/过期/同名歧义 Cookie 不回落到密钥通道（401）。
- 统一保密扫描（12-30 R1）：8 个写入通道 + 值守通道统一走 `assertNoSecrets(channel, text, who)`，NFKC 归一 + 去零宽/双向/格式控制符 + 空白折叠，生成 raw/norm/compact 三路匹配，命中 422 不落库；审计只记 `channel` + `reason_category`（SECRET_IP/SECRET_TOKEN/GEO_BLACKLIST/WARM_WORD），不记原文。
- 读面角色白名单（12-30 R3）：`/api/seats`、`/api/tasks`、`/api/crs`、`/api/export`、`/api/search`、`/api/duties[/:id]` 均挂 `requireKnownRole`，未知角色（如 `role=none`）默认拒绝，仅 `/api/me` 例外。
- 席位状态校验（12-30 R4）：`offline` 席位禁止登录，既有会话立即失效（401）。
- 董事会台账（12-30 R5）：`board_ref` 接入 `board_ledger` 校验状态/时效，重复凭据拦截；台账未收录的过渡期凭据走人工核验留痕审计（`board_ref_verified=false`）。台账维护接口：`GET/POST /api/board-ledger`。
- 值守闭环（12-30 条件 A）：`duties` / `duty_acknowledgements` / `duty_events` 三表；`POST /api/duties`（指派）、`POST /api/duties/:id/ack`（回执）、`GET /api/duties[/:id]`、`POST /api/duties/:id/close`（销项）；调度器 `runDutyTouch` 随 tick 读库续跑：超时自动 OVERDUE + 30/30/60 重推 + T+2x/T+6x 分级升级（`ESCALATED` 续升），通知仅下发（消息带 `duty_id`），逾期补回执标 `OVERDUE_ACKED`/`OVERDUE_FACTUAL`/`OVERDUE_BLOCKED` 且超时时长与事件线永久留痕。

## 测试

```bash
node test/gsys-test.js       # SRS 验收测试 36 项（自包含：临时库 + 随机端口，无需预启服务）
node test/fr39-test.js       # FR-39 下行触达专项 27 项（独立库，require 直调）
node test/security-test.js   # 12-27 安全整改专项 59 项（S1/S2/S3/M1-M4/L2 + FR-39 三条补充）
node test/selftest-fix-test.js        # 12-29 自测修复专项 11 项
node test/rectification-test.js       # 12-30 CEO 整改专项 94 项（R1–R7 + 条件 A / AS-1～AS-8，含重启子进程 test/duty-restart-child.js）
```

当前候选分支自测：验收 **36 PASS / 0 FAIL**，FR-39 专项 **27 PASS / 0 FAIL**，安全整改专项 **59 PASS / 0 FAIL**，自测修复专项 **11 PASS / 0 FAIL**，整改专项 **94 PASS / 0 FAIL**（合计 227 PASS / 0 FAIL）。

## 接口概览

| 分类 | 接口 |
|---|---|
| 健康 | `GET /api/health` |
| 认证 | `POST /api/login`、`POST /api/logout`、`GET /api/me`、`POST /api/change-password` |
| 席位 | `GET /api/seats`（会话或席位密钥）、`GET /api/seats/:id/key`（410 不可取回）、`POST /api/seats/:id/key/rotate`、`DELETE /api/seats/:id/key` |
| 任务 | `POST /api/tasks`、`GET /api/tasks`、`POST /api/tasks/:id/action`（ack/start/deliver/accept） |
| CR | `POST /api/crs`、`GET /api/crs`、`POST /api/crs/:id/approve`（internal/ceo/board，board 必须带非空 `board_ref`，接入台账校验） |
| 台账 | `GET /api/board-ledger`、`POST /api/board-ledger`（chairman） |
| 值守 | `POST /api/duties`、`POST /api/duties/:id/ack`、`GET /api/duties`、`GET /api/duties/:id`、`POST /api/duties/:id/close` |
| 纪要 | `POST /api/minutes` |
| 通道 | `POST /api/posts`（会话或席位密钥） |
| 签到 | `POST /api/checkins`（会话或席位密钥） |
| 审计 | `GET /api/audit` |
| 一屏 | `GET /api/dashboard` |
| 导出/备份/检索 | `GET /api/export`、`POST /api/backup`、`GET /api/search` |

## 安全现状

见 [SECURITY.md](SECURITY.md)。12-27 整改令 S1/S2/S3/M1/M2/M3/M4/L2、FR-39 三条补充、12-29 自测修复与 12-30 CEO 整改 R1–R7 + 验收条件 A 均已落地并有自动化用例覆盖（仅进候选分支，不碰冻结基线 `f137c9be`，待师傅逐行实证、另立新基线重新冻结）。

## 部署

- 当前形态：本机 MVP（127.0.0.1:8090），数据本地
- 正式落位：资产 B（前置条件：端口放通执行令 + 师傅技术放行 + CR 入库报备）
