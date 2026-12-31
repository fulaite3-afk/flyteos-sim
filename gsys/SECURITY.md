# GSYS 安全复核清单（师傅 5 条意见 · 4 项安全复核 + 12-27 真整改令）

> 状态：12-27 安全整改 + 12-29 自测修复 + 12-30 CEO 整改（R1–R7 + 条件 A）已在候选分支落地，五套自动化测试全绿；仅进候选分支，不碰冻结基线 `f137c9be`，待师傅逐行实证、另立新基线重新冻结。

## 0. 12-27 真整改令闭环状态

| 项 | 内容 | 状态 | 自动化证据 |
|---|---|---|---|
| S1 | board 阶段强制非空 `board_ref`：空/空白 422 不落库，有效才写 `crs.board_ref` 并审计；审批阶段角色越权 403+审计 | [x] 已落地 | `test/security-test.js` S1-1~S1-8 |
| S2 | 口令加盐 scrypt 哈希（`scrypt$salt$hash`），明文比对路径清零；首登强制改密（弱口令/原口令 422）；改密后旧会话失效；登录失败 5 次锁定 15 分钟 | [x] 已落地 | S2-1~S2-12 |
| S3 | 席位密钥仅存 sha256 哈希，明文列清空；`GET /key` 410 不可取回；`rotate` 一次性换发、旧钥立即失效；`DELETE` 吊销停用 | [x] 已落地 | S3-1~S3-10 |
| M1 | 派单默认回执阈值对齐 FR-39：普通 4h / 紧急(priority=urgent) 1h；交付默认 72h 落库 `deliver_hours` 且可任务级覆盖 | [x] 已落地 | M1-1~M1-4 |
| M2 | 保密扫描全通道：tasks / CR报备 / CR审批 / 纪要 / 签到 / 发帖 / 任务动作；签到与纪要须认证；冒充 403；命中留审计不落原文 | [x] 已落地 | M2-1~M2-10 |
| M3 | `/api/seats` 接入 `requireAuthOrSeatKey`：未认证 401、伪造 X-Seat-Key 403 | [x] 已落地 | M3-1~M3-2 |
| M4 | 自动触达发帖与审计改用系统席位 `GSYS系统`（不再写死 QwenWork） | [x] 已落地 | M4-1~M4-2 |
| L1 | README/本文件如实声明依赖：Express ^4.19.2（需 npm install）+ 内置 node:sqlite | [x] 已更正 | README/本文件 |
| L2 | Cookie `HttpOnly; SameSite=Strict`（HTTPS 或 `GSYS_COOKIE_SECURE=1` 时加 `Secure`）；会话绑定 CSRF 校验（写请求须 `X-CSRF-Token`；席位密钥免 Cookie 约束） | [x] 已落地 | L2-1~L2-5 |
| FR-39① | 重推/升级事件去重：`fr39_events` 表 `UNIQUE(task_id,kind,tier)`，每任务每档只触发一次 | [x] 已落地 | FR39-1~FR39-2 |
| FR-39② | 升级后置 `ESCALATED` 仍属未回执，继续被 tick 扫到并升兜底档 | [x] 已落地 | FR39-3~FR39-4 |
| FR-39③ | tick 基于数据库状态，不依赖内存 timer；子进程重启后仍能扫到未回执任务并升级 | [x] 已落地 | FR39-5（`test/fr39-restart-child.js`） |

## 0.1 12-30 CEO 系统整改（候选分支）

| 项 | 内容 | 状态 | 自动化证据 |
|---|---|---|---|
| R1 | 8 个写入通道 + 值守通道统一 `assertNoSecrets`：NFKC 归一 + 去零宽/双向/格式控制符 + 空白折叠，raw/norm/compact 三路匹配；IP 八位组分隔容忍 + 0-255 校验 + IPv6；令牌混淆容忍；GEO 黑名单规范化匹配；命中 422 不落库；审计只记 `channel` + `reason_category` 不记原文 | [x] 已落地 | `test/rectification-test.js` R1（8 通道×11 类变体 + 正对照） |
| R2 | `authorizeWrite` 合并双守卫：Cookie 会话强制 `X-CSRF-Token` 恒定时间比较；非空 `x-seat-key` 与 Cookie 混用 403 `AMBIGUOUS_AUTH`；仅无 Cookie 且验真通过免 Token；无效 Cookie 不回落密钥通道；空白 key 视为不存在；同名 Cookie 歧义按无效会话；删除 `csrfGuard` 的 `x-seat-key` 短路 | [x] 已落地 | R2（E3-01-R1/R2、7-02～7-07、3-05、E3-02） |
| R3 | 读面角色白名单：`/api/seats`、`/api/tasks`、`/api/crs`、`/api/export`、`/api/search`、`/api/duties[/:id]` 挂 `requireKnownRole`，未知角色（`role=none`）默认拒绝，仅 `/api/me` 例外 | [x] 已落地 | R3 / AS-7 |
| R4 | 登录与会话鉴权校验席位状态：`offline` 席位禁登录，既有会话立即失效 401 | [x] 已落地 | R4 |
| R5 | `board_ref` 接 `board_ledger` 校验状态/时效；重复凭据拦截；台账未收录的过渡期凭据人工核验留痕（审计 + `board_ref_verified` 标记） | [x] 已落地 | R5 / S1 |
| R6 | tick 升级窗口贯通任务级 `ack_hours`（全局 4h/1h 仅缺省回退），任务级短时限能触发 T+2x/T+6x；逐任务幂等、`ESCALATED` 续升、重启续跑 | [x] 已落地 | R6 / FR39 全量 / AS-6 |
| R7 | `fr39_events` / `duty_events` append-only 触发器（UPDATE/DELETE 实测被拒）；审计哈希链仍为增强项 | [x] 已落地 | R7 / fr39-test E1-E2 |
| 条件 A | 值守闭环：`duties` / `duty_acknowledgements` / `duty_events` 三表 + 5 个接口 + `runDutyTouch` 调度器；空报平安 422；逾期补回执 `OVERDUE_ACKED` 与原超时时长永久留痕；通道降级为通知出口（消息带 `duty_id`，不接受通道回执） | [x] 已落地 | `test/rectification-test.js` AS-1～AS-8（含 `test/duty-restart-child.js` 重启续跑） |

