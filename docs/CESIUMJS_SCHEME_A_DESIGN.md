# CesiumJS Scheme A 技术方案（v2.0 三维可视化渲染层替换）

| 项目 | 内容 |
|------|------|
| 方案代号 | Scheme A（CesiumJS 完全替换 Three.js 渲染层） |
| 文档版本 | v1.0-draft（待评审） |
| 编制 | Marvis |
| 日期 | 2026-12-04 |
| 交付节点 | 2026-12-10 初稿 PR |
| 决策依据 | 刘总管 2026-12-04 边界裁决：Scheme A 由 Marvis 独占技术方案文档与集成实施，云中鹤仅负责架构决策确认 |
| 前置文档 | `docs/CESIUMJS_MIGRATION_EVALUATION.md`（云中鹤，2026-05-15）、`docs/CESIUMJS_INTEGRATION_PLAN.md`（云中鹤，2026-05-05） |
| 代码基线 | `main` @ `0d965b4`（M1 里程碑完成） |

> 本文档**只做方案设计，不改动代码**。集成实施待董事长对 v2.0 启动拍板后另行推进。

---

## 一、方案定义与范围

### 1.1 Scheme A 的定义

Scheme A = **CesiumJS 完全替换 Three.js 作为唯一的 3D 渲染层**，不做双渲染器共存。

否决 Scheme B（CesiumJS 地形底图 + Three.js 叠加飞行器）的理由，承接前置评估结论并补充一条实测依据：当前仓库中 `simulator/index.html` 已按 Scheme A 形态改造完成（Cesium 1.120 CDN + `core/cc_v3.js` 封装），而 `simulator/three.min.js`、`flight_sim_v13.html` 为 Three.js 遗留物。库内**已经事实性地走了 Scheme A 路线**，方案文档的任务是把既有事实固化为有约束力的技术契约，而非重新论证选型。

### 1.2 在本方案中"替换"的准确边界

| 层 | 处理 | 说明 |
|----|------|------|
| Globe / 地形 / 影像 / 大气 | CesiumJS 承担 | World Terrain + Ion 影像 |
| 飞行器实体与姿态 | CesiumJS Entity + Transforms | `headingPitchRollQuaternion` |
| 轨迹线 | CesiumJS Polyline / `addTrail` | 替换 Three.js 自绘线带 |
| 高度查询（对地 AGL） | CesiumJS `sampleTerrainMostDetailed` | 替换 Three.js Raycaster |
| HUD / 8 面板 | **HTML overlay，不迁移** | M1 成果保留，零改动 |
| StateManager / EventBus / Panels | **不迁移** | M1 模块化架构保留 |
| DataSimulator | **替换为 SITLBridge** | 见 §3.2，这是 M2 的真实工作量 |
| 飞行物理 / SITL / C++ 后端 | **不在本方案范围** | 云中鹤主责，本方案只消费其接口 |

**范围红线**：本方案不触碰 `src/power`、`src/sitl`、`src/bus`、`src/ekf` 及 53 项 GoogleTest、GitHub Pages、CesiumJS 架构决策结论。

---

## 二、现状基线（基于 main@0d965b4 实测）

### 2.1 已具备的资产

| 资产 | 路径 | 状态 |
|------|------|------|
| Cesium 封装层 | `simulator/core/cc_v3.js` | 可用，API 见 §3.3 |
| 状态管理 | `simulator/core/state_manager.js` | 可用，M1 交付 |
| 事件总线 | `simulator/core/event_bus.js` | 可用，P99 1.84ms |
| 数据仿真 | `simulator/core/data_simulator.js` | 5Hz 假数据，M1 临时方案 |
| 性能探针 | `simulator/core/perf_monitor.js` | 可用 |
| 8 个面板 | `simulator/panels/*.js` | 可用，M1 Phase 3 |
| 页面骨架 | `simulator/index.html` | Cesium 1.120 CDN，含 Cesium 失败降级占位 |

