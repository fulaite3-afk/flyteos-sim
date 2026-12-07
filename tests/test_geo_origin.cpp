/**
 * @file test_geo_origin.cpp
 * @brief 地理原点端点单元测试（Issue: Marvis Scheme A R1 阻断项）
 *        覆盖: 默认值契约 / 字段完整性 / 自定义原点 / 高度基准归一化 / JSON 合法性
 *
 * 编译方式（header-only，零外部依赖，可脱离完整 CMake 工程独立验证）：
 *   g++ -std=c++17 -Iinclude tests/test_geo_origin.cpp -o test_geo_origin && ./test_geo_origin
 */
#include "../include/geo_origin.hpp"
#include <cstdio>
#include <cmath>
#include <string>
#include <vector>

using namespace FlyteOS::Bridge;

// ─── 简易测试框架（与 test_flight_control.cpp 风格一致）─────────────
static int g_pass = 0, g_fail = 0;
static std::vector<std::string> g_failures;

#define TEST(name) void name(); static struct name##_reg { name##_reg() { name(); } } name##_inst;
#define ASSERT(cond, msg) do { if (!(cond)) { g_fail++; g_failures.push_back(msg); printf("  [FAIL] %s\n", msg); } else { g_pass++; printf("  [ OK ] %s\n", msg); } } while(0)
#define ASSERT_NEAR(a, b, eps, msg) do { if (fabs((a)-(b)) > (eps)) { g_fail++; g_failures.push_back(msg); printf("  [FAIL] %s (got %.6f, expected %.6f)\n", msg, (double)(a), (double)(b)); } else { g_pass++; printf("  [ OK ] %s\n", msg); } } while(0)

static bool has(const std::string& s, const std::string& sub) {
    return s.find(sub) != std::string::npos;
}

// ═══════════════════════════════════════════════════════════════════
//  默认值测试
// ═══════════════════════════════════════════════════════════════════

TEST(test_default_origin_values) {
    printf("\n[GeoOrigin] 默认值测试\n");
    GeoOrigin o;
    ASSERT_NEAR(o.lat_deg, 37.7749, 1e-9, "默认纬度 = 37.7749 (前端 mock 对齐)");
    ASSERT_NEAR(o.lon_deg, -122.4194, 1e-9, "默认经度 = -122.4194 (前端 mock 对齐)");
    ASSERT_NEAR(o.alt_m, 0.0, 1e-9, "默认高度 = 0.0");
    ASSERT(o.alt_basis == "msl", "默认高度基准 = msl");
    ASSERT_NEAR(o.geoid_offset_m, 0.0, 1e-9, "默认大地水准面起伏 = 0.0");
}

// ═══════════════════════════════════════════════════════════════════
//  JSON 契约测试
// ═══════════════════════════════════════════════════════════════════

TEST(test_json_contract_fields) {
    printf("\n[GeoOrigin] JSON 契约字段完整性\n");
    std::string j = geoOriginToJson(GeoOrigin{});
    ASSERT(has(j, "\"geo_origin\""), "包含 geo_origin 顶层对象");
    ASSERT(has(j, "\"lat_deg\""), "包含 lat_deg");
    ASSERT(has(j, "\"lon_deg\""), "包含 lon_deg");
    ASSERT(has(j, "\"alt_m\""), "包含 alt_m");
    ASSERT(has(j, "\"alt_basis\""), "包含 alt_basis");
    ASSERT(has(j, "\"geoid_offset_m\""), "包含 geoid_offset_m");
    ASSERT(has(j, "\"msl\""), "默认 alt_basis 输出 msl");
}

TEST(test_json_well_formed) {
    printf("\n[GeoOrigin] JSON 合法性（括号配对）\n");
    std::string j = geoOriginToJson(GeoOrigin{});
    int open = 0, close = 0;
    for (char c : j) {
        if (c == '{') open++;
        if (c == '}') close++;
    }
    ASSERT(open == 2, "恰好 2 个左花括号");
    ASSERT(close == 2, "恰好 2 个右花括号");
    ASSERT(open == close, "花括号配对");
    ASSERT(j.front() == '{' && j.back() == '}', "以 { 开头、} 结尾");
}

// ═══════════════════════════════════════════════════════════════════
//  自定义原点测试（生产部署注入真实值）
// ═══════════════════════════════════════════════════════════════════

TEST(test_custom_origin_serialization) {
    printf("\n[GeoOrigin] 自定义原点序列化（武汉示例）\n");
    GeoOrigin o;
    o.lat_deg = 30.5928;
    o.lon_deg = 114.3055;
    o.alt_m = 25.0;
    o.alt_basis = "msl";
    o.geoid_offset_m = -13.2;

    std::string j = geoOriginToJson(o);
    ASSERT(has(j, "\"lat_deg\":30.592800"), "纬度精确序列化");
    ASSERT(has(j, "\"lon_deg\":114.305500"), "经度精确序列化");
    ASSERT(has(j, "\"alt_m\":25.00"), "高度精确序列化");
    ASSERT(has(j, "\"geoid_offset_m\":-13.20"), "负大地水准面起伏正确序列化");
}

TEST(test_alt_basis_normalization) {
    printf("\n[GeoOrigin] 高度基准归一化\n");
    GeoOrigin o;
    o.alt_basis = "ellipsoid";
    ASSERT(has(geoOriginToJson(o), "\"ellipsoid\""), "ellipsoid 基准透传");

    o.alt_basis = "invalid_value";
    ASSERT(has(geoOriginToJson(o), "\"msl\""), "非法基准归一化为 msl（契约防污染）");

    o.alt_basis = "MSL";
    ASSERT(has(geoOriginToJson(o), "\"msl\""), "大小写不符归一化为 msl");
}

// ═══════════════════════════════════════════════════════════════════
//  汇总
// ═══════════════════════════════════════════════════════════════════

int main() {
    printf("\n════════════════════════════════════════════════\n");
    printf("  FlyteOS GeoOrigin Test (Scheme A R1 解除验证)\n");
    printf("════════════════════════════════════════════════\n");
    printf("\n结果: %d passed, %d failed\n", g_pass, g_fail);
    if (g_fail > 0) {
        printf("失败项:\n");
        for (const auto& f : g_failures) printf("  - %s\n", f.c_str());
        return 1;
    }
    printf("ALL TESTS PASSED\n");
    return 0;
}
