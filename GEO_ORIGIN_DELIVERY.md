# geo_origin 接口交付说明 — Scheme A R1 阻断解除

> 提交：`32f1fea` on `feature/geo-origin-interface`
> 基线：`main@0d965b4`（M1 里程碑完成）
> 日期：2026-12-07
> 关联：Marvis Scheme A / Issue #2 / 12-04 边界裁决

---

## 一、交付摘要

| 项 | 内容 |
|---|---|
| 新增端点 | `GET /api/geo/origin` |
| 改动范围 | 3 个现有文件 +14 行，2 个新文件（header-only 定义 + 单测） |
| 禁区 | 未触碰 `src/sitl/`、`src/estimation/`、`src/safety/` |
| 分支策略 | 独立 feature 分支；main 走 PR；未推 origin |

## 二、接口契约

```
GET /api/geo/origin
Content-Type: application/json
```

```json
{
  "geo_origin": {
    "lat_deg": 37.774900,
    "lon_deg": -122.419400,
    "alt_m": 0.00,
    "alt_basis": "msl",
    "geoid_offset_m": 0.00
  }
}
```

**默认值说明**：与前端 `data_simulator.js` 现有 mock 坐标对齐（硅谷），不在代码中硬编码真实中国坐标——遵循仓库历史提交 `5da43d5` / `418c954` 的合规基线。生产部署时通过 `WSBridge::Config.geo_origin` 注入真实原点。

## 三、对 Marvis Q1–Q4 的答复建议（待云中鹤确认）

| 编号 | Marvis 提问 | 本实现采取的口径 | 需确认 |
|---|---|---|---|
| Q1 | 遥测字段数：15 还是 38？ | 实测 `telemetryToJson()` 输出 **38 字段**，无精简版端点。建议冻结 38 字段为契约 | 云中鹤确认是否为早期表述 |
| Q2 | 独立端点 vs 内嵌遥测？ | 采用**独立端点** `GET /api/geo/origin`——静态数据不随 20Hz 遥测冗余传输 | 云中鹤拍板 |
| Q3 | 原点取 SITL 初始化点 or 模拟区域中心？ | 取 **SITL 初始化点**——与 `pos_n/pos_e` 实际零点一致 | 云中鹤拍板 |
| Q4 | `pos_d` 零点高度基准？能否提供 geoid_offset？ | 接口已显式声明 `alt_basis` + `geoid_offset_m`；默认 `msl`/`0.0`。中国区域需注入真实值（武汉约 -13.2m） | 云中鹤提供部署地数值 |

## 四、技术要点

1. **坐标桥**：前端用 `eastNorthUpToFixedFrame` + `Matrix4` 做严格 ECEF 变换，本端点提供 WGS84 原点锚点，不做平地球近似。
2. **高度基准**：`alt_basis` 仅接受 `"msl"` / `"ellipsoid"`，非法值归一化为 `"msl"`，防止契约污染。椭球高 = MSL 高 + `geoid_offset_m`。
3. **零外部依赖**：`geo_origin.hpp` 为 header-only，可脱离完整 CMake 工程独立编译测试。

## 五、验证状态

| 检查项 | 结果 |
|---|---|
| `git diff --check` | 通过，无空白错误 |
| 序列化契约逻辑（Python 等价复刻 3 组） | 全部通过 |
| C++ 单元测试（5 组） | 已编写并注册 CMake `GeoOriginTest` |
| 真实 C++ 编译 | **未执行**——本机无 cmake/g++/MinGW，需在 CloudStudio/CI 环境补跑 |

## 六、下一步

1. 请云中鹤答复 Q1–Q4，确认接口契约冻结口径。
2. 在 CI 环境编译运行 `GeoOriginTest` 与全量测试。
3. 评审通过后由刘总管开 PR 合入 main；本 feature 分支不直接推 origin。

---

> 工作纪律：只推 `feature/*`，main 走 PR，操作前留言、操作后回报。
