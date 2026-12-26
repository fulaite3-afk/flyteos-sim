# GSYS Core — 公司治理系统 P0 MVP

对应需求：SRS v0.2.1（P0 范围：席位/通道、任务闭环 FR-10~12、决议台账 FR-15~17、保密红线 FR-23~24、FR-39 下行触达闭环）

## 技术栈

- Node.js 24+（内置 `node:sqlite`，零外部依赖，离线可跑）
- Express 4.19.2
- 数据主权：SQLite 本地存储，无 SaaS 依赖

## 运行

```bash
npm install
node server.js          # 默认 http://127.0.0.1:8090
# 指定数据库路径（测试隔离）：
#   Windows PowerShell: $env:GSYS_DB="gsys-test.db"; node server.js
```

## 测试

```bash
node test/gsys-test.js   # SRS 验收测试 36 项（需服务已在 8090 运行）
node test/fr39-test.js   # FR-39 下行触达专项 27 项（独立库，require 直调）
```

当前基线：**36 PASS / 0 FAIL**，FR-39 专项 **27 PASS / 0 FAIL**。

## 接口概览

| 分类 | 接口 |
|---|---|
| 健康 | `GET /api/health` |
| 席位 | `POST /api/seats`、`GET /api/seats`、`POST /api/seats/:id/key/rotate`、`DELETE /api/seats/:id/key` |
| 登录 | `POST /api/login`（席位密钥换会话 token） |
| 任务 | `POST /api/tasks`、`POST /api/tasks/:id/ack`、`POST /api/tasks/:id/deliver`、`POST /api/tasks/:id/close` |
| CR | `POST /api/crs`、`POST /api/crs/:id/approve` |
| 纪要 | `POST /api/minutes`、`GET /api/minutes` |
| 通道 | `POST /api/posts`、`GET /api/posts` |
| 签到 | `POST /api/checkin` |
| 一屏 | `GET /api/dashboard` |
| 导出/备份/检索 | `GET /api/export`、`POST /api/backup`、`GET /api/search` |

## 安全现状

见 [SECURITY.md](SECURITY.md)。4 项安全复核（密钥管理 / CR 批复凭据真伪 / 审计 only-append 层次 / 空黑名单告警）当前状态与整改计划已如实列出，整改完成后更新本文档。

## 部署

- 当前形态：本机 MVP（127.0.0.1:8090），数据本地
- 正式落位：资产 B（前置条件：端口放通执行令 + 师傅技术放行 + CR 入库报备）
