#pragma once
/**
 * @file sitl_manager.hpp
 * @brief SITL(Software-In-The-Loop)仿真管理器 v2.0
 *
 * 将飞控各模块通过FlyteBus串联，形成完整仿真闭环：
 *
 *   传感器注入 → EKF估计 → 飞行控制 → 混控输出 → 物理引擎推进 → 传感器注入
 *        ↑                                                                    ↓
 *        └────────────────── FlyteBus 消息总线 ──────────────────────────────┘
 *
 *   + 三层层叠浮力控制：Planner(1Hz) → Optimizer(10Hz) → Executor(50Hz)
 *   + FlyteSafe 五维故障检测 + 氦气泄漏 + 应急降落
 *
 * 仿真频率（基于400Hz主循环）：
 *   - 飞控内环：400Hz（姿态/混控）
 *   - EKF估计：200Hz
 *   - 位置控制：50Hz
 *   - 浮力执行器：50Hz
 *   - 环境/气囊：50Hz
 *   - 浮力优化器：10Hz
 *   - 安全检查：10Hz
 *   - 导航：10Hz
 *   - 浮力规划器：1Hz
 */

#include "../../include/flyteos_types.hpp"
#include "../../include/flyteos_types_v2.hpp"
#include "../bus/flytebus.hpp"
#include "../estimation/flyte_ekf.hpp"
#include "../flight_control/flight_controller.hpp"
#include "../power/helium_buoyancy.hpp"
#include "../power/gas_cell.hpp"
#include "../power/solar_mppt.hpp"
#include "../power/thermal_predictor.hpp"
#include "../navigation/waypoint_navigator.hpp"
#include "../safety/flyte_safe.hpp"
#include "../buoyancy/buoyancy_planner.hpp"
#include "../buoyancy/buoyancy_optimizer.hpp"
#include "../buoyancy/buoyancy_executor.hpp"
#include <cstdio>
#include <cmath>

namespace FlyteOS::Sim {

class SITLManager {
public:
    struct Config {
        // 仿真时间
        f32 sim_dt            = 0.0025f;    // 仿真步长 2.5ms = 400Hz
        f32 realtime_factor   = 1.0f;       // 实时倍速

        // 物理引擎
        f32 aircraft_mass_kg  = 12.0f;
        f32 max_thrust_n      = 60.0f;
        f32 drag_coefficient  = 0.5f;
        f32 launch_altitude_m = 0.0f;

        // 气囊
        Power::GasCell::Config gas_cell_cfg = {};

        // 传感器噪声
        f32 gyro_noise_rads   = 0.01f;
        f32 accel_noise_ms2   = 0.05f;
        f32 gps_noise_m       = 2.0f;
        f32 baro_noise_m      = 0.5f;

        // 环境
        f64 wind_n_ms         = 0;
        f64 wind_e_ms         = 0;
        f64 solar_elevation_rad = 0.5;  // 太阳仰角 ~28.6°
        f64 solar_irradiance_wm2 = 800; // W/m²
    };

    /// 仿真状态快照（用于遥测输出）
    struct TelemetrySnapshot {
        // 位置/速度
        f32 pos_n = 0, pos_e = 0, pos_d = 0;
        f32 vel_n = 0, vel_e = 0, vel_d = 0;

        // 姿态
        f32 roll_rad = 0, pitch_rad = 0, yaw_rad = 0;

        // 飞控
        FlightState flight_state = FlightState::DISARMED;
        f32 motor[4] = {};
        f32 thrust_n = 0;

        // 浮力
        f64 buoyancy_n    = 0;
        f64 buoyancy_ratio = 0;
        f64 gas_volume_m3 = 0;
        f64 gas_temp_k    = 0;
        f64 gas_pressure_pa = 0;
        f64 vent_open     = 0;
        f64 pump_active   = 0;

        // 电池
        f32 battery_pct = 100;

        // 仿真
        f64 sim_time_s    = 0;
        u64  step_count   = 0;
    };

    explicit SITLManager(Config cfg);
    SITLManager() : SITLManager(Config{}) {}

    /// 初始化仿真
    Error init();

    /// 推进一步仿真
    Error step();

    /// 发送遥控指令
    void setRcInput(const Bus::MsgRcInput& rc);

    /// 获取遥测快照
    TelemetrySnapshot telemetry() const;

    /// 重置仿真
    void reset();

    // 状态查询
    f64 simTime() const { return sim_time_s_; }
    u64  stepCount() const { return step_count_; }
    bool isRunning() const { return running_; }

private:
    Config cfg_;
    bool  running_ = false;
    f64   sim_time_s_ = 0;
    u64   step_count_ = 0;

    // ── 物理状态 ──
    struct PhysicsState {
        f32 pos_n = 0, pos_e = 0, pos_d = 0;  // NED
        f32 vel_n = 0, vel_e = 0, vel_d = 0;
        f32 roll = 0, pitch = 0, yaw = 0;       // rad
    } physics_;

    // ── 频率分频常量（基于400Hz主循环）──
    static constexpr u64 EKF_DIV       = 2;    // 200Hz
    static constexpr u64 POS_CTRL_DIV  = 8;    // 50Hz
    static constexpr u64 ENV_DIV       = 8;    // 50Hz
    static constexpr u64 OPTIMIZER_DIV = 40;   // 10Hz
    static constexpr u64 PLANNER_DIV   = 400;  // 1Hz

    // ── 子系统实例 ──
    Estimation::FlyteEKF              ekf_;
    Control::FlightStateMachine       fsm_;
    Control::PositionController       pos_ctrl_;
    Control::VelocityController       vel_ctrl_;
    Control::AttitudeController       att_ctrl_;
    Buoyancy::BuoyancyPlanner         planner_;
    Buoyancy::BuoyancyOptimizer       optimizer_;
    Buoyancy::BuoyancyExecutor        executor_;
    Power::GasCell                    gas_cell_;
    Power::HeliumBuoyancy             buoyancy_ctrl_;
    Power::ThermalPredictor           thermal_;
    Safety::FlyteSafe                 flyte_safe_;
    Navigation::WaypointNavigator     navigator_;

    // ── 上一拍姿态指令 ──
    AttitudeCmd last_att_cmd_;

    // ── 仿真内部流程 ──
    void injectSensors();            // 生成仿真传感器数据 → FlyteBus
    void runEstimation();            // EKF 姿态/位置/速度估计
    void runPositionControl();       // 位置+速度控制 → 姿态指令
    void runAttitudeControl();       // 姿态控制 → 执行器输出
    void runBuoyancyPlanner();       // 浮力规划器 (1Hz)
    void runBuoyancyOptimizer();     // 浮力优化器 (10Hz)
    void runBuoyancyExecutor();      // 浮力执行器 (50Hz)
    void runGasCellUpdate();         // 气囊物理更新 (50Hz)
    void runSafetyCheck();           // FlyteSafe 安全检查 (10Hz)
    void runNavigation();            // 导航 (10Hz)
    void updateEnvironment();        // 环境更新 (50Hz)

    // ── 传感器模拟 ──
    Bus::MsgImuRaw  generateIMU();
    Bus::MsgGpsRaw  generateGPS();
    Bus::MsgBaro    generateBaro();
    void addNoise(f32* data, int count, f32 sigma);

    // ── 物理推进 ──
    void applyForces(f32 dt);

    // ── 辅助 ──
    FlightPhase determineFlightPhase() const;
    Safety::DetectorContext buildDetectorContext() const;

    // ── 指令 ──
    Bus::MsgRcInput rc_input_;
};

} // namespace FlyteOS::Sim
