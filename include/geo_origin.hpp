#pragma once
/**
 * @file geo_origin.hpp
 * @brief 地理原点 —— NED 局部米制坐标 ↔ WGS84 大地坐标的坐标桥
 * @company 武汉福莱特航空科技有限公司
 * @version 1.0.0
 *
 * 背景（Issue: Marvis Scheme A / 12-04 边界裁决）：
 *   /api/telemetry 只输出 NED 局部米制坐标 (pos_n/pos_e/pos_d)。
 *   CesiumJS 前端缺少地理原点，无法把飞行器定位到真实地球表面，
 *   此前只能用硬编码假坐标 (37.7/-122.4 硅谷)。
 *
 * 设计原则（批判性继承）：
 *   1. 独立端点 GET /api/geo/origin 下发静态原点，避免 20Hz 遥测每帧携带静态数据。
 *   2. 原点取 SITL 初始化点 —— 与 pos_n/pos_e 的实际零点一致，避免两套零点错位。
 *   3. 高度基准显式声明 alt_basis("msl"|"ellipsoid") + geoid_offset_m，
 *      消除 EGM96 起伏(-10~-40m)导致的 20m 级系统偏差。
 *   4. 不在代码中硬编码真实中国坐标 —— 默认值与前端 mock 对齐(硅谷)，
 *      生产部署时由 Config 注入真实原点。参见仓库历史提交 5da43d5/418c954。
 *
 * 本文件为 header-only，零外部依赖，便于独立单元测试。
 */

#include <cstdio>
#include <string>

namespace FlyteOS::Bridge {

/// 地理原点配置（静态，会话期间不变）
struct GeoOrigin {
    /// WGS84 纬度 (deg)
    double lat_deg = 37.7749;
    /// WGS84 经度 (deg)
    double lon_deg = -122.4194;
    /// 原点海拔高度 (m)，基准由 alt_basis 指定
    double alt_m = 0.0;
    /// 高度基准: "msl" (平均海平面) 或 "ellipsoid" (WGS84 椭球面)
    std::string alt_basis = "msl";
    /// 大地水准面起伏 (m): 椭球高 = MSL高 + geoid_offset_m
    /// 中国区域约 -10~-40m；示例武汉 -13.2m
    double geoid_offset_m = 0.0;
};

/**
 * @brief 序列化为 Cesium 前端可直接消费的 JSON
 *
 * 输出形态（与 Marvis Scheme A 文档 §接口契约一致）：
 * {
 *   "geo_origin": {
 *     "lat_deg": 37.774900,
 *     "lon_deg": -122.419400,
 *     "alt_m": 0.00,
 *     "alt_basis": "msl",
 *     "geoid_offset_m": 0.00
 *   }
 * }
 */
inline std::string geoOriginToJson(const GeoOrigin& origin) {
    // 防止非法 alt_basis 污染契约：非 "ellipsoid" 一律归一化为 "msl"
    const char* basis = (origin.alt_basis == "ellipsoid") ? "ellipsoid" : "msl";

    char buf[256];
    std::snprintf(buf, sizeof(buf),
        "{\"geo_origin\":{"
        "\"lat_deg\":%.6f,"
        "\"lon_deg\":%.6f,"
        "\"alt_m\":%.2f,"
        "\"alt_basis\":\"%s\","
        "\"geoid_offset_m\":%.2f"
        "}}",
        origin.lat_deg,
        origin.lon_deg,
        origin.alt_m,
        basis,
        origin.geoid_offset_m
    );
    return std::string(buf);
}

} // namespace FlyteOS::Bridge
