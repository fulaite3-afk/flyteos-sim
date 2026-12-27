# GSYS 安全复核清单（师傅 5 条意见 · 4 项安全复核）

> 状态：整改进行中，已完成项打勾，未完成项如实保留。

## 1. 密钥管理

**当前实现**
- 席位密钥 `seat_key` 由 `crypto.randomBytes(16).toString('hex')` 生成
- 读取限权：仅 `chairman/admin` 可查，且每次读取写审计
- 存于 SQLite `seats.seat_key`

**整改状态**
- [x] 密钥轮换：`POST /api/seats/:id/key/rotate`（旧钥立即失效，审计留痕）
- [x] 密钥吊销：`DELETE /api/seats/:id/key`（清空密钥 + 席位 status=offline，审计留痕）
- [x] 读取限权：仅 chairman/admin，审计留痕
- [ ] 明文落盘 → 改为 `sha256(key)` 存储（评估中：需兼容 `GET /api/seats/:id/key` 明文返回的验收契约，方案为「存哈希 + 发放时一次性返回明文 + 管理员查询走 rotate 重发」）
- [ ] 一人一钥：增加 `members` 表按人发钥（席位绑定，跨席防冒充）

## 2. CR 批复凭据真伪

**整改状态**
- [x] 董事会批准强制 `board_ref`（批复文号/批复文件哈希），非空才可批准，否则 422 拦截
- [x] 批复凭据写入 crs.board_ref + 审计留痕
- [x] 越级审批拦截（须 internal→ceo→board 逐级，已有）

## 3. 审计 only-append 层次

**整改状态**
- [x] 数据库触发器 `audit_no_update` / `audit_no_delete`：`audit_log` 禁止 UPDATE/DELETE（`RAISE(ABORT)`）
- [ ] 哈希链（每条记录含上一条哈希）——增强项，评估中

## 4. 空黑名单告警

**整改状态**
- [x] 地名/IP/坐标黑名单支持 `GSYS_GEO_BLACKLIST`（逗号分隔）或 `GSYS_GEO_BLACKLIST_FILE`（文件）
- [x] 启动时检测：黑名单为空输出醒目 ASCII 告警 + 审计记录「安全告警」
- [x] `secretScan` 覆盖黑名单匹配（任务/帖子/纪要全通道共用）

## FR-39 参数（师傅 12-18 拍板，已定死）

- [x] 回执阈值：普通 4h / 紧急 1h（任务级 `priority` 区分）
- [x] 重推间隔：30/30/60 分钟、上限 3 次（`next_repush_at` 控制节奏，30 分钟内去重）
- [x] 升级梯度：T+2×阈值 → 标红推 CEO；T+6×阈值 → 兜底找回董事长
- [x] 回执三要素：已看到 / 何时交 / 要不要帮忙，缺一即 422 拦截（`ackTriplet`）

## 验证基线

- 验收测试 `test/gsys-test.js`：**36 PASS / 0 FAIL**
- FR-39 专项 `test/fr39-test.js`：**27 PASS / 0 FAIL**（含重推间隔去重、上限、2×/6×升级、三要素、审计触发器）

## 待办

- [ ] Nikon 独立测试（我提供清单，请师傅安排 Nikon 独立跑）
- [ ] 明文密钥 → 哈希存储改造（与验收契约兼容方案确认后实施）
- [ ] 一人一钥 members 表
- [ ] 审计哈希链
