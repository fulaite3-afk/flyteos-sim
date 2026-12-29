# fix-drafts 说明（自测修复草案附件）

> 配套 `01_自测发现清单.md`、`02_漏洞解决方案.md`、`03_修复代码草案.md`。全部为草案，**不合并、不推送、不热修**冻结基线 `f137c9be`。

| 文件 | 作用 | 对应发现 | 适用对象 |
|---|---|---|---|
| `app.js.patch` | 前端 4 处修复：CSRF 头、改密提示、席位编辑 `data-*` 防注入、席位密钥改 `POST .../key/rotate` | F-03 / F-02 / F-08 | **部署版** `/app.js`（438 行，blob `32c1cf5`） |
| `server-hardening.snippet.js` | 部署后端加固片段：安全头、`express.json` 上限、登录入参校验、IP 限流示例、统一 404/错误出口、构建标识 | F-04 / F-05 / F-06 / F-01 | **部署版** Node/Express 后端（不在本仓库） |
| `nginx-hardening.conf` | 隔离入口 nginx 加固：`server_tokens off`、CSP/Permissions-Policy、`limit_except`、证书重签 SAN 示例 | F-06 / F-09 / F-07 | 隔离入口 nginx（Marvis 配合） |

## 应用方式（部署前端）
```bash
# 在部署前端目录（先备份 app.js）
git apply --check app.js.patch
git apply app.js.patch
node --check app.js
```
注意：
- 补丁基线是部署实例当前 `/app.js`（`32c1cf5`）；若文件已被改动，先比对再手工合入。
- 第 1 处 CSRF 头需后端在 `/api/me`（或登录/改密响应）返回 `csrfToken` 才能跨页面刷新保持；冻结版 `GET /api/me`（L380-382）当前不返回，见 02 文档 F-03 配合项。
- 改密弹窗提示已按冻结版策略改为 10 位复杂度；但部署版端点 `/api/password` 与冻结版 `/api/change-password`（字段 `old_password/new_password`）不一致，部署对齐冻结版时需同步改调用。

## 冻结基线候选分支（不在本目录）
- 分支 `feature/gsys-selftest-fix-draft`（仅本地），commit `b61962885749822c21d7d69fe1a8de042cc98209`，基于 `f137c9be`，2 文件 +99/-3。
- 查看：`git show b61962885749822c21d7d69fe1a8de042cc98209`。
- 实测：`selftest-fix-test 11/0`、`security-test 59/0`、`gsys-test 36/0`、`fr39-test 27/0`。
