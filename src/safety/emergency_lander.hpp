#pragma once
/**
 * @file emergency_lander.hpp
 * @brief 应急着陆器：根据故障类型选择着陆策略并输出浮力控制指令
 * @company 武汉福莱特航空科技有限公司
 * @version 2.0.0
 */

#include "../../include/flyteos_types.hpp"
#include "../../include/flyteos_types_v2.hpp"
#include "../bus/flytebus.hpp"

namespace FlyteOS::Safety {

class EmergencyLander {
public:
    struct Config {
        f32 positive_glide_descent_rate_ms = 0.5f;  ///< 正浮力滑翔下降率 m/s
        f32 controlled_descent_rate_ms     = 1.5f;  ///< 控制降落下降率 m/s
        f32 emergency_dump_descent_rate_ms = 5.0f;  ///< 应急着陆下降率 m/s
        f32 positive_glide_buoyancy_pct    = 0.98f; ///< 正浮力滑翔B/W比
        f32 controlled_descent_buoyancy_pct = 0.85f; ///< 控制降落B/W比
        f32 emergency_dump_buoyancy_pct    = 0.3f;  ///< 应急着陆B/W比
    };

    explicit EmergencyLander(Config cfg = Config{});
    EmergencyLander() : EmergencyLander(Config{}) {}

    /**
     * @brief 根据故障级别和域计算应急降落策略
     */
    Bus::MsgEmergencyLanding computeStrategy(
        FaultLevel fault_level,
        FaultDomain fault_domain,
        f64 current_buoyancy_n,
        f64 weight_n
    );

    /**
     * @brief 执行应急降落：输出浮力控制指令
     */
    Bus::MsgBuoyancyCmd update(
        const Bus::MsgEmergencyLanding& cmd,
        f64 current_buoyancy_n,
        f64 weight_n,
        f32 dt
    );

    void reset();

private:
    Config cfg_;
    bool active_ = false;

    LandingStrategy selectStrategy(
        FaultDomain fault_domain,
        f64 remaining_buoyancy_n,
        f64 weight_n) const;
};

} // namespace FlyteOS::Safety