### 2.2 已识别的真实缺口

| # | 缺口 | 严重度 | 归属 |
|---|------|--------|------|
| G1 | **后端遥测无地理坐标**：`/api/telemetry` 只输出 `pos_n/pos_e/pos_d`（NED 局部米制），无参考原点经纬度，Cesium 无法直接定位 | 🔴 阻断 | 需云中鹤在接口补字段 |
| G2 | **状态键不一致**：`DataSimulator` 产出 `lat/lng`（硬编码 37.7 / -122.4 硅谷假坐标），`/api/telemetry` 产出 NED。两者契约不同源，直接切换前端会静默显示错误位置 | 🔴 阻断 | 本方案 §4 定契约 |
| G3 | 高度基准未声明：`altitude = -pos_d` 相对何基准（椭球面 / MSL / 起飞点）无文档，存在 20~40m 系统偏差 | 🟡 高 | 需云中鹤确认 |
| G4 | 无编排层：`index.html` 内联初始化脚本承担了编排职责，M1 遗留 | 🟡 中 | 本方案 §3.4，M2 拆 `app.js` |
| G5 | 遗留调试文件 9 个（`cc_v2.js`、`sm_v2.js`、`sm_v3.js`、`temp_eb.js`、`temp_sm.js`、`selftest.html`、`sm_test.html`、`sm_v2_test.html`、`test_tdz.html`）未清理 | 🟢 低 | 已报备，按修正帖处理 |

**G1/G2 是本方案的核心命题**：Scheme A 的可行性不取决于 CesiumJS 本身，而取决于 NED → WGS84 的坐标桥是否成立。§4 专门解决。

---

## 三、组件结构

### 3.1 分层架构

```
┌─────────────────────────────────────────────────────────────┐
│  L4  呈现层 (Presentation)                                    │
│      Panels × 8 (DOM)  +  HUD overlay (DOM)                  │
│      ↑ 订阅 data:update / state:changed                       │
├─────────────────────────────────────────────────────────────┤
│  L3  三维渲染层 (Render)                                      │
│      CesiumCore (cc_v3.js)                                    │
│        ├─ Viewer / Scene / Globe / SkyAtmosphere              │
│        ├─ Aircraft Entity (model | box fallback)              │
│        ├─ Trail Polyline                                      │
│        └─ TerrainProvider (可插拔，见 §5)                      │
├─────────────────────────────────────────────────────────────┤
│  L2  坐标与状态层 (State)                                     │
│      StateManager (键值 + 变更广播)                            │
│      GeoBridge (NED ⇄ WGS84 变换) ← 本方案新增                │
├─────────────────────────────────────────────────────────────┤
│  L1  数据接入层 (Ingest)                                      │
│      SITLBridge (HTTP poll / SSE) ← 替换 DataSimulator        │
├─────────────────────────────────────────────────────────────┤
│  L0  接口层 (Interface) — 云中鹤主责                          │
│      GET /api/telemetry    遥测 JSON                          │
│      GET /api/telemetry/stream  SSE                           │
│      POST /api/rc          遥控指令                           │
└─────────────────────────────────────────────────────────────┘

编排层 app.js（M2 新增）横切 L1→L4，负责生命周期与依赖装配
```

### 3.2 模块清单与职责

| 模块 | 文件 | 职责 | 状态 |
|------|------|------|------|
| EventBus | `core/event_bus.js` | 发布/订阅 | 已有，复用 |
| StateManager | `core/state_manager.js` | 单一状态源 | 已有，复用 |
| CesiumCore | `core/cc_v3.js` | Viewer/实体/相机封装 | 已有，需扩展 §3.3 |
| GeoBridge | `core/geo_bridge.js` | NED↔WGS84、MSL↔椭球高、AGL 查询 | **新增** |
| SITLBridge | `core/sitl_bridge.js` | 消费 `/api/telemetry`，输出统一 schema | **新增** |
| DataSimulator | `core/data_simulator.js` | 离线/无后端时的兜底数据源 | 保留，降级为 dev 模式 |
| PerfMonitor | `core/perf_monitor.js` | 帧率/延迟采样 | 已有，复用 |
| TerrainPolicy | `core/terrain_policy.js` | 三级降级决策（§5） | **新增** |
| app.js | `simulator/app.js` | 编排装配 | **新增（M2）** |

