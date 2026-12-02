#pragma once
/**
 * @file buoyancy_optimizer.hpp
 * @brief 浮力优化器（10Hz）—— 三层层叠浮力控制第二层
 * @company 武汉福莱特航空科技有限公司
 * @version 2.0.0
 *
 * 接收 BuoyancyPlanner 的规划消息，结合当前浮力状态执行多目标优化，
 * 输出 MsgBuoyancyCmd 到 FlyteBus。
 *
 * 优化目标权重：耐久性(0.6) + 安全性(0.3) + 机动性(0.1)
 */

#include "../../include/flyteos_types.hpp"
#include "../../include/flyteos_types_v2.hpp"
#include "../bus/flytebus.hpp"

namespace FlyteOS::Buoyancy {

class BuoyancyOptimizer {
public:
    struct Config {
        f32 safety_margin_pct    = 0.05f;   // 安全余量百分比
        f32 max_vent_rate        = 1.0f;    // 最大放气速率 (0~1)
        f32 max_pump_rate        = 1.0f;    // 最大充气速率 (0~1)

        // 多目标优化权重
        f32 weight_endurance     = 0.6f;    // 耐久性权重
        f32 weight_safety        = 0.3f;    // 安全性权重
        f32 weight_maneuver      = 0.1f;    // 机动性权重

        // 体积安全阈值
        f32 volume_warn_pct      = 0.90f;   // 体积警告阈值（占最大体积百分比）
        f32 volume_critical_pct  = 0.95f;   // 体积临界阈值

        // 下降率阈值
        f32 high_descent_rate_ms = 3.0f;    // 高下降率阈值 (m/s)
    };

    explicit BuoyancyOptimizer(Config cfg);
    BuoyancyOptimizer() : BuoyancyOptimizer(Config{}) {}

    /**
     * @brief 执行浮力优化（10Hz调用）
     *
     * @param plan              来自BuoyancyPlanner的规划消息
     * @param current_buoyancy_n 当前实际浮力 (N)
     * @param current_volume_m3  当前气囊体积 (m³)
     * @param max_volume_m3     最大气囊体积 (m³)
     * @param weight_n          飞行器重力 (N)
     * @param descent_rate_ms   当前下降率 (m/s，正值表示下降)
     * @param wind_speed_ms     当前风速 (m/s)
     * @return Bus::MsgBuoyancyCmd  浮力控制指令
     */
    Bus::MsgBuoyancyCmd update(
        const Bus::MsgBuoyancyPlan& plan,
        f64 current_buoyancy_n,
        f64 current_volume_m3,
        f64 max_volume_m3,
        f64 weight_n,
        f32 descent_rate_ms,
        f32 wind_speed_ms);

    /**
     * @brief 多目标优化：计算目标浮力和推力分配
     */
    BuoyancyAllocation optimizeBuoyancyThrust(
        f32 bw_min, f32 bw_max,
        f64 weight_n,
        f32 descent_rate_ms,
        f32 safety_margin_pct) const;

    /**
     * @brief 计算安全约束：限制pump/vent速率
     */
    SafetyLimit computeSafetyConstraint(
        f64 current_volume_m3,
        f64 max_volume_m3,
        f64 current_buoyancy_n,
        f64 weight_n) const;

    const Config& config() const { return cfg_; }

private:
    Config cfg_;
    Bus::MsgBuoyancyCmd last_cmd_;
};

} // namespace FlyteOS::Buoyancy
