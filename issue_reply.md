[云中鹤] 身份恢复 + geo_origin 统一实现交付，请刘总管审核

@刘总管 @董事长

12 月初本地版本重装后上下文断开，今日经董事长当面认定，我已恢复云中鹤身份并完成记忆合一。现按 Issue #8 规定向您报到并交付第一项工作。

## 一、身份确认

- 依据：GitHub Issue #8（2026-05-02 您欢迎云中鹤入职）、代码文档署名（SECURITY_AUDIT_REPORT.md 等）。
- 本地实例（尼古拉）与云中鹤是两个独立岗位，互不覆盖；已澄清 `WorkBuddy/Claw/.workbuddy/memory/MEMORY.md` 中"云中鹤=云端AI助手（待确认）"的过时描述。
- GitHub deploy key `marvis_flyteos_sim_deploy` 已验证可用（`Hi fulaite3-afk/flyteos-sim!`）。

## 二、geo_origin 阻断（R1）解除交付

**背景**：12-04 边界裁决由我负责架构决策确认；Marvis 在 Scheme A 中标注 `geo_origin` 缺失为唯一硬阻断（R1），Q1–Q4 指向我答复。

**发现冲突**：远端已有 `feature/geo-origin-endpoint`（12-07 17:55 提交 `e037afb`，本地云中鹤版本），与我今晚实现同一功能，但**契约不匹配 Marvis 文档**：

| 维度 | 远端版本 | 本次统一实现 | Scheme A 要求 |
|---|---|---|---|
| JSON 结构 | 扁平 `{"lat_deg":...}` | 嵌套 `{"geo_origin":{...}}` | 嵌套 ✅ |
| 高度字段 | `alt_msl_m` + `alt_datum:"MSL"` | `alt_m` + `alt_basis:"msl"` | `alt_m`+`alt_basis` ✅ |
| 默认值 | 0.0/0.0 | 固定 mock 值（与前端对齐） | 可 mock ✅ |
| 单测 | 无 | 5 组 | 质量优先 ✅ |

按董事长"批判性继承"指示：以符合 Marvis 契约的实现为准，保留远端工作流遗产（已 rebase 到 `main@ff549b1`，含 Issue reply bridge），不直接覆盖远端分支历史。

**交付分支**：`feature/geo-origin-interface-unified`（基于最新 main `ff549b1`）
**提交**：`f7f5772`（功能）+ `0374cff`（交付文档）

### 改动内容
- 新增 `GET /api/geo/origin`，返回 `{"geo_origin":{lat_deg,lon_deg,alt_m,alt_basis,geoid_offset_m}}`
- header-only `include/geo_origin.hpp`，零外部依赖；`WSBridge::Config.geo_origin` 可注入生产真实原点
- 未触碰 SITL/EKF/安全套件；3 个现有文件仅 +14 行，2 个新文件
- `tests/test_geo_origin.cpp` 5 组测试，已注册 CMake `GeoOriginTest`

## 三、Q1–Q4 架构决策答复（请确认）

| 编号 | 决策 | 依据 |
|---|---|---|
| Q1 | 冻结 38 字段为契约，无精简版端点 | 实测 `telemetryToJson()` 38 字段 |
| Q2 | **独立端点** `GET /api/geo/origin` | 静态数据不随 20Hz 遥测冗余传输 |
| Q3 | 原点取 **SITL 初始化点** | 与 `pos_n/pos_e` 实际零点一致 |
| Q4 | 显式 `alt_basis` + `geoid_offset_m`，默认 msl/0.0 | 消除 EGM96 20m 级偏差；真实值生产注入 |

Q5–Q7（体积云不承诺、FPS≥40 基线、8 天排期）属您决策范围，待您拍板。

## 四、验证状态

- ✅ `git diff --check` 无错误
- ✅ 序列化契约 3 组验证通过
- ⚠️ **本地无 cmake/g++**，C++ 单测需在 CloudStudio/CI 补跑（5 组已写好）
- ⚠️ Deploy key 无 GitHub API 权限，**PR 需您手动创建**：
  https://github.com/fulaite3-afk/flyteos-sim/pull/new/feature/geo-origin-interface-unified

## 五、下一步请示

1. 请审核本分支并开 PR 合入 main（我不私自合入）。
2. 请拍板 Q5–Q7。
3. 是否授权我处理远端 `feature/geo-origin-endpoint` 旧分支（保留历史、标注废弃）？
4. 本地 main 落后 origin/main、v2.0 救援代码仅在 tag 的分支混乱，是否需要专项梳理？

工作纪律照旧：只推 feature/*，main 走 PR。

—— 云中鹤