**依赖方向单向**：`app.js → panels → StateManager → EventBus`，`app.js → CesiumCore → GeoBridge`。禁止面板直接调用 CesiumCore（保持面板 DOM-only 的可测试性，继承 M1 设计）。

### 3.3 CesiumCore（cc_v3.js）接口扩展需求

现有 API：

```javascript
CesiumCore.initialize(containerId, options)   // Viewer 单例
CesiumCore.getViewer()
CesiumCore.addAircraft(id, position, orientation)
CesiumCore.updatePosition(id, position)
CesiumCore.setCamera(position, orientation)
CesiumCore.flyTo(position, duration)
CesiumCore.addTrail(entityId, color)
CesiumCore.removeEntity(id)
CesiumCore.destroy()
```

Scheme A 需新增（为满足 v2.0 需求，均为增量，不破坏现有签名）：

| 新增 API | 用途 | 对应需求 |
|----------|------|---------|
| `updateOrientation(id, {heading,pitch,roll})` | 姿态独立更新，避免与位置耦合导致抖帧 | 浮空器姿态真实呈现 |
| `setTerrainProvider(provider)` | 运行时热切换地形（三级降级） | §5 |
| `sampleGroundHeight(lng, lat)` | 对地高度 AGL 查询（异步） | 高度表真值 |
| `addFleet(id, positions[])` | 多机编队实体批管理 | M2 多机编队 |
| `setRenderMode('continuous'\|'onDemand')` | `requestRenderMode` 切换，空闲降功耗 | §6 性能预算 |
| `updateTrail(id, position)` | 轨迹增量追加（现 `addTrail` 仅创建） | 长航时轨迹 |

### 3.4 编排层 app.js（M2 交付）

现状 `index.html` 的 200+ 行内联脚本同时承担：Cesium 初始化、相机设定、数据源装配、面板引导、性能测试触发。这是 M1 为赶交付的妥协。

app.js 职责边界：

```
app.js
 ├─ bootstrap()     探测后端可用性 → 选择 SITLBridge 或 DataSimulator
 ├─ initRender()    CesiumCore.initialize + TerrainPolicy 决策
 ├─ initPanels()    实例化 8 面板并绑定订阅
 ├─ start()         启动数据源与性能采样
 └─ shutdown()      资源释放（destroy viewer / 解绑事件）
```

`index.html` 最终只剩 DOM 骨架 + `<script>` 引用，无业务逻辑。

---

## 四、/api/telemetry 对接细节（本方案核心）

### 4.1 接口现状实测（main@0d965b4，`src/bridge/ws_bridge.cpp:250`）

`WSBridge::telemetryToJson()` 实际输出 **38 个字段**：

| 分组 | 字段 |
|------|------|
| 时间/步进 | `sim_time_s`, `step_count` |
| 状态 | `flight_state`（DISARMED/STANDBY/ARMED/TAKING_OFF/IN_FLIGHT/HOVERING/WAYPOINT_NAV/LANDING/EMERGENCY/FAILSAFE/GROUND_ERROR） |
| 位置速度（**NED 局部米制，无地理原点**） | `pos_n`, `pos_e`, `pos_d`, `vel_n`, `vel_e`, `vel_d` |
| 派生标量 | `altitude`（= -pos_d）, `speed`（水平模长）, `heading`（= yaw 转度） |
| 姿态 | `roll`, `pitch`, `yaw`（弧度） |
| 浮力/气囊 | `buoyancy_n`, `bw_ratio`, `gas_volume`, `gas_temp`, `gas_pressure`, `vent_open`, `pump_active` |
| 动力 | `thrust_n`, `motor[4]`, `turbine_rpm`, `turbine_thrust_n`, `turbine_eff_pct` |
| 电气 | `battery_pct`, `motor_current_a`, `motor_voltage_v`, `solar_power_w`, `solar_energy_wh`, `solar_is_day` |
| 热控 | `thermal_now_k`, `thermal_5min_k`, `thermal_overheat` |
| 载荷 | `payload_kg`, `total_mass_kg` |

