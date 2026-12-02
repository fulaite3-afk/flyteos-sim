/**
 * @file fault_detector.cpp
 * @brief 故障检测器实现：传感器/控制/通信/动力/结构
 * @company 武汉福莱特航空科技有限公司
 * @version 2.0.0
 */

#include "fault_detector.hpp"
#include <cmath>
#include <algorithm>

namespace FlyteOS::Safety {

// ════════════════════════════════════════════════════════════════
//  辅助函数
// ════════════════════════════════════════════════════════════════

/// 返回两个 FaultLevel 中更严重的一个
static FaultLevel max_fault(FaultLevel a, FaultLevel b)
{
    return static_cast<FaultLevel>(
        std::max(static_cast<u8>(a), static_cast<u8>(b)));
}

// ════════════════════════════════════════════════════════════════
//  SensorFaultDetector
// ════════════════════════════════════════════════════════════════

FaultLevel SensorFaultDetector::detect(const DetectorContext& ctx)
{
    FaultLevel level = FaultLevel::NONE;
    int timeout_count = 0;

    // IMU 超时检测
    if (ctx.current_ts > ctx.last_imu_ts &&
        (ctx.current_ts - ctx.last_imu_ts) > cfg_.imu_timeout_us)
    {
        level = max_fault(level, FaultLevel::WARNING);
        ++timeout_count;
    }

    // GPS 超时检测
    if (ctx.current_ts > ctx.last_gps_ts &&
        (ctx.current_ts - ctx.last_gps_ts) > cfg_.gps_timeout_us)
    {
        level = max_fault(level, FaultLevel::WARNING);
        ++timeout_count;
    }

    // 气压计超时检测
    if (ctx.current_ts > ctx.last_baro_ts &&
        (ctx.current_ts - ctx.last_baro_ts) > cfg_.baro_timeout_us)
    {
        level = max_fault(level, FaultLevel::WARNING);
        ++timeout_count;
    }

    // 多传感器同时超时 → 升级为 CRITICAL
    if (timeout_count >= 2)
    {
        level = FaultLevel::CRITICAL;
    }

    // EKF 姿态置信度检测
    if (ctx.ekf_confidence_att < cfg_.confidence_crit_thresh)
    {
        level = max_fault(level, FaultLevel::CRITICAL);
    }
    else if (ctx.ekf_confidence_att < cfg_.confidence_warn_thresh)
    {
        level = max_fault(level, FaultLevel::WARNING);
    }

    // EKF 位置置信度检测
    if (ctx.ekf_confidence_pos < cfg_.confidence_crit_thresh)
    {
        level = max_fault(level, FaultLevel::CRITICAL);
    }
    else if (ctx.ekf_confidence_pos < cfg_.confidence_warn_thresh)
    {
        level = max_fault(level, FaultLevel::WARNING);
    }

    // EKF 速度置信度检测
    if (ctx.ekf_confidence_vel < cfg_.confidence_crit_thresh)
    {
        level = max_fault(level, FaultLevel::CRITICAL);
    }
    else if (ctx.ekf_confidence_vel < cfg_.confidence_warn_thresh)
    {
        level = max_fault(level, FaultLevel::WARNING);
    }

    last_level_ = level;
    return level;
}

// ════════════════════════════════════════════════════════════════
//  ControlFaultDetector
// ════════════════════════════════════════════════════════════════

FaultLevel ControlFaultDetector::detect(const DetectorContext& ctx)
{
    FaultLevel level = FaultLevel::NONE;

    // 计算最大姿态误差
    f32 max_att_error = std::fabs(ctx.roll_error);
    max_att_error = std::fmax(max_att_error, std::fabs(ctx.pitch_error));

    // 检查姿态误差是否超过严重阈值
    bool error_exceeds_crit = (max_att_error > cfg_.error_crit_rad);
    bool error_exceeds_warn = (max_att_error > cfg_.error_warn_rad);

    // 持续超限时间检测
    if (error_exceeds_crit || error_exceeds_warn)
    {
        if (error_start_ts_ == 0)
        {
            error_start_ts_ = ctx.current_ts;
        }

        // 计算持续时长 (us → s)
        f64 elapsed_s = static_cast<f64>(ctx.current_ts - error_start_ts_) / 1e6;

        if (error_exceeds_crit && elapsed_s >= cfg_.sustained_duration_s)
        {
            level = FaultLevel::CRITICAL;
        }
        else if (error_exceeds_crit)
        {
            // 严重误差但未持续足够时间
            level = max_fault(level, FaultLevel::WARNING);
        }
        else if (error_exceeds_warn)
        {
            level = max_fault(level, FaultLevel::WARNING);
        }
    }
    else
    {
        // 误差恢复正常，重置计时
        error_start_ts_ = 0;
    }

    // 执行器饱和检测
    if (ctx.actuator_saturated)
    {
        level = max_fault(level, FaultLevel::CRITICAL);
    }
    else if (ctx.max_motor_output > cfg_.saturation_crit_pct)
    {
        level = max_fault(level, FaultLevel::CRITICAL);
    }
    else if (ctx.max_motor_output > cfg_.saturation_warn_pct)
    {
        level = max_fault(level, FaultLevel::WARNING);
    }

    last_level_ = level;
    return level;
}

// ════════════════════════════════════════════════════════════════
//  CommFaultDetector
// ════════════════════════════════════════════════════════════════

FaultLevel CommFaultDetector::detect(const DetectorContext& ctx)
{
    FaultLevel level = FaultLevel::NONE;

    // 心跳超时检测
    if (ctx.current_ts > ctx.last_heartbeat_ts)
    {
        TimeUs heartbeat_delta = ctx.current_ts - ctx.last_heartbeat_ts;

        if (heartbeat_delta > cfg_.heartbeat_timeout_crit_us)
        {
            level = max_fault(level, FaultLevel::CRITICAL);
        }
        else if (heartbeat_delta > cfg_.heartbeat_timeout_warn_us)
        {
            level = max_fault(level, FaultLevel::WARNING);
        }
    }

    // 地面链路断开
    if (!ctx.ground_link_ok)
    {
        level = max_fault(level, FaultLevel::WARNING);
    }

    last_level_ = level;
    return level;
}

// ════════════════════════════════════════════════════════════════
//  PowerFaultDetector
// ════════════════════════════════════════════════════════════════

FaultLevel PowerFaultDetector::detect(const DetectorContext& ctx)
{
    FaultLevel level = FaultLevel::NONE;

    // 电池电量检测
    if (ctx.battery_percent < cfg_.battery_crit_pct)
    {
        level = max_fault(level, FaultLevel::CRITICAL);
    }
    else if (ctx.battery_percent < cfg_.battery_warn_pct)
    {
        level = max_fault(level, FaultLevel::WARNING);
    }

    // 氦气压力检测
    if (ctx.helium_pressure_pa > cfg_.helium_pressure_crit_pa)
    {
        level = max_fault(level, FaultLevel::CRITICAL);
    }
    else if (ctx.helium_pressure_pa > cfg_.helium_pressure_warn_pa)
    {
        level = max_fault(level, FaultLevel::WARNING);
    }

    // 浮力裕度检测
    if (ctx.buoyancy_margin_pct < cfg_.buoyancy_margin_crit_pct)
    {
        level = max_fault(level, FaultLevel::CRITICAL);
    }
    else if (ctx.buoyancy_margin_pct < cfg_.buoyancy_margin_warn_pct)
    {
        level = max_fault(level, FaultLevel::WARNING);
    }

    last_level_ = level;
    return level;
}

// ════════════════════════════════════════════════════════════════
//  StructFaultDetector
// ════════════════════════════════════════════════════════════════

FaultLevel StructFaultDetector::detect(const DetectorContext& ctx)
{
    FaultLevel level = FaultLevel::NONE;

    // 倾斜检测
    if (ctx.tilt_rad > cfg_.tilt_crit_rad)
    {
        level = max_fault(level, FaultLevel::CRITICAL);
    }
    else if (ctx.tilt_rad > cfg_.tilt_warn_rad)
    {
        level = max_fault(level, FaultLevel::WARNING);
    }

    // 振动检测
    if (ctx.vibration_level > cfg_.vibration_crit)
    {
        level = max_fault(level, FaultLevel::CRITICAL);
    }
    else if (ctx.vibration_level > cfg_.vibration_warn)
    {
        level = max_fault(level, FaultLevel::WARNING);
    }

    last_level_ = level;
    return level;
}

} // namespace FlyteOS::Safety
