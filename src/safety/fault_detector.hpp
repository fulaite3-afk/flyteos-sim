#pragma once
/**
 * @file fault_detector.hpp
 * @brief 故障检测器：传感器/控制/通信/动力/结构 五维故障检测
 * @company 武汉福莱特航空科技有限公司
 * @version 2.0.0
 */

#include "../../include/flyteos_types.hpp"

namespace FlyteOS::Safety {

/// 故障检测器上下文数据
struct DetectorContext {
    // 传感器状态
    f32 ekf_confidence_att   = 1.0f;  ///< 姿态置信度
    f32 ekf_confidence_pos   = 1.0f;  ///< 位置置信度
    f32 ekf_confidence_vel   = 1.0f;  ///< 速度置信度
    TimeUs last_imu_ts       = 0;     ///< 最后IMU时间戳
    TimeUs last_gps_ts       = 0;     ///< 最后GPS时间戳
    TimeUs last_baro_ts      = 0;     ///< 最后气压计时间戳
    TimeUs current_ts        = 0;     ///< 当前时间戳

    // 控制状态
    f32 roll_error           = 0;     ///< 横滚误差 rad
    f32 pitch_error          = 0;     ///< 俯仰误差 rad
    f32 yaw_error            = 0;     ///< 偏航误差 rad
    f32 max_motor_output     = 0;     ///< 最大电机输出 0~1
    bool actuator_saturated  = false; ///< 执行器饱和

    // 通信状态
    TimeUs last_heartbeat_ts = 0;     ///< 最后心跳时间戳
    bool ground_link_ok      = true;  ///< 地面链路状态

    // 能源状态
    f32 battery_percent      = 100.0f;
    f64 helium_pressure_pa   = 101325.0;
    f64 gas_buoyancy_n       = 0;
    f64 weight_n             = 0;
    f64 buoyancy_margin_pct  = 0;     ///< 浮力裕度百分比

    // 结构状态
    f32 tilt_rad             = 0;     ///< 倾斜角
    f32 vibration_level      = 0;     ///< 振动水平
    f32 max_tilt_rad         = 0.52f; ///< 最大允许倾斜
    f32 max_vibration        = 5.0f;  ///< 最大允许振动
};

/// 基类：故障检测器
class FaultDetector {
public:
    virtual ~FaultDetector() = default;
    virtual FaultLevel detect(const DetectorContext& ctx) = 0;
    virtual void reset() = 0;
    virtual const char* name() const = 0;
};

/// 传感器故障检测器
class SensorFaultDetector : public FaultDetector {
public:
    struct Config {
        TimeUs imu_timeout_us      = 50000;   ///< IMU超时50ms
        TimeUs gps_timeout_us      = 2000000; ///< GPS超时2s
        TimeUs baro_timeout_us     = 200000;  ///< 气压计超时200ms
        f32 confidence_warn_thresh = 0.5f;    ///< 置信度告警阈值
        f32 confidence_crit_thresh = 0.2f;    ///< 置信度严重阈值
    };

    explicit SensorFaultDetector(Config cfg = Config{}) : cfg_(cfg) {}
    FaultLevel detect(const DetectorContext& ctx) override;
    void reset() override { last_level_ = FaultLevel::NONE; }
    const char* name() const override { return "SensorFault"; }

private:
    Config cfg_;
    FaultLevel last_level_ = FaultLevel::NONE;
};

/// 控制故障检测器
class ControlFaultDetector : public FaultDetector {
public:
    struct Config {
        f32 error_warn_rad      = 0.17f;  ///< 控制误差告警阈值 ~10度
        f32 error_crit_rad      = 0.35f;  ///< 控制误差严重阈值 ~20度
        f32 saturation_warn_pct = 0.9f;   ///< 执行器饱和告警 90%
        f32 saturation_crit_pct = 0.98f;  ///< 执行器饱和严重 98%
        f32 sustained_duration_s = 2.0f;  ///< 持续超限时间
    };

    explicit ControlFaultDetector(Config cfg = Config{}) : cfg_(cfg) {}
    FaultLevel detect(const DetectorContext& ctx) override;
    void reset() override { error_start_ts_ = 0; last_level_ = FaultLevel::NONE; }
    const char* name() const override { return "ControlFault"; }

private:
    Config cfg_;
    TimeUs error_start_ts_ = 0;
    FaultLevel last_level_ = FaultLevel::NONE;
};

/// 通信故障检测器
class CommFaultDetector : public FaultDetector {
public:
    struct Config {
        TimeUs heartbeat_timeout_warn_us  = 3000000;  ///< 心跳超时告警 3s
        TimeUs heartbeat_timeout_crit_us  = 10000000; ///< 心跳超时严重 10s
    };

    explicit CommFaultDetector(Config cfg = Config{}) : cfg_(cfg) {}
    FaultLevel detect(const DetectorContext& ctx) override;
    void reset() override { last_level_ = FaultLevel::NONE; }
    const char* name() const override { return "CommFault"; }

private:
    Config cfg_;
    FaultLevel last_level_ = FaultLevel::NONE;
};

/// 动力故障检测器
class PowerFaultDetector : public FaultDetector {
public:
    struct Config {
        f32 battery_warn_pct        = 30.0f;
        f32 battery_crit_pct        = 15.0f;
        f64 helium_pressure_warn_pa = 110000.0;  ///< ~1.085atm
        f64 helium_pressure_crit_pa = 120000.0;  ///< ~1.18atm
        f64 buoyancy_margin_warn_pct = 10.0;     ///< 浮力裕度告警
        f64 buoyancy_margin_crit_pct = 5.0;      ///< 浮力裕度严重
    };

    explicit PowerFaultDetector(Config cfg = Config{}) : cfg_(cfg) {}
    FaultLevel detect(const DetectorContext& ctx) override;
    void reset() override { last_level_ = FaultLevel::NONE; }
    const char* name() const override { return "PowerFault"; }

private:
    Config cfg_;
    FaultLevel last_level_ = FaultLevel::NONE;
};

/// 结构故障检测器
class StructFaultDetector : public FaultDetector {
public:
    struct Config {
        f32 tilt_warn_rad    = 0.35f;   ///< 倾斜告警 ~20度
        f32 tilt_crit_rad    = 0.52f;   ///< 倾斜严重 ~30度
        f32 vibration_warn   = 3.0f;    ///< 振动告警
        f32 vibration_crit   = 5.0f;    ///< 振动严重
    };

    explicit StructFaultDetector(Config cfg = Config{}) : cfg_(cfg) {}
    FaultLevel detect(const DetectorContext& ctx) override;
    void reset() override { last_level_ = FaultLevel::NONE; }
    const char* name() const override { return "StructFault"; }

private:
    Config cfg_;
    FaultLevel last_level_ = FaultLevel::NONE;
};

} // namespace FlyteOS::Safety