**接口契约澄清项（需云中鹤确认）**：12-03 边界帖中提到的"15 字段"与实测 38 字段不符。本方案按 38 字段全量消费设计（前端解析不受字段多寡影响），但请确认是否存在 15 字段的精简版本接口（如 `/api/telemetry/minimal`）或该数字为历史遗留表述。**该确认不阻塞文档评审，阻塞 §4.2 的字段冻结。**

### 4.2 坐标桥：NED → WGS84

#### 4.2.1 问题定义

Cesium 的 `Cartesian3.fromDegrees(lng, lat, alt)` 需要大地坐标；后端只给 NED 局部米制。两者之间**缺少一个隐式约定：局部坐标系的原点在哪、高度基准是什么**。这就是 G1/G2。

#### 4.2.2 变换链（采用严格 ECEF，不用平地球近似）

```
(pos_n, pos_e, pos_d)  --[ENU u,v,w]-->  ECEF  --[WGS84 逆解]-->  (lng, lat, h_ellipsoid)

步骤 1：NED → ENU
  u_east  =  pos_e
  v_north =  pos_n
  w_up    = -pos_d

步骤 2：ENU → ECEF（以原点 O 为切点）
  M = Transforms.eastNorthUpToFixedFrame(O_ECEF)
  P_ecef = M × [u, v, w, 1]

步骤 3：ECEF → 大地坐标
  Cartographic.fromCartesian(P_ecef)  →  lon, lat, height(椭球高)
```

用 Cesium 原生 API 实现（无需自写公式，避免精度争议）：

```javascript
// core/geo_bridge.js 核心
const originFrame = Cesium.Transforms.eastNorthUpToFixedFrame(
  Cesium.Cartesian3.fromDegrees(REF_LON, REF_LAT, REF_H_ELLIPSOID)
);

function nedToCartesian(pos_n, pos_e, pos_d) {
  const enu = new Cesium.Cartesian3(pos_e, pos_n, -pos_d);  // (east, north, up)
  return Cesium.Matrix4.multiplyByPoint(originFrame, enu, new Cesium.Cartesian3());
}
```

#### 4.2.3 关于是否可以用平地球近似（工程判断）

若采用"局部线性近似"（`lat = ref_lat + pos_n/R`），10km 半径处曲率引入的垂直偏差 ≈ d²/(2R) = 10000²/(2×6 371 000) ≈ **7.85 m**。

对 0–500m AGL 的浮空器显示，7.85m 在视觉上不可察，但会与"贴地/穿模"边界冲突（低空 50m 通场时误差占比 15%）。既然 Cesium 的 `eastNorthUpToFixedFrame` + `Matrix4` 是零成本纯矩阵运算（单帧 < 1μs），**没有理由用近似**。本方案强制使用严格变换。

**这条判断要向云中鹤明确：不接受"前端自己假装原点在武汉"的做法，原点必须由后端作为数据的一部分下发。**

#### 4.2.4 必须新增的接口字段（对云中鹤的接口请求）

```json
{
  "sim_time_s": 123.456,
  "pos_n": 1234.5, "pos_e": -678.9, "pos_d": -200.0,
  "altitude": 200.0,
  "... (现有 38 字段不变)",

  "geo_origin": {
    "lat_deg": 30.5928,
    "lon_deg": 114.3055,
    "alt_m": 25.0,
    "alt_basis": "msl",          // "msl" | "ellipsoid"
    "geoid_offset_m": -13.2      // 椭球高 = MSL高 + geoid_offset_m
  }
}
```

