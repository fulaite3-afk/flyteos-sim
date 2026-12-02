/**
 * @file buoyancy_optimizer.cpp
 * @brief 浮力优化器实现（10Hz）—— 三层层叠浮力控制第二层
 * @company 武汉福莱特航空科技有限公司
 * @version 2.0.0
 */

#include "buoyancy_optimizer.hpp"
#include <algorithm>

namespace FlyteOS::Buoyancy {

BuoyancyOptimizer::BuoyancyOptimizer(Config cfg)
    : cfg_(cfg)
{
}

BuoyancyAllocation BuoyancyOptimizer::optimizeBuoyancyThrust(
    f32 bw_min, f32 bw_max,
    f64 weight_n,
    f32 descent_rate_ms,
    f32 safety_margin_pct) const
{
    BuoyancyAllocation alloc;

    // ── 目标浮力计算 ──
    // 目标B/W取范围中值，扣除安全余量
    f64 bw_mid = static_cast<f64>((bw_min + bw_max) / 2.0f);
    f64 bw_effective = bw_mid * (1.0 - static_cast<f64>(safety_margin_pct));
    alloc.target_buoyancy_n = weight_n * bw_effective;

    // ── 推力分配计算 ──
    // 推力承担的升力比例 = 1 - B/W中值
    f64 thrust_alloc_base = 1.0 - bw_mid;

    // 下降率大时增加推力分配（提供额外制动能力）
    if (descent_rate_ms > cfg_.high_descent_rate_ms) {
        f32 excess = descent_rate_ms - cfg_.high_descent_rate_ms;
        f32 thrust_boost = std::min(excess / cfg_.high_descent_rate_ms, 0.3f);
        thrust_alloc_base += static_cast<f64>(thrust_boost);
    }

    alloc.thrust_allocation_pct = std::clamp(thrust_alloc_base, 0.0, 1.0);

    return alloc;
}

SafetyLimit BuoyancyOptimizer::computeSafetyConstraint(
    f64 current_volume_m3,
    f64 max_volume_m3,
    f64 current_buoyancy_n,
    f64 weight_n) const
{
    SafetyLimit limits;
    limits.max_vent_rate  = cfg_.max_vent_rate;
    limits.max_pump_rate  = cfg_.max_pump_rate;
    limits.max_buoyancy_n = static_cast<f32>(weight_n * 1.2);  // 最大浮力为重力的120%

    if (max_volume_m3 <= 0.0) {
        return limits;
    }

    // ── 体积接近上限：降低充气速率 ──
    f64 volume_pct = current_volume_m3 / max_volume_m3;
    if (volume_pct >= cfg_.volume_critical_pct) {
        // 临界：禁止充气
        limits.max_pump_rate = 0.0f;
    } else if (volume_pct >= cfg_.volume_warn_pct) {
        // 警告：线性缩减充气速率
        f64 scale = (1.0 - volume_pct) / (1.0 - cfg_.volume_warn_pct);
        limits.max_pump_rate = static_cast<f32>(static_cast<f64>(cfg_.max_pump_rate) * scale);
    }

    // ── 浮力接近重力：增加放气速率限制（防止过充）──
    if (weight_n > 0.0) {
        f64 bw_current = current_buoyancy_n / weight_n;
        if (bw_current > 1.0) {
            // 浮力已超过重力，限制充气并允许放气
            limits.max_pump_rate = std::min(limits.max_pump_rate, 0.1f);
        }
    }

    return limits;
}

Bus::MsgBuoyancyCmd BuoyancyOptimizer::update(
    const Bus::MsgBuoyancyPlan& plan,
    f64 current_buoyancy_n,
    f64 current_volume_m3,
    f64 max_volume_m3,
    f64 weight_n,
    f32 descent_rate_ms,
    f32 wind_speed_ms)
{
    (void)wind_speed_ms;  // 风速影响已由Planner处理，此处预留

    // ── 多目标优化 ──
    BuoyancyAllocation alloc = optimizeBuoyancyThrust(
        plan.target_bw_min, plan.target_bw_max,
        weight_n, descent_rate_ms, cfg_.safety_margin_pct);

    // ── 安全约束 ──
    SafetyLimit limits = computeSafetyConstraint(
        current_volume_m3, max_volume_m3,
        current_buoyancy_n, weight_n);

    // ── 构建浮力控制指令 ──
    Bus::MsgBuoyancyCmd cmd;
    cmd.target_buoyancy_n     = static_cast<f32>(alloc.target_buoyancy_n);
    cmd.thrust_allocation_pct = static_cast<f32>(alloc.thrust_allocation_pct);
    cmd.vent_rate_limit       = limits.max_vent_rate;
    cmd.pump_rate_limit       = limits.max_pump_rate;
    cmd.ts                    = now_us();

    // 保存并发布
    last_cmd_ = cmd;
    Bus::FlyteBus::publish(cmd);

    return cmd;
}

} // namespace FlyteOS::Buoyancy
