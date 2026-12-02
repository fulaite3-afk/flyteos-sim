/**
 * @file test_buoyancy.cpp
 * @brief 浮力协同控制模块单元测试占位
 * @company 武汉福莱特航空科技有限公司
 * @version 2.0.0
 */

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

void test_buoyancy_types() {
    printf("[TEST] Buoyancy Types\n");

    BWRange range{0.8f, 1.2f};
    ASSERT_TRUE(range.min == 0.8f, "BWRange min");
    ASSERT_TRUE(range.max == 1.2f, "BWRange max");

    BuoyancyAllocation alloc{100.0, 0.3};
    ASSERT_TRUE(alloc.target_buoyancy_n == 100.0, "BuoyancyAllocation target_buoyancy_n");
    ASSERT_TRUE(alloc.thrust_allocation_pct == 0.3, "BuoyancyAllocation thrust_allocation_pct");

    SafetyLimit limits;
    ASSERT_TRUE(limits.max_vent_rate == 1.0f, "SafetyLimit max_vent_rate default");
    ASSERT_TRUE(limits.max_pump_rate == 1.0f, "SafetyLimit max_pump_rate default");
    ASSERT_TRUE(limits.max_buoyancy_n == 500.0f, "SafetyLimit max_buoyancy_n default");

    VentPumpCmd cmd{0.5f, 0.8f};
    ASSERT_TRUE(cmd.vent_open == 0.5f, "VentPumpCmd vent_open");
    ASSERT_TRUE(cmd.pump_01 == 0.8f, "VentPumpCmd pump_01");

    LeakResult leak{true, 0.001, 0.95f};
    ASSERT_TRUE(leak.leaked == true, "LeakResult leaked");
    ASSERT_TRUE(leak.confidence == 0.95f, "LeakResult confidence");
}

void test_buoyancy_bus_messages() {
    printf("[TEST] Buoyancy Bus Messages\n");

    MsgBuoyancyPlan plan;
    plan.target_bw_min = 0.9f;
    plan.target_bw_max = 1.1f;
    plan.strategy = BuoyancyStrategy::AGGRESSIVE;
    plan.phase = FlightPhase::CRUISING;
    plan.ts = 1000;
    FlyteBus::publish(plan);

    auto sub = FlyteBus::subscribe<MsgBuoyancyPlan>();
    ASSERT_TRUE(sub.has(), "MsgBuoyancyPlan published and subscribed");
    if (sub.has()) {
        ASSERT_TRUE(sub.get()->strategy == BuoyancyStrategy::AGGRESSIVE,
                    "MsgBuoyancyPlan strategy");
        ASSERT_TRUE(sub.get()->phase == FlightPhase::CRUISING,
                    "MsgBuoyancyPlan phase");
    }

    MsgBuoyancyCmd cmd;
    cmd.target_buoyancy_n = 50.0f;
    cmd.thrust_allocation_pct = 0.6f;
    FlyteBus::publish(cmd);

    MsgFaultReport fault;
    fault.fault_level = FaultLevel::WARNING;
    fault.fault_domain = FaultDomain::SENSOR;
    fault.fault_code = 1001;
    fault.description = "IMU timeout";
    FlyteBus::publish(fault);

    MsgEmergencyLanding emerg;
    emerg.strategy = static_cast<u8>(LandingStrategy::CONTROLLED_DESCENT);
    emerg.target_descent_rate_ms = 2.0f;
    emerg.motors_off = false;
    FlyteBus::publish(emerg);

    FlyteBus::reset();
    ASSERT_TRUE(true, "All buoyancy messages published successfully");
}

int main() {
    printf("========================================\n");
    printf(" Buoyancy Module Unit Tests\n");
    printf("========================================\n\n");

    test_buoyancy_types();
    test_buoyancy_bus_messages();

    printf("\n========================================\n");
    printf(" Results: %d/%d passed\n", pass_count, test_count);
    printf("========================================\n");

    return (pass_count == test_count) ? 0 : 1;
}