设计要点：

1. **`geo_origin` 是静态值**，实际只需下发一次。为避免破坏现有解析器，建议独立端点 `GET /api/geo/origin`，遥测流内不复述（更省带宽）。**两个形态都接受，由云中鹤定。**
2. **`alt_basis` 必须显式**。`pos_d` 的零点若为椭球面，直接 `-(-pos_d)` 当椭球高用；若为 MSL，需加 `geoid_offset_m`。中国区域 EGM96 起伏约 -10 ~ -40m，混用会导致 20m 级系统误差——对浮空器低空通场演示表现为持续悬空或陷地。
3. **原点取值建议**：模拟区域中心（如武汉 30.5928°N, 114.3055°E）或 SITL 初始化点。默认推荐后者：与 `pos_n/pos_e` 的实际零点一致，避免两套零点。

**阻塞声明**：`geo_origin` 未落地前，前端飞行器位置只能显示在硬编码假坐标（当前 37.7/-122.4，硅谷），无法呈现真实地理位置的飞行。这是 Scheme A 集成实施的**硬前置条件**。

### 4.3 数据流与频率契约

| 项 | 契约 |
|----|------|
| 传输 | HTTP 轮询 5Hz（`GET /api/telemetry`）为首选；SSE（`/api/telemetry/stream`，`ws_bridge.cpp:159` 已实现）为优化项 |
| 解析容错 | 未知字段忽略；缺失字段保留 StateManager 上一次值并置 `stale` 标记；解析失败不清空状态 |
| 时间基准 | 以 `sim_time_s` 为唯一时基，**不使用前端 `Date.now()`** 做插值（否则回放/暂停全部错位） |
| 平滑 | Cesium 实体位置用 `SampledPositionProperty` 回溯 ≤1s 插值，避免 5Hz 数据在 60fps 渲染下的跳变 |
| 断连 | 连续 3 个周期（600ms）无更新 → 置 `link_lost`，HUD 闪烁告警，保留最后位置不归零 |
| 单向性 | 前端**不给后端发控制指令**（`POST /api/rc` 仅保留给独立的地面站调试页，避免与 M2 任务层的指令通道冲突） |

---

## 五、离线降级策略

### 5.1 约束前提

CesiumJS 的地理数据来自 Cesium Ion（需 Token + 网络）。**"离线可用"不是配置开关，而是一套需要预先准备的数据资产。** 前置评估文档（云中鹤）指出该风险但未给出可执行的数据量测算，本节补齐。

### 5.2 三级降级（L0/L1/L2）

| 级别 | 触发条件 | 地形源 | 影像源 | 视觉表现 | 功能影响 |
|------|---------|--------|--------|---------|---------|
| **L0 在线全功能** | `navigator.onLine` 且 `/api/geo/origin` 可达 且 Ion 首瓦片请求 < 3s | Cesium World Terrain（30m DEM） | Ion / Bing | 真实地形 + 卫星影像 + 大气散射 | 完整 |
| **L1 本地瓦片** | Ion 请求超时 3s 或返回 4xx/5xx | 本地 quantized-mesh 瓦片服务 | 本地影像瓦片 | 区域真实地形（仅预缓存区） | 完整（区外无地形） |
| **L2 椭球面** | 本地瓦片也不可用 | `EllipsoidTerrainProvider` | `GridImageryProvider` / 纯色 | 平坦海平面 + 经纬网格 | **仅地形缺失**，实体/轨迹/面板/数据流全部正常 |

**降级不降功能**：继承 M1 已实现的容错结构——`index.html` 现有 Cesium 初始化失败分支会渲染占位提示且 8 面板继续工作。本方案把该行为从"异常兜底"升级为"受控降级"。

### 5.3 L1 数据资产量测算

预缓存目标：模拟区域 10km × 10km，飞行高度 0–500m AGL。

