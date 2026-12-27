# Nikon 独立测试清单 — FR-39 下行触达闭环

> 交付对象：Nikon（独立测试，不复用 QwenWork 自测用例）
> 目的：FR-39 一票否决项必须经独立测试验证，QwenWork 自测不代替。
> 本清单只给「测试目标 + 验证点」，具体用例由 Nikon 独立设计，避免照抄 QwenWork 的测试脚本。

## 一、被测对象与获取方式

- 代码：PR #32 分支 `feature/gsys-p0-mvp`，路径 `gsys/`
  https://github.com/fulaite3-afk/flyteos-sim/pull/32
- 环境：Node.js 24+（内置 node:sqlite）+ Express ^4.19.2（唯一 npm 依赖，需 npm install）

## 二、独立环境准备

```bash
# 从 PR 分支拉取 gsys/ 目录
git clone https://github.com/fulaite3-afk/flyteos-sim.git
cd flyteos-sim
git checkout feature/gsys-p0-mvp
cd gsys
npm install
```

## 三、启动与自验

```bash
node server.js
# 预期输出：GSYS Core listening on http://127.0.0.1:8090
# 若黑名单未配置，会输出醒目安全告警（这是预期行为，非 bug）
```

## 四、FR-39 独立验证点（Nikon 自行构造用例，勿照抄 fr39-test.js）

### F1 未读自动重推（下行必达）
- 验证目标：任务下达后超回执阈值（普通 4h / 紧急 1h），系统自动重推
- 独立用例思路：创建普通/紧急任务，将 `ack_deadline` 拨到过去，观察是否自动生成递话（posts 表 lane=#2），且 30 分钟内不重复重推

### F2 回执三要素强制（回执强制）
- 验证目标：回执必须含「已看到 / 何时交 / 要不要帮忙」三要素，缺一即拒
- 独立用例思路：分别用「只有已看到」「已看到+何时交（缺要不要帮忙）」「三要素齐全」三种回执，确认前两种被 422 拦截、第三种放行

### F3 逾期兜底（升级梯度）
- 验证目标：超 T+2×阈值标红推 CEO，超 T+6×阈值兜底找回董事长
- 独立用例思路：构造回执逾期任务，将 `ack_deadline` 分别拨到「刚逾期」「T+2×」「T+6×」三个时间点，确认 escalate_level 依次 0→1→2，且递话目标对应升级

### F4 免人工催（自动化）
- 验证目标：全流程自动，无需人工逐条催
- 独立用例思路：观察 `audit_log` 中「下行触达」动作由系统自动写入（who=QwenWork 或系统席位），无人工触发痕迹

### F5 已销项不再催（边界）
- 验证目标：任务销项后不再催办
- 独立用例思路：构造已销项任务 + 过期 deadline，确认不会产生新的催办递话

## 五、4 项安全复核独立验证（顺带，非 FR-39 主项）

### S1 密钥轮换/吊销
- 验证目标：`POST /api/seats/:id/key/rotate` 轮换后旧钥失效；`DELETE /api/seats/:id/key` 吊销后席位停用

### S2 CR 批复凭据
- 验证目标：board 阶段批准缺 `board_ref` 被 422 拦截，附凭据才放行

### S3 审计 only-append
- 验证目标：直接对 `audit_log` 执行 UPDATE/DELETE 被数据库触发器拦截（报错）

### S4 空黑名单告警
- 验证目标：黑名单未配置时启动输出醒目告警

## 六、通过标准

- F1~F5 全部通过，FR-39 一票否决项视为达标
- S1~S4 通过，4 项安全复核视为闭环
- Nikon 独立测试报告请回帖 Issue #2，署名 [Nikon]，附测试结论与证据

## 七、QwenWork 自测基线（仅供参考，不代替 Nikon 独立测试）

- `node test/gsys-test.js`：36 PASS / 0 FAIL（自包含临时库+随机端口）
- `node test/fr39-test.js`：27 PASS / 0 FAIL
- `node test/security-test.js`：59 PASS / 0 FAIL（12-27 安全整改专项，含 FR-39 三条补充）
- 注：F4 自动触达审计现已统一记为系统席位 `GSYS系统`（不再写死 QwenWork）。
