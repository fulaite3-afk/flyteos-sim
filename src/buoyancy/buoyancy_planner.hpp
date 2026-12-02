#pragma once
/**
 * @file buoyancy_planner.hpp
 * @brief 浮力规划器（1Hz）—— 三层层叠浮力控制第一层
 * @company 武汉福莱特航空科技有限公司
 * @version 2.0.0
 *
 * 根据飞行阶段、环境条件和飞行器状态，确定浮力控制策略和目标B/W范围。
 * 输出 MsgBuoyancyPlan 到 FlyteBus。
 */

#include "../../include/flyteos_types.hpp"
#include "../../include/flyteos_types_v2.hpp"
#include "../bus/flytebus.hpp"

namespace FlyteOS::Buoyancy {

class BuoyancyPlanner {
public:
    struct Config {
        // 各策略对应的B/W范围
        f32 bw_conservative_min = 0.70f;
        f32 bw_conservative_max = 0.80f;
        f32 bw_normal_min       = 0.85f;
        f32 bw_normal_max       = 0.92f;
        f32 bw_aggressive_min   = 0.93f;
        f32 bw_aggressive_max   = 0.97f;

        // 策略切换阈值
        f32 wind_threshold_conservative_ms = 12.0f;
        f32 wind_threshold_normal_ms       = 8.0f;
        f32 battery_low_pct                = 20.0f;
        f32 battery_high_pct               = 50.0f;
    };

    explicit BuoyancyPlanner(Config cfg);
    BuoyancyPlanner() : BuoyancyPlanner(Config{}) {}

    /**
     * @brief 执行浮力规划（1Hz调用）
     *
     * @param phase            当前飞行阶段
     * @param gas_buoyancy_n   当前气囊浮力 (N)
     * @param gas_volume_m3    当前气囊体积 (m³)
     * @param gas_pressure_pa  当前气囊压力 (Pa)
     * @param weight_n         飞行器重力 (N)
     * @param nav_state        导航状态
     * @param wind_speed_ms    当前风速 (m/s)
     * @param battery_pct      电池剩余百分比 (0~100)
     * @return Bus::MsgBuoyancyPlan  浮力规划消息
     */
    Bus::MsgBuoyancyPlan update(
        FlightPhase phase,
        f64 gas_buoyancy_n,
        f64 gas_volume_m3,
        f64 gas_pressure_pa,
        f64 weight_n,
        NavPhase nav_state,
        f32 wind_speed_ms,
        f32 battery_pct);

    /**
     * @brief 根据条件确定浮力策略
     */
    BuoyancyStrategy determineStrategy(
        FlightPhase phase,
        NavPhase nav_state,
        f32 wind_speed_ms,
        f32 battery_pct) const;

    /**
     * @brief 根据策略计算目标B/W范围
     */
    BWRange computeBWTarget(BuoyancyStrategy strategy) const;

    const Config& config() const { return cfg_; }

private:
    Config cfg_;
    Bus::MsgBuoyancyPlan last_plan_;
};

} // namespace FlyteOS::Buoyancy