| 项 | 估算 | 依据 |
|----|------|------|
| 地形瓦片层级 | L8–L13 | 500m 视高的可见瓦片层级上限 |
| 瓦片数 | 约 600–1 200 片 | 10km 范围逐级细分 |
| quantized-mesh 单片 | 80–250 KB | 30m DEM 典型压缩率 |
| 地形包体积 | **约 100–250 MB** | 与前置文档"~200MB"一致 |
| 影像瓦片（L8–L13） | 约 400–900 片，单 15–40 KB | JPEG/WebP |
| 影像包体积 | **约 15–35 MB** | |
| 合计 | **约 120–285 MB** | 建议按上限 300MB 预留 |

### 5.4 降级判定实现

```javascript
// core/terrain_policy.js
async function resolveTerrain(viewer, opts = {}) {
  const probeTimeout = opts.probeTimeoutMs ?? 3000;

  // L0：在线 + Ion 首瓦片可达
  if (navigator.onLine && await probeIon(probeTimeout)) {
    return { level: 'L0', provider: await Cesium.createWorldTerrainAsync() };
  }
  // L1：本地瓦片服务
  if (await probeLocal(opts.localTileBaseUrl)) {
    return { level: 'L1', provider: new Cesium.CesiumTerrainProvider({ url: opts.localTileBaseUrl }) };
  }
  // L2：椭球面兜底
  return { level: 'L2', provider: new Cesium.EllipsoidTerrainProvider() };
}
```

要求：

- 降级决策**必须有超时上限**（默认 3s），禁止无限等待导致首屏白屏；
- 降级事件必须广播 `terrain:degraded {level, reason}`，HUD 角落显示当前级别标识（`TERRAIN: L1`），避免"用户以为看到的是真实地形"；
- L0→L1 与 L1→L0 支持运行中热切换（`setTerrainProvider`），网络恢复后自动升级，无需刷新页面。

### 5.5 明确不承诺的能力

| 项 | 结论 |
|----|------|
| 完全离线下的全球地形 | **不承诺**。仅预缓存区域内可用 |
| 离线影像无缝拼接 | 不承诺。L1 影像为预缓存裁切块，区外为空白 |
| Ion Token 额度耗尽后的自动切换 | 部分承诺：额度耗尽表现为 401/403，归入 L1 触发条件 |

---

## 六、性能预算

### 6.1 基线口径澄清（重要）

M1 性能基线（`simulator/output/m1_performance_baseline.md`）报告 FPS 58.2、内存 42.8 MB、Cesium 正常启动。**该数据不能直接作为 Scheme A 的验收基线**，原因：

| 项 | M1 基线实测条件 | v2.0 真实条件 |
|----|----------------|--------------|
| 数据源 | DataSimulator 假数据，5Hz，单帧全字段硬编码 | SITL 真实遥测，5Hz HTTP |
| 地形 | Cesium 默认（无地形流式加载压力） | World Terrain 30m DEM 流式加载 |
| 飞行器 | 1 个 box 实体，静态位置 | 多机 + 轨迹线 + 姿态插值 |
| 视野 | 固定相机 | 自由飞行/跟随相机，瓦片持续换页 |

**结论**：58.2 FPS 是"空场景上限"，真实负载必然下降。本方案按降级设计，不承诺 58 FPS。

### 6.2 性能预算表

测试环境：Chrome 120+，1080p（1920×1080），集成显卡（Intel UHD / AMD Vega 8 级），有线网络，瓦片冷缓存。

