/**
 * @file buoyancy_planner.cpp
 * @brief 浮力规划器实现（1Hz）—— 三层层叠浮力控制第一层
 * @company 武汉福莱特航空科技有限公司
 * @version 2.0.0
 */

#include "buoyancy_planner.hpp"
#include <algorithm>

namespace FlyteOS::Buoyancy {

BuoyancyPlanner::BuoyancyPlanner(Config cfg)
    : cfg_(cfg)
{
}

BuoyancyStrategy BuoyancyPlanner::determineStrategy(
    FlightPhase phase,
    NavPhase nav_state,
    f32 wind_speed_ms,
    f32 battery_pct) const
{
    // ── 紧急和着陆阶段：保守策略 ──
    if (phase == FlightPhase::EMERGENCY || phase == FlightPhase::LANDING) {
        return BuoyancyStrategy::CONSERVATIVE;
    }

    // ── 大风条件：保守策略 ──
    if (wind_speed_ms > cfg_.wind_threshold_conservative_ms) {
        return BuoyancyStrategy::CONSERVATIVE;
    }

    // ── 低电量：保守策略 ──
    if (battery_pct < cfg_.battery_low_pct) {
        return BuoyancyStrategy::CONSERVATIVE;
    }

    // ── 爬升阶段：激进策略（尽快达到目标高度）──
    if (phase == FlightPhase::CLIMBING) {
        return BuoyancyStrategy::AGGRESSIVE;
    }

    // ── 巡航 + 良好条件：激进策略 ──
    if (phase == FlightPhase::CRUISING &&
        wind_speed_ms < cfg_.wind_threshold_normal_ms &&
        battery_pct > cfg_.battery_high_pct) {
        return BuoyancyStrategy::AGGRESSIVE;
    }

    // ── 返航状态：保守策略（预留安全余量）──
    if (nav_state == NavPhase::RTH) {
        return BuoyancyStrategy::CONSERVATIVE;
    }

    // ── 默认：正常策略 ──
    return BuoyancyStrategy::NORMAL;
}

BWRange BuoyancyPlanner::computeBWTarget(BuoyancyStrategy strategy) const {
    BWRange range;
    switch (strategy) {
    case BuoyancyStrategy::CONSERVATIVE:
        range.min = cfg_.bw_conservative_min;
        range.max = cfg_.bw_conservative_max;
        break;
    case BuoyancyStrategy::AGGRESSIVE:
        range.min = cfg_.bw_aggressive_min;
        range.max = cfg_.bw_aggressive_max;
        break;
    case BuoyancyStrategy::NORMAL:
    default:
        range.min = cfg_.bw_normal_min;
        range.max = cfg_.bw_normal_max;
        break;
    }
    return range;
}

Bus::MsgBuoyancyPlan BuoyancyPlanner::update(
    FlightPhase phase,
    f64 gas_buoyancy_n,
    f64 gas_volume_m3,
    f64 gas_pressure_pa,
    f64 weight_n,
    NavPhase nav_state,
    f32 wind_speed_ms,
    f32 battery_pct)
{
    // 确定策略
    BuoyancyStrategy strategy = determineStrategy(phase, nav_state, wind_speed_ms, battery_pct);

    // 计算目标B/W范围
    BWRange bw_target = computeBWTarget(strategy);

    // 构建浮力规划消息
    Bus::MsgBuoyancyPlan plan;
    plan.target_bw_min = bw_target.min;
    plan.target_bw_max = bw_target.max;
    plan.strategy      = strategy;
    plan.phase         = phase;
    plan.ts            = now_us();

    // 保存并发布
    last_plan_ = plan;
    Bus::FlyteBus::publish(plan);

    return plan;
}

} // namespace FlyteOS::Buoyancy