## 1. 密钥管理

**当前实现**
- 席位密钥由 `crypto.randomBytes(24).toString('hex')` 生成
- 仅存 `seats.seat_key_hash = sha256(key)`，`seat_key` 明文列始终为空
- 明文不可取回：`GET /api/seats/:id/key` 返回 410 并记审计「取密钥被拒」
- 换发：`POST /api/seats/:id/key/rotate`（仅 chairman/admin，新钥明文仅本次响应一次性返回，旧钥立即失效）
- 吊销：`DELETE /api/seats/:id/key`（清哈希 + status=offline）
- 校验：`verifySeatKey` 查哈希 + `timingSafeEqual` + 排除 offline 席位

**整改状态**
- [x] 密钥轮换
- [x] 密钥吊销
- [x] 读取限权 + 审计
- [x] 明文落盘 → sha256 哈希存储（旧库启动时自动迁移明文→哈希并清空明文列）
- [ ] 一人一钥：增加 `members` 表按人发钥（增强项，待排期）

## 2. CR 批复凭据真伪

- [x] 董事会批准强制非空 `board_ref`（≤200 字符且过保密扫描），空/空白 422 拦截不落库；有效才写 `crs.board_ref` + status=已批准 + 审计留痕
- [x] 审批阶段角色收敛：internal=chairman/admin/manager；ceo=chairman/admin；board=chairman；越权 403 + 审计
- [x] 逐级审批拦截（须 internal→ceo→board）

## 3. 审计 only-append 层次

- [x] 数据库触发器 `audit_no_update` / `audit_no_delete`：`audit_log` 禁止 UPDATE/DELETE（`RAISE(ABORT)`）
- [x] 同上覆盖 `fr39_events` / `duty_events`（12-30 R7）
- [ ] 哈希链（每条记录含上一条哈希）——增强项，如实披露、评估中

## 4. 空黑名单告警

- [x] 支持 `GSYS_GEO_BLACKLIST`（逗号分隔）/ `GSYS_GEO_BLACKLIST_FILE`（文件）
- [x] 启动黑名单为空输出醒目 ASCII 告警 + 审计「安全告警」（系统席位）
- [x] `scanContent` 覆盖全通道（保密红线 + 温情口径），命中只记审计不落原文

## FR-39 参数（师傅 12-18 拍板，已定死）

- [x] 回执阈值：普通 4h / 紧急 1h（任务级 `priority` 区分；派单默认值已对齐）
- [x] 重推间隔：30/30/60 分钟、上限 3 次（`next_repush_at` + `fr39_events` 双控）
- [x] 升级梯度：T+2×阈值 → 标红推 CEO；T+6×阈值 → 兜底找回董事长（升级后 `ESCALATED` 继续升）
- [x] 回执三要素：已看到 / 何时交 / 要不要帮忙，缺一即 422 拦截（`ackTriplet`）
- [x] 进程重启 tick 仍生效（数据库状态驱动）

## 验证基线

- 验收测试 `test/gsys-test.js`：**36 PASS / 0 FAIL**（自包含临时库 + 随机端口）
- FR-39 专项 `test/fr39-test.js`：**27 PASS / 0 FAIL**
- 安全整改专项 `test/security-test.js`：**59 PASS / 0 FAIL**
- 自测修复专项 `test/selftest-fix-test.js`：**11 PASS / 0 FAIL**
- 12-30 整改专项 `test/rectification-test.js`：**94 PASS / 0 FAIL**（R1–R7 + 条件 A / AS-1～AS-8）

## 待办

- [ ] 师傅复审签闸门一（不晚于 12-29）
- [ ] Nikon 独立对抗验证（12-30）
- [ ] 一人一钥 members 表（增强项）
- [ ] 审计哈希链（增强项）
