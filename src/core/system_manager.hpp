#pragma once
/**
 * @file system_manager.hpp
 * @brief 系统管理器 v2.0：分层控制循环 + 三层层叠浮力控制 + FlyteSafe
 * @company 武汉福莱特航空科技有限公司
 * @version 2.0.0
 *
 * 分层运行频率：
 *   1Hz:  runBuoyancyPlanner
 *   10Hz: runBuoyancyOptimizer + runSafetyCheck + runNavigation
 *   50Hz: runPositionControl + runBuoyancyExecutor
 *   200Hz: runEstimation
 *   400Hz: runAttitudeControl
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

namespace FlyteOS::Core {

class SystemManager {
public:
    struct Config {
        f32 loop_rate_hz        = 400.0f;   // 主循环频率
        f32 watchdog_timeout_s  = 0.5f;     // 看门狗超时
        bool enable_logging     = true;
        f32 aircraft_mass_kg    = 12.0f;    // 飞行器质量
    };

    enum class State : u8 {
        BOOT,
        INIT,
        READY,
        RUNNING,
        ERROR,
        SHUTDOWN
    };

    explicit SystemManager(Config cfg);
    SystemManager() : SystemManager(Config{}) {}

    Error init();
    Error step(f32 dt);
    Error shutdown();

    State state() const { return state_; }
    const char* stateStr() const;

    // ── 子系统访问 ──
    Estimation::FlyteEKF&              ekf()       { return ekf_; }
    Control::FlightStateMachine&       fsm()       { return fsm_; }
    Control::PositionController&       posCtrl()   { return pos_ctrl_; }
    Control::VelocityController&       velCtrl()   { return vel_ctrl_; }
    Control::AttitudeController&       attCtrl()   { return att_ctrl_; }
    Buoyancy::BuoyancyPlanner&         planner()   { return planner_; }
    Buoyancy::BuoyancyOptimizer&       optimizer() { return optimizer_; }
    Buoyancy::BuoyancyExecutor&        executor()  { return executor_; }
    Power::GasCell&                    gasCell()   { return gas_cell_; }
    Power::HeliumBuoyancy&             buoyancy()  { return buoyancy_; }
    Power::SolarMPPT&                  solar()     { return solar_; }
    Power::ThermalPredictor&           thermal()   { return thermal_; }
    Navigation::WaypointNavigator&     navigator() { return navigator_; }
    Safety::FlyteSafe&                 safety()    { return safety_; }

private:
    Config cfg_;
    State  state_ = State::BOOT;
    TimeUs boot_ts_ = 0;
    u64    step_count_ = 0;

    // ── 频率分频常量（基于400Hz主循环）──
    static constexpr u64 EKF_DIV       = 2;    // 200Hz
    static constexpr u64 POS_CTRL_DIV  = 8;    // 50Hz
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
    Power::HeliumBuoyancy             buoyancy_;
    Power::SolarMPPT                  solar_;
    Power::ThermalPredictor           thermal_;
    Navigation::WaypointNavigator     navigator_;
    Safety::FlyteSafe                 safety_;

    // ── 上一拍姿态指令 ──
    AttitudeCmd last_att_cmd_;

    // ── 初始化 ──
    Error initSubsystems();

    // ── 分层运行方法 ──
    Error runControlLoop(f32 dt);
    void runEstimation(f32 dt);
    void runPositionControl(f32 dt);
    void runAttitudeControl(f32 dt);
    void runBuoyancyPlanner(f32 dt);
    void runBuoyancyOptimizer(f32 dt);
    void runBuoyancyExecutor(f32 dt);
    void runSafetyCheck(f32 dt);
    void runNavigation(f32 dt);

    // ── 辅助方法 ──
    FlightPhase determineFlightPhase() const;
    Safety::DetectorContext buildDetectorContext() const;
};

} // namespace FlyteOS::Core