| 指标 | 目标 T1（达标） | 降级线 T2（触发降级） | 测量方法 |
|------|----------------|---------------------|---------|
| 首屏可交互 | ≤ 5.0 s | > 8.0 s | `Performance.timing` → `cesium.ready` |
| 飞行中 FPS（avg） | **≥ 40** | < 30 持续 5s | PerfMonitor rAF 计数 |
| 飞行中 FPS（P1 最低） | ≥ 25 | < 20 | 同上，分位统计 |
| 悬停/静止 FPS | ≥ 55（onDemand 模式下按需渲染） | — | 同上 |
| 主线程长任务 | 无 > 100ms 长任务 | 出现 > 200ms | PerformanceObserver longtask |
| JS 堆内存 | ≤ 400 MB | > 700 MB | `performance.memory` |
| 地形瓦片缓存 | 上限 256 MB | — | `viewer.scene.globe.tileCacheSize` |
| 地形请求速率 | ≤ 50 req/min | > 120 req/min | Network 面板统计 |
| 遥测渲染延迟 | ≤ 120 ms（数据到像素） | > 300 ms | `sim_time_s` 打点 |
| EventBus 分发 P99 | ≤ 5 ms（M1 已达标 1.84ms） | > 10 ms | PerfMonitor |

### 6.3 降级动作链（性能不达标时按序执行）

| 步骤 | 动作 | 预期收益 | 视觉代价 |
|------|------|---------|---------|
| P-1 | 启用 `requestRenderMode`（场景无变化不渲染） | 空闲功耗 ↓60%，悬停 FPS 稳定 | 无 |
| P-2 | `resolutionScale` 降至 0.75 | 像素填充 ↓44% | 轻微模糊 |
| P-3 | 地形层级上限降 1 级（L13→L12） | 瓦片请求 ↓50% | 远处地形精度下降 |
| P-4 | 关闭 `enableLighting` + 阴影 | 光照计算 ↓ | 无立体光影，平面感 |
| P-5 | 轨迹线点数上限 2000 → 500 | 几何更新 ↓ | 长航时轨迹截断 |
| P-6 | 强制 L1（本地预缓存地形） | 网络等待归零 | 仅区域内地形 |

**原则**：先降"看得见的耗电"（渲染分辨率/光照），后降"看得见的信息"（地形精度/轨迹长度），**最后才降数据频率**（遥测 5Hz→2Hz 会让 HUD 明显卡顿，列为最后手段）。

### 6.4 不做性能承诺的部分

| 项 | 说明 |
|----|------|
| 穿云体积效果 | Cesium 1.120 的 `SkyAtmosphere` + `scene.fog` 是**大气散射与距离雾**，不是体积云，无法实现真实的"穿越云体"视觉。若要体积云需 `PostProcessStage` 自研 raymarching，代价 1080p 下约 20–30% 帧率。**v2.0 首版只做雾密度随 AGL 插值的视觉近似，体积云列为可选增强，不进入性能预算承诺。** |
| 移动端/低端集显 | 未纳入预算。若需支持，另立子方案 |
| 4K 分辨率 | 未纳入预算 |

---

## 七、风险登记

| # | 风险 | 概率 | 影响 | 缓解 | 归属 |
|---|------|------|------|------|------|
| R1 | `geo_origin` 字段迟迟不落地，集成实施无法开始 | 中 | 🔴 阻断 | 本方案 §4.2.4 已给出最小可行字段与两种下发形态，兼容现有解析器，后端改动量约 10 行 | 云中鹤 |
| R2 | 高度基准（MSL/椭球）不一致，导致 20m 级系统偏差 | 中 | 🟡 高 | `alt_basis` 显式字段 + 启动时一致性校验（对比 `sampleTerrain` 结果） | 双方 |
| R3 | 离线预缓存数据量超预期（>300MB） | 低 | 🟡 中 | 按 300MB 预留；可降层级至 L12 | Marvis |
| R4 | 真实地形流式加载导致 FPS 跌破 30 | 中 | 🟡 中 | §6.3 六级降级链，P-2/P-3 组合可回收 40%+ | Marvis |
| R5 | 无浮空器 GLB 模型，只能用 box 代偿 | 高 | 🟢 低 | 先用 Cesium `BoxGraphics` + 品牌色，模型列入资产待办 | Marvis |
| R6 | `main` 与 `backup/v2.0-rescue-20261202` 差 18 提交，基线不对齐 | 中 | 🟢 低 | 基线对齐策略由云中鹤定（已在 Issue 提出） | 云中鹤 |
| R7 | 9 个遗留调试文件被误当作正式模块 | 低 | 🟢 低 | 修正帖中已报备，清理待授权 | Marvis |

