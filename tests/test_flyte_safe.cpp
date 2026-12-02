/**
 * @file test_flyte_safe.cpp
 * @brief 安全模块单元测试占位
 * @company 武汉福莱特航空科技有限公司
 * @version 2.0.0
 */

#include "../include/flyteos_types.hpp"
#include "../include/flyteos_types_v2.hpp"
#include "../src/bus/flytebus.hpp"
#include <cstdio>

using namespace FlyteOS;
using namespace FlyteOS::Bus;

static int test_count = 0;
static int pass_count = 0;

#define ASSERT_TRUE(cond, msg) do { \
    test_count++; \
    if (cond) { pass_count++; } \
    else { printf("  FAIL: %s\n", msg); } \
} while(0)

void test_fault_enums() {
    printf("[TEST] Fault Enums\n");

    ASSERT_TRUE(static_cast<u8>(FaultLevel::NONE) == 0, "FaultLevel::NONE == 0");
    ASSERT_TRUE(static_cast<u8>(FaultLevel::WARNING) == 1, "FaultLevel::WARNING == 1");
    ASSERT_TRUE(static_cast<u8>(FaultLevel::DEGRADED) == 2, "FaultLevel::DEGRADED == 2");
    ASSERT_TRUE(static_cast<u8>(FaultLevel::CRITICAL) == 3, "FaultLevel::CRITICAL == 3");
    ASSERT_TRUE(static_cast<u8>(FaultLevel::FATAL) == 4, "FaultLevel::FATAL == 4");

    ASSERT_TRUE(static_cast<u8>(FaultDomain::SENSOR) == 0, "FaultDomain::SENSOR == 0");
    ASSERT_TRUE(static_cast<u8>(FaultDomain::CONTROL) == 1, "FaultDomain::CONTROL == 1");
    ASSERT_TRUE(static_cast<u8>(FaultDomain::COMM) == 2, "FaultDomain::COMM == 2");
    ASSERT_TRUE(static_cast<u8>(FaultDomain::POWER) == 3, "FaultDomain::POWER == 3");
    ASSERT_TRUE(static_cast<u8>(FaultDomain::STRUCTURE) == 4, "FaultDomain::STRUCTURE == 4");
}

void test_flight_phase_enum() {
    printf("[TEST] Flight Phase Enum\n");

    ASSERT_TRUE(static_cast<u8>(FlightPhase::GROUND) == 0, "FlightPhase::GROUND == 0");
    ASSERT_TRUE(static_cast<u8>(FlightPhase::CLIMBING) == 1, "FlightPhase::CLIMBING == 1");
    ASSERT_TRUE(static_cast<u8>(FlightPhase::CRUISING) == 2, "FlightPhase::CRUISING == 2");
    ASSERT_TRUE(static_cast<u8>(FlightPhase::DESCENDING) == 3, "FlightPhase::DESCENDING == 3");
    ASSERT_TRUE(static_cast<u8>(FlightPhase::HOVERING) == 4, "FlightPhase::HOVERING == 4");
    ASSERT_TRUE(static_cast<u8>(FlightPhase::LANDING) == 5, "FlightPhase::LANDING == 5");
    ASSERT_TRUE(static_cast<u8>(FlightPhase::EMERGENCY) == 6, "FlightPhase::EMERGENCY == 6");
}

void test_safety_limits() {
    printf("[TEST] Safety Limits\n");

    SafetyLimit limits;
    ASSERT_TRUE(limits.max_vent_rate >= 0.0f && limits.max_vent_rate <= 1.0f,
                "max_vent_rate in valid range");
    ASSERT_TRUE(limits.max_pump_rate >= 0.0f && limits.max_pump_rate <= 1.0f,
                "max_pump_rate in valid range");
    ASSERT_TRUE(limits.max_buoyancy_n > 0.0f,
                "max_buoyancy_n positive");
}

void test_emergency_landing_msg() {
    printf("[TEST] Emergency Landing Message\n");

    MsgEmergencyLanding msg;
    msg.strategy = static_cast<u8>(LandingStrategy::EMERGENCY_DUMP);
    msg.target_descent_rate_ms = 5.0f;
    msg.target_buoyancy_n = 0.0f;
    msg.motors_off = true;
    msg.ts = 1000;

    FlyteBus::publish(msg);
    auto sub = FlyteBus::subscribe<MsgEmergencyLanding>();
    ASSERT_TRUE(sub.has(), "MsgEmergencyLanding published");
    if (sub.has()) {
        ASSERT_TRUE(sub.get()->strategy == static_cast<u8>(LandingStrategy::EMERGENCY_DUMP),
                    "Emergency strategy correct");
        ASSERT_TRUE(sub.get()->motors_off == true, "Motors off flag correct");
    }

    FlyteBus::reset();
}

void test_nav_state_msg() {
    printf("[TEST] Nav State Message\n");

    MsgNavState msg;
    msg.state = NavPhase::NAVIGATING;
    msg.heading_rad = 1.57f;
    msg.ground_speed_ms = 5.0f;
    msg.wind_heading_rad = 0.78f;
    msg.wind_speed_ms = 3.0f;
    msg.climbing = true;
    msg.descending = false;
    msg.ts = 2000;

    FlyteBus::publish(msg);
    auto sub = FlyteBus::subscribe<MsgNavState>();
    ASSERT_TRUE(sub.has(), "MsgNavState published");
    if (sub.has()) {
        ASSERT_TRUE(sub.get()->state == NavPhase::NAVIGATING, "NavPhase correct");
        ASSERT_TRUE(sub.get()->climbing == true, "Climbing flag correct");
    }

    FlyteBus::reset();
}

int main() {
    printf("========================================\n");
    printf(" Safety Module Unit Tests\n");
    printf("========================================\n\n");

    test_fault_enums();
    test_flight_phase_enum();
    test_safety_limits();
    test_emergency_landing_msg();
    test_nav_state_msg();

    printf("\n========================================\n");
    printf(" Results: %d/%d passed\n", pass_count, test_count);
    printf("========================================\n");

    return (pass_count == test_count) ? 0 : 1;
}
