/**
 * @file buoyancy_executor.cpp
 * @brief 浮力执行器实现（50Hz）—— 三层层叠浮力控制第三层
 * @company 武汉福莱特航空科技有限公司
 * @version 2.0.0
 */

#include "buoyancy_executor.hpp"
#include <algorithm>
#include <cmath>

namespace FlyteOS::Buoyancy {

BuoyancyExecutor::BuoyancyExecutor(Config cfg)
    : cfg_(cfg)
    , pid_(cfg.buoyancy_pid)
{
    prev_cmd_ = VentPumpCmd{};
    last_actuator_ = Bus::MsgBuoyancyActuator{};
}

VentPumpCmd BuoyancyExecutor::computeVentPump(f32 buoyancy_error, f32 pid_output) {
    VentPumpCmd cmd;

    // ── 死区判断 ──
    bool in_deadzone = false;
    if (buoyancy_error > 0.0f && buoyancy_error < cfg_.pump_deadband) {
        in_deadzone = true;
    }
    if (buoyancy_error < 0.0f && buoyancy_error > -cfg_.vent_deadband) {
        in_deadzone = true;
    }

    if (in_deadzone) {
        // 死区内不动作
        cmd.vent_open = 0.0f;
        cmd.pump_01   = 0.0f;
        return cmd;
    }

    // ── PID输出 → 执行器映射 ──
    // PID输出为正 → 需要增加浮力 → pump
    // PID输出为负 → 需要减少浮力 → vent
    if (pid_output > 0.0f) {
        // 需要充气
        cmd.pump_01   = std::min(pid_output, 1.0f);
        cmd.vent_open = 0.0f;  // pump/vent互斥
    } else {
        // 需要放气
        cmd.vent_open = std::min(-pid_output, 1.0f);
        cmd.pump_01   = 0.0f;  // pump/vent互斥
    }

    return cmd;
}

VentPumpCmd BuoyancyExecutor::applyRateLimits(
    const VentPumpCmd& target,
    const VentPumpCmd& prev,
    f32 dt) const
{
    if (dt <= 0.0f) return prev;

    VentPumpCmd result;

    // ── 放气阀速率限制 ──
    f32 vent_delta = target.vent_open - prev.vent_open;
    f32 vent_max_change = cfg_.vent_rate_limit * dt;
    if (std::fabs(vent_delta) > vent_max_change) {
        result.vent_open = prev.vent_open + std::copysignf(vent_max_change, vent_delta);
    } else {
        result.vent_open = target.vent_open;
    }

    // ── 压气机速率限制 ──
    f32 pump_delta = target.pump_01 - prev.pump_01;
    f32 pump_max_change = cfg_.pump_rate_limit * dt;
    if (std::fabs(pump_delta) > pump_max_change) {
        result.pump_01 = prev.pump_01 + std::copysignf(pump_max_change, pump_delta);
    } else {
        result.pump_01 = target.pump_01;
    }

    // 钳位到 [0, 1]
    result.vent_open = std::clamp(result.vent_open, 0.0f, 1.0f);
    result.pump_01   = std::clamp(result.pump_01, 0.0f, 1.0f);

    return result;
}

Bus::MsgBuoyancyActuator BuoyancyExecutor::update(
    const Bus::MsgBuoyancyCmd& cmd,
    f32 current_buoyancy_n,
    f32 dt)
{
    // ── 计算浮力误差 ──
    f32 buoyancy_error = cmd.target_buoyancy_n - current_buoyancy_n;

    // ── PID控制 ──
    f32 pid_output = pid_.update(buoyancy_error, dt);

    // ── 映射到 vent/pump ──
    VentPumpCmd raw_cmd = computeVentPump(buoyancy_error, pid_output);

    // ── 应用速率限制 ──
    VentPumpCmd limited_cmd = applyRateLimits(raw_cmd, prev_cmd_, dt);

    // ── 应用指令中的速率约束 ──
    if (limited_cmd.vent_open > cmd.vent_rate_limit) {
        limited_cmd.vent_open = cmd.vent_rate_limit;
    }
    if (limited_cmd.pump_01 > cmd.pump_rate_limit) {
        limited_cmd.pump_01 = cmd.pump_rate_limit;
    }

    // 保存执行器状态
    prev_cmd_ = limited_cmd;

    // ── 构建执行器输出消息 ──
    Bus::MsgBuoyancyActuator actuator;
    actuator.vent_open         = limited_cmd.vent_open;
    actuator.pump_01           = limited_cmd.pump_01;
    actuator.actual_buoyancy_n = current_buoyancy_n;
    actuator.ts                = now_us();

    // 保存并发布
    last_actuator_ = actuator;
    Bus::FlyteBus::publish(actuator);

    return actuator;
}

void BuoyancyExecutor::reset() {
    pid_.reset();
    prev_cmd_ = VentPumpCmd{};
    last_actuator_ = Bus::MsgBuoyancyActuator{};
}

} // namespace FlyteOS::Buoyancy
