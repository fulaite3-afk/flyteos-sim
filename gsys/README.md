# GSYS Core — 公司治理系统 P0 MVP

对应需求：SRS v0.2.1（P0 范围：席位/通道、任务闭环 FR-10~12、决议台账 FR-15~17、保密红线 FR-23~24、FR-39 下行触达闭环、12-27 安全整改令 S1/S2/S3/M1-M4/L2）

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
- CSRF（L2）：Cookie 会话的写请求须携带与会话绑定的 `X-CSRF-Token`（登录/改密响应返回 `csrfToken`）；席位密钥 `X-Seat-Key` 请求不受 Cookie 约束。

## 测试

```bash
node test/gsys-test.js       # SRS 验收测试 36 项（自包含：临时库 + 随机端口，无需预启服务）
node test/fr39-test.js       # FR-39 下行触达专项 27 项（独立库，require 直调）
node test/security-test.js   # 12-27 安全整改专项 59 项（S1/S2/S3/M1-M4/L2 + FR-39 三条补充）
```

当前基线：验收 **36 PASS / 0 FAIL**，FR-39 专项 **27 PASS / 0 FAIL**，安全整改专项 **59 PASS / 0 FAIL**。

## 接口概览

| 分类 | 接口 |
|---|---|
| 健康 | `GET /api/health` |
| 认证 | `POST /api/login`、`POST /api/logout`、`GET /api/me`、`POST /api/change-password` |
| 席位 | `GET /api/seats`（会话或席位密钥）、`GET /api/seats/:id/key`（410 不可取回）、`POST /api/seats/:id/key/rotate`、`DELETE /api/seats/:id/key` |
| 任务 | `POST /api/tasks`、`GET /api/tasks`、`POST /api/tasks/:id/action`（ack/start/deliver/accept） |
| CR | `POST /api/crs`、`GET /api/crs`、`POST /api/crs/:id/approve`（internal/ceo/board，board 必须带非空 `board_ref`） |
| 纪要 | `POST /api/minutes` |
| 通道 | `POST /api/posts`（会话或席位密钥） |
| 签到 | `POST /api/checkins`（会话或席位密钥） |
| 审计 | `GET /api/audit` |
| 一屏 | `GET /api/dashboard` |
| 导出/备份/检索 | `GET /api/export`、`POST /api/backup`、`GET /api/search` |

## 安全现状

见 [SECURITY.md](SECURITY.md)。12-27 整改令 S1/S2/S3/M1/M2/M3/M4/L2 与 FR-39 三条补充已落地并有自动化用例覆盖，待师傅复审签闸门一与 Nikon 独立对抗验证。

## 部署

- 当前形态：本机 MVP（127.0.0.1:8090），数据本地
- 正式落位：资产 B（前置条件：端口放通执行令 + 师傅技术放行 + CR 入库报备）
