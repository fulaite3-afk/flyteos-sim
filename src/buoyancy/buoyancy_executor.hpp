#pragma once
/**
 * @file buoyancy_executor.hpp
 * @brief 浮力执行器（50Hz）—— 三层层叠浮力控制第三层
 * @company 武汉福莱特航空科技有限公司
 * @version 2.0.0
 *
 * 接收 BuoyancyOptimizer 的指令，通过PID控制器驱动放气阀和压气机，
 * 输出 MsgBuoyancyActuator 到 FlyteBus。
 *
 * 设计原则：
 *   - pump 和 vent 互斥：同一时刻只激活一个
 *   - 死区内不动作，防止震荡
 *   - 变化速率受限，保护执行器
 */

#include "../../include/flyteos_types.hpp"
#include "../../include/flyteos_types_v2.hpp"
#include "../bus/flytebus.hpp"
#include "../flight_control/flight_controller.hpp"

namespace FlyteOS::Buoyancy {

class BuoyancyExecutor {
public:
    struct Config {
        // PID参数：控制浮力误差 → 执行器输出
        Control::PIDConfig buoyancy_pid = {2.0f, 0.1f, 0.5f, 5.0f, 1.0f};

        // 执行器速率限制
        f32 vent_rate_limit = 0.5f;   // 放气阀最大变化速率 (/s)
        f32 pump_rate_limit = 0.3f;   // 压气机最大变化速率 (/s)

        // 死区：误差在此范围内不动作
        f32 vent_deadband = 0.02f;    // 放气死区 (浮力误差 N)
        f32 pump_deadband = 0.02f;    // 充气死区 (浮力误差 N)
    };

    explicit BuoyancyExecutor(Config cfg);
    BuoyancyExecutor() : BuoyancyExecutor(Config{}) {}

    /**
     * @brief 执行浮力控制（50Hz调用）
     *
     * @param cmd                来自BuoyancyOptimizer的控制指令
     * @param current_buoyancy_n 当前实际浮力 (N)
     * @param dt                 时间步长 (s)
     * @return Bus::MsgBuoyancyActuator  执行器输出
     */
    Bus::MsgBuoyancyActuator update(
        const Bus::MsgBuoyancyCmd& cmd,
        f32 current_buoyancy_n,
        f32 dt);

    /**
     * @brief 根据浮力误差计算 vent/pump 输出
     *
     * 正误差（需要更多浮力）→ pump(充气)
     * 负误差（需要更少浮力）→ vent(放气)
     * 死区内 → 不动作
     * pump/vent 互斥
     */
    VentPumpCmd computeVentPump(f32 buoyancy_error, f32 pid_output);

    /**
     * @brief 对执行器输出施加速率限制
     */
    VentPumpCmd applyRateLimits(
        const VentPumpCmd& target,
        const VentPumpCmd& prev,
        f32 dt) const;

    /**
     * @brief 重置PID和执行器状态
     */
    void reset();

    const Config& config() const { return cfg_; }

private:
    Config cfg_;
    Control::PID pid_;

    VentPumpCmd prev_cmd_;          // 上一次执行器输出
    Bus::MsgBuoyancyActuator last_actuator_;
};

} // namespace FlyteOS::Buoyancy