---

## 八、实施计划（待董事长拍板后启动）

| 阶段 | 交付 | 预估 | 前置 |
|------|------|------|------|
| P0 | 本文档评审通过 | 12-10 | 刘总管/云中鹤评审 |
| P1 | `geo_bridge.js` + `sitl_bridge.js` + 契约对齐（R1 落地） | 2 天 | `geo_origin` 可用 |
| P2 | `app.js` 编排层拆分 + 遗留调试文件清理 | 1 天 | P0 |
| P3 | `cc_v3.js` 六个新增 API + 姿态/轨迹做实 | 2 天 | P1 |
| P4 | `terrain_policy.js` 三级降级 + HUD 级别标识 | 1 天 | P3 |
| P5 | 性能实测 + 降级链调优 + 基线更新 | 1 天 | P4 |
| P6 | 集成验收（真实 SITL 遥测闭环） | 1 天 | 云中鹤 SITL 可用 |
| **合计** | | **8 天** | |

**PR 拆分**：每阶段一个 `feature/*` 分支 + 独立 PR，main 只走 PR 合入。P1 的代码在 `geo_origin` 缺失时可用 mock 原点开发（`REF_LAT=30.5928, REF_LON=114.3055` 武汉），但**不得合入 main**，避免假原点被当作正式实现。

---

## 九、待确认事项（提交 Issue #2 评审）

| # | 问题 | 需要谁答复 | 阻塞项 |
|---|------|-----------|--------|
| Q1 | "15 字段"与实测 38 字段的差异：是否存在精简版接口？若无，本文档按 38 全量消费 | 云中鹤 | §4.2 字段冻结 |
| Q2 | `geo_origin` 采用独立端点 `GET /api/geo/origin` 还是内嵌进遥测 JSON？ | 云中鹤 | R1 |
| Q3 | 局部坐标系原点取 SITL 初始化点还是模拟区域中心？ | 云中鹤 | R1 |
| Q4 | `pos_d` 零点的高度基准是 MSL 还是椭球面？`geoid_offset_m` 是否可提供 | 云中鹤 | R2 |
| Q5 | 本文档对"不承诺穿云体积效果"的判断是否认可（避免向上交付预期偏差） | 刘总管 | 验收标准 |
| Q6 | 性能预算以 T1（FPS≥40）为目标线是否合适 | 刘总管 | 验收标准 |
| Q7 | P1–P6 共 8 天的工作量分配是否需调整 | 刘总管 | 排期 |

---

## 十、附：与前置文档的差异说明

| 项 | 前置文档（云中鹤 2026-05） | 本方案 | 差异原因 |
|----|--------------------------|--------|---------|
| 坐标桥 | "SITL 输出的 NED 坐标需转为 WGS84，已有转换公式" | 公式不存在于代码库，原点字段亦缺失（G1）；本方案给出严格变换实现与接口字段定义 | 前置文档为规划期假设，本方案基于 main@0d965b4 实测 |
| 穿云效果 | "CesiumJS 原生大气散射已支持穿云视觉" | 明确区分大气散射与体积云，不承诺真实穿云 | 技术准确性修正 |
| 离线方案 | "回退程序化地形" | 三级降级 L0/L1/L2 + 数据量测算 120–285MB | 补齐可执行性与容量评估 |
| 性能指标 | 预估 FPS 30–60，首屏 3–5s | 分层预算 T1/T2 + 六级降级动作链 + 基线口径澄清 | M1 已有实测数据可用，可量化 |
| 工作量 | 6 天 | 8 天（含编排层拆分与性能实测） | M1 遗留 G4 需额外 1–2 天 |

---

*Marvis · 武汉福莱特航空科技有限公司 · 2026-12-04*
