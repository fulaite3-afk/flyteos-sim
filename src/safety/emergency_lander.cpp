/**
 * @file emergency_lander.cpp
 * @brief 应急着陆器实现
 * @company 武汉福莱特航空科技有限公司
 * @version 2.0.0
 */

#include "emergency_lander.hpp"
#include <cmath>
#include <algorithm>

namespace FlyteOS::Safety {

// ════════════════════════════════════════════════════════════════
//  构造
// ════════════════════════════════════════════════════════════════

EmergencyLander::EmergencyLander(Config cfg)
    : cfg_(cfg)
{
}

// ════════════════════════════════════════════════════════════════
//  selectStrategy
// ════════════════════════════════════════════════════════════════

LandingStrategy EmergencyLander::selectStrategy(
    FaultDomain fault_domain,
    f64 remaining_buoyancy_n,
    f64 weight_n) const
{
    // 如果剩余浮力 < 50% 重量 → 浮力不够，应急着陆
    if (weight_n > 0.0 && remaining_buoyancy_n < weight_n * 0.5)
    {
        return LandingStrategy::EMERGENCY_DUMP;
    }

    switch (fault_domain)
    {
    case FaultDomain::POWER:
        // 电池耗尽 → 关闭电机，纯浮力飞行
        return LandingStrategy::POSITIVE_GLIDE;

    case FaultDomain::CONTROL:
        // 控制已不可靠，不能依赖主动控制
        return LandingStrategy::POSITIVE_GLIDE;

    case FaultDomain::STRUCTURE:
        // 严重倾斜 → 快速放气着陆
        return LandingStrategy::EMERGENCY_DUMP;

    case FaultDomain::SENSOR:
        // 传感器有问题但控制可用
        return LandingStrategy::CONTROLLED_DESCENT;

    case FaultDomain::COMM:
        // 保持控制等恢复通信
        return LandingStrategy::CONTROLLED_DESCENT;

    default:
        // 未知故障域，保守选择受控降落
        return LandingStrategy::CONTROLLED_DESCENT;
    }
}

// ════════════════════════════════════════════════════════════════
//  computeStrategy
// ════════════════════════════════════════════════════════════════

Bus::MsgEmergencyLanding EmergencyLander::computeStrategy(
    FaultLevel fault_level,
    FaultDomain fault_domain,
    f64 current_buoyancy_n,
    f64 weight_n)
{
    Bus::MsgEmergencyLanding cmd;
    cmd.ts = now_us();

    LandingStrategy strategy = selectStrategy(
        fault_domain, current_buoyancy_n, weight_n);

    cmd.strategy = static_cast<u8>(strategy);

    switch (strategy)
    {
    case LandingStrategy::POSITIVE_GLIDE:
        cmd.target_descent_rate_ms = cfg_.positive_glide_descent_rate_ms;
        cmd.target_buoyancy_n      = static_cast<f32>(weight_n * cfg_.positive_glide_buoyancy_pct);
        cmd.motors_off             = true;
        break;

    case LandingStrategy::CONTROLLED_DESCENT:
        cmd.target_descent_rate_ms = cfg_.controlled_descent_rate_ms;
        cmd.target_buoyancy_n      = static_cast<f32>(weight_n * cfg_.controlled_descent_buoyancy_pct);
        cmd.motors_off             = false;
        break;

    case LandingStrategy::EMERGENCY_DUMP:
        cmd.target_descent_rate_ms = cfg_.emergency_dump_descent_rate_ms;
        cmd.target_buoyancy_n      = static_cast<f32>(weight_n * cfg_.emergency_dump_buoyancy_pct);
        cmd.motors_off             = true;
        break;

    default:
        cmd.target_descent_rate_ms = cfg_.controlled_descent_rate_ms;
        cmd.target_buoyancy_n      = static_cast<f32>(weight_n * cfg_.controlled_descent_buoyancy_pct);
        cmd.motors_off             = false;
        break;
    }

    return cmd;
}

// ════════════════════════════════════════════════════════════════
//  update
// ════════════════════════════════════════════════════════════════

Bus::MsgBuoyancyCmd EmergencyLander::update(
    const Bus::MsgEmergencyLanding& cmd,
    f64 current_buoyancy_n,
    f64 weight_n,
    f32 dt)
{
    (void)current_buoyancy_n;
    (void)weight_n;
    (void)dt;

    active_ = true;

    Bus::MsgBuoyancyCmd buoyancy_cmd;
    buoyancy_cmd.target_buoyancy_n     = cmd.target_buoyancy_n;
    buoyancy_cmd.thrust_allocation_pct = cmd.motors_off ? 0.0f : 1.0f;
    buoyancy_cmd.vent_rate_limit       = 1.0f;
    buoyancy_cmd.pump_rate_limit       = 1.0f;
    buoyancy_cmd.ts                    = now_us();

    return buoyancy_cmd;
}

// ════════════════════════════════════════════════════════════════
//  reset
// ════════════════════════════════════════════════════════════════

void EmergencyLander::reset()
{
    active_ = false;
}

} // namespace FlyteOS::Safety
