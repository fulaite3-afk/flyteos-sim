/**
 * @file system_manager.cpp
 * @brief 系统管理器 v2.0 实现：分层控制循环
 * @company 武汉福莱特航空科技有限公司
 * @version 2.0.0
 */

#include "system_manager.hpp"
#include <cstdio>
#include <cmath>
#include <algorithm>

namespace FlyteOS::Core {

SystemManager::SystemManager(Config cfg) : cfg_(cfg) {}

const char* SystemManager::stateStr() const {
    static const char* names[] = {
        "BOOT", "INIT", "READY", "RUNNING", "ERROR", "SHUTDOWN"
    };
    return names[static_cast<int>(state_)];
}

Error SystemManager::init() {
    if (state_ != State::BOOT) {
        return Error{ErrorKind::SystemInitFailed, 1, "Not in BOOT state", __FILE__, now_us()};
    }
    state_ = State::INIT;
    boot_ts_ = now_us();

    auto err = initSubsystems();
    if (err.is_err()) {
        state_ = State::ERROR;
        return err;
    }

    state_ = State::READY;
    return Error::ok();
}

Error SystemManager::initSubsystems() {
    // 初始化气囊
    gas_cell_.initialize(0.95, cfg_.aircraft_mass_kg);

    // 重置控制器
    ekf_.reset();
    pos_ctrl_.reset();
    vel_ctrl_.reset();
    att_ctrl_.reset();
    executor_.reset();

    // 发布初始飞行状态
    Bus::FlyteBus::publish<Bus::MsgFlightState>(
        Bus::MsgFlightState{FlightState::DISARMED, now_us()}
    );

    step_count_ = 0;
    last_att_cmd_ = AttitudeCmd{};
    return Error::ok();
}

Error SystemManager::step(f32 dt) {
    if (state_ == State::ERROR || state_ == State::SHUTDOWN) {
        return Error{ErrorKind::ControlLoopFailure, 0, "System not running", __FILE__, now_us()};
    }

    if (state_ == State::READY) {
        state_ = State::RUNNING;
    }

    return runControlLoop(dt);
}

// ════════════════════════════════════════════════════════════════
//  主控制循环：基于400Hz分频
// ════════════════════════════════════════════════════════════════

Error SystemManager::runControlLoop(f32 dt) {
    step_count_++;

    // 400Hz: 姿态控制
    runAttitudeControl(dt);

    // 200Hz: EKF估计
    if (step_count_ % EKF_DIV == 0) {
        runEstimation(dt * EKF_DIV);
    }

    // 50Hz: 位置控制 + 浮力执行器
    if (step_count_ % POS_CTRL_DIV == 0) {
        runPositionControl(dt * POS_CTRL_DIV);
        runBuoyancyExecutor(dt * POS_CTRL_DIV);
    }

    // 10Hz: 浮力优化器 + 安全检查 + 导航
    if (step_count_ % OPTIMIZER_DIV == 0) {
        runBuoyancyOptimizer(dt * OPTIMIZER_DIV);
        runSafetyCheck(dt * OPTIMIZER_DIV);
        runNavigation(dt * OPTIMIZER_DIV);
    }

    // 1Hz: 浮力规划器
    if (step_count_ % PLANNER_DIV == 0) {
        runBuoyancyPlanner(dt * PLANNER_DIV);
    }

    return Error::ok();
}

// ════════════════════════════════════════════════════════════════
//  EKF 估计 (200Hz)
// ════════════════════════════════════════════════════════════════

void SystemManager::runEstimation(f32 dt) {
    auto sub_imu  = Bus::FlyteBus::subscribe<Bus::MsgImuRaw>();
    auto sub_gps  = Bus::FlyteBus::subscribe<Bus::MsgGpsRaw>();
    auto sub_baro = Bus::FlyteBus::subscribe<Bus::MsgBaro>();

    if (!sub_imu.has()) return;
    const auto& imu = *sub_imu.get();

    // 构造 EKF 输入
    IMURawData imu_data;
    imu_data.gyro[0]  = imu.gyro[0];
    imu_data.gyro[1]  = imu.gyro[1];
    imu_data.gyro[2]  = imu.gyro[2];
    imu_data.accel[0] = imu.accel[0];
    imu_data.accel[1] = imu.accel[1];
    imu_data.accel[2] = imu.accel[2];
    imu_data.mag[0]   = imu.mag[0];
    imu_data.mag[1]   = imu.mag[1];
    imu_data.mag[2]   = imu.mag[2];
    imu_data.ts       = imu.ts;

    Estimation::FlyteEKF::Estimate est;

    if (sub_gps.has() && sub_gps.get()->fix > 0) {
        const auto& gps = *sub_gps.get();
        GPSRawData gps_data;
        gps_data.lat       = gps.lat;
        gps_data.lon       = gps.lon;
        gps_data.alt       = gps.alt_msl;
        gps_data.vel_ned[0] = gps.vel_ned[0];
        gps_data.vel_ned[1] = gps.vel_ned[1];
        gps_data.vel_ned[2] = gps.vel_ned[2];
        gps_data.hdop      = gps.hdop;
        gps_data.fix       = gps.fix;
        gps_data.ts        = gps.ts;
        est = ekf_.updateWithGPS(imu_data, gps_data);
    } else {
        est = ekf_.update(imu_data);
    }

    // 气压计更新
    if (sub_baro.has()) {
        est = ekf_.updateBaro(*sub_baro.get());
    }

    // 发布姿态估计到 FlyteBus
    Bus::FlyteBus::publish<Bus::MsgAttitudeEstimate>(
        Bus::MsgAttitudeEstimate{
            est.euler_rad.x, est.euler_rad.y, est.euler_rad.z,
            0, 0, 0,  // roll/pitch/yaw rate（EKF不直接输出）
            est.altitude_m,
            est.gyro_bias.x, est.gyro_bias.y, est.gyro_bias.z,
            est.accel_bias_x, est.accel_bias_y,
            est.confidence_att, est.confidence_pos, est.confidence_vel,
            est.ts
        }
    );

    // 发布位置估计
    Bus::FlyteBus::publish<Bus::MsgPositionEstimate>(
        Bus::MsgPositionEstimate{
            est.position_ned.x, est.position_ned.y, est.position_ned.z,
            est.velocity_ned.x, est.velocity_ned.y, est.velocity_ned.z,
            0, 0,  // sigma 由 EKF 内部计算
            est.ts
        }
    );
}

// ════════════════════════════════════════════════════════════════
//  位置控制 (50Hz)
// ════════════════════════════════════════════════════════════════

void SystemManager::runPositionControl(f32 dt) {
    if (!fsm_.isFlying()) return;

    auto sub_pos = Bus::FlyteBus::subscribe<Bus::MsgPositionEstimate>();

    // 目标位置（简化：悬停于当前位置或航点导航目标）
    NEDPosition target;
    if (sub_pos.has()) {
        target.north = sub_pos.get()->north_m;
        target.east  = sub_pos.get()->east_m;
        target.down  = sub_pos.get()->down_m;
    }

    NEDPosition current;
    if (sub_pos.has()) {
        current.north = sub_pos.get()->north_m;
        current.east  = sub_pos.get()->east_m;
        current.down  = sub_pos.get()->down_m;
    }

    NEDVelocity vel;
    if (sub_pos.has()) {
        vel.vn = sub_pos.get()->vn_ms;
        vel.ve = sub_pos.get()->ve_ms;
        vel.vd = sub_pos.get()->vd_ms;
    }

    VelocityCmd vel_cmd = pos_ctrl_.update(target, current, vel, dt);

    // 获取当前偏航角
    f32 yaw = 0;
    auto sub_att = Bus::FlyteBus::subscribe<Bus::MsgAttitudeEstimate>();
    if (sub_att.has()) {
        yaw = sub_att.get()->yaw_rad;
    }

    last_att_cmd_ = vel_ctrl_.update(vel_cmd, vel, yaw, dt);
}

// ════════════════════════════════════════════════════════════════
//  姿态控制 (400Hz)
// ════════════════════════════════════════════════════════════════

void SystemManager::runAttitudeControl(f32 dt) {
    // 状态机事件处理
    auto sub_rc = Bus::FlyteBus::subscribe<Bus::MsgRcInput>();
    if (sub_rc.has()) {
        const auto& rc = *sub_rc.get();
        if (rc.arm)     fsm_.handleEvent(Control::FlightStateMachine::Event::ARM);
        if (rc.takeoff) fsm_.handleEvent(Control::FlightStateMachine::Event::TAKEOFF);
        if (rc.land)    fsm_.handleEvent(Control::FlightStateMachine::Event::LAND);
        if (rc.emergency) fsm_.handleEvent(Control::FlightStateMachine::Event::EMERGENCY);
    }

    // 发布飞行状态
    Bus::FlyteBus::publish<Bus::MsgFlightState>(
        Bus::MsgFlightState{fsm_.state(), now_us()}
    );

    if (!fsm_.isFlying()) {
        Bus::FlyteBus::publish<Bus::MsgActuatorOutput>(Bus::MsgActuatorOutput{});
        return;
    }

    // 构造姿态指令（RC直控模式）
    AttitudeCmd cmd = last_att_cmd_;
    if (sub_rc.has()) {
        const auto& rc = *sub_rc.get();
        if (rc.throttle > 0.01f) {
            cmd.roll   = rc.roll * 0.35f;
            cmd.pitch  = rc.pitch * 0.35f;
            cmd.thrust = rc.throttle;
        }
    }

    // 获取EKF估计
    auto sub_att = Bus::FlyteBus::subscribe<Bus::MsgAttitudeEstimate>();
    Attitude::AttitudeEstimator::Estimate est;
    if (sub_att.has()) {
        const auto& a = *sub_att.get();
        est.euler_rad = {a.roll_rad, a.pitch_rad, a.yaw_rad};
    }

    // 获取浮力状态
    auto sub_gas = Bus::FlyteBus::subscribe<Bus::MsgGasCellState>();
    Power::HeliumBuoyancy::Status buoy_status;
    f32 gas_buoyancy_n = 0;
    if (sub_gas.has()) {
        const auto& g = *sub_gas.get();
        buoy_status.buoyancy_ratio = static_cast<f32>(g.buoyancy_ratio);
        buoy_status.lift_force_n   = static_cast<f32>(g.buoyancy_n);
        gas_buoyancy_n = static_cast<f32>(g.buoyancy_n);
    }

    ActuatorOutput act_out = att_ctrl_.update(cmd, est, buoy_status, gas_buoyancy_n, dt);

    // 发布执行器输出到 FlyteBus
    Bus::MsgActuatorOutput msg_act;
    for (int i = 0; i < 4; i++) msg_act.motor[i] = act_out.motor[i];
    msg_act.thrust_n       = act_out.thrust_n;
    msg_act.vent_open      = act_out.vent_open;
    msg_act.pump_01        = act_out.pump_01;
    msg_act.ts             = now_us();
    Bus::FlyteBus::publish<Bus::MsgActuatorOutput>(msg_act);
}

// ════════════════════════════════════════════════════════════════
//  浮力规划器 (1Hz)
// ════════════════════════════════════════════════════════════════

void SystemManager::runBuoyancyPlanner(f32 dt) {
    (void)dt;

    FlightPhase phase = determineFlightPhase();

    // 从 GasCell 获取气囊数据
    const auto& gs = gas_cell_.state();
    f64 gas_buoyancy_n  = gs.buoyancy_n;
    f64 gas_volume_m3   = gs.volume_m3;
    f64 gas_pressure_pa = gs.pressure_pa;
    f64 weight_n        = cfg_.aircraft_mass_kg * 9.80665;

    // 从 FlyteBus 获取风速和电量
    f32 wind_speed_ms = 0;
    auto sub_env = Bus::FlyteBus::subscribe<Bus::MsgEnvironment>();
    if (sub_env.has()) {
        const auto& e = *sub_env.get();
        f64 wn = e.wind_n_ms;
        f64 we = e.wind_e_ms;
        wind_speed_ms = static_cast<f32>(std::sqrt(wn * wn + we * we));
    }

    f32 battery_pct = 100;
    auto sub_bat = Bus::FlyteBus::subscribe<Bus::MsgBattery>();
    if (sub_bat.has()) {
        battery_pct = sub_bat.get()->remaining_pct;
    }

    // 导航状态
    NavPhase nav_state = NavPhase::IDLE;
    auto sub_nav = Bus::FlyteBus::subscribe<Bus::MsgNavState>();
    if (sub_nav.has()) {
        nav_state = sub_nav.get()->state;
    }

    planner_.update(phase, gas_buoyancy_n, gas_volume_m3, gas_pressure_pa,
                    weight_n, nav_state, wind_speed_ms, battery_pct);
}

// ════════════════════════════════════════════════════════════════
//  浮力优化器 (10Hz)
// ════════════════════════════════════════════════════════════════

void SystemManager::runBuoyancyOptimizer(f32 dt) {
    (void)dt;

    auto sub_plan = Bus::FlyteBus::subscribe<Bus::MsgBuoyancyPlan>();
    if (!sub_plan.has()) return;
    const auto& plan = *sub_plan.get();

    const auto& gs = gas_cell_.state();
    f64 current_buoyancy_n = gs.buoyancy_n;
    f64 current_volume_m3  = gs.volume_m3;
    f64 max_volume_m3      = gas_cell_.config().max_volume_m3;
    f64 weight_n           = cfg_.aircraft_mass_kg * 9.80665;

    // 下降率（从EKF速度获取）
    f32 descent_rate_ms = 0;
    auto sub_pos = Bus::FlyteBus::subscribe<Bus::MsgPositionEstimate>();
    if (sub_pos.has()) {
        descent_rate_ms = -sub_pos.get()->vd_ms;  // NED: down为正，下降率取反
    }

    // 风速
    f32 wind_speed_ms = 0;
    auto sub_env = Bus::FlyteBus::subscribe<Bus::MsgEnvironment>();
    if (sub_env.has()) {
        const auto& e = *sub_env.get();
        wind_speed_ms = static_cast<f32>(std::sqrt(e.wind_n_ms * e.wind_n_ms +
                                                     e.wind_e_ms * e.wind_e_ms));
    }

    optimizer_.update(plan, current_buoyancy_n, current_volume_m3,
                      max_volume_m3, weight_n, descent_rate_ms, wind_speed_ms);
}

// ════════════════════════════════════════════════════════════════
//  浮力执行器 (50Hz)
// ════════════════════════════════════════════════════════════════

void SystemManager::runBuoyancyExecutor(f32 dt) {
    auto sub_cmd = Bus::FlyteBus::subscribe<Bus::MsgBuoyancyCmd>();
    if (!sub_cmd.has()) return;

    // 应急降落检查：直接驱动气囊放气
    if (fsm_.state() == FlightState::EMERGENCY_LANDING) {
        f64 weight_n = cfg_.aircraft_mass_kg * 9.80665;
        auto emer_cmd = safety_.getEmergencyBuoyancyCmd(
            gas_cell_.state().buoyancy_n, weight_n, dt);
        gas_cell_.setVentOpen(static_cast<f64>(emer_cmd.target_buoyancy_n > 0 ? 0.8 : 0.0));
        gas_cell_.setPumpActive(0.0);
        return;
    }

    const auto& cmd = *sub_cmd.get();
    const auto& gs  = gas_cell_.state();
    f32 current_buoyancy_n = static_cast<f32>(gs.buoyancy_n);

    Bus::MsgBuoyancyActuator act = executor_.update(cmd, current_buoyancy_n, dt);

    // 驱动气囊执行器
    gas_cell_.setVentOpen(static_cast<f64>(act.vent_open));
    gas_cell_.setPumpActive(static_cast<f64>(act.pump_01));
}

// ════════════════════════════════════════════════════════════════
//  安全检查 (10Hz)
// ════════════════════════════════════════════════════════════════

void SystemManager::runSafetyCheck(f32 dt) {
    Safety::DetectorContext ctx = buildDetectorContext();
    Bus::MsgFaultReport report = safety_.update(ctx, dt);
    Bus::FlyteBus::publish<Bus::MsgFaultReport>(report);

    // CRITICAL 自动触发应急降落
    if (report.fault_level == FaultLevel::CRITICAL ||
        report.fault_level == FaultLevel::FATAL) {
        if (fsm_.isFlying()) {
            fsm_.handleEvent(Control::FlightStateMachine::Event::EMERGENCY);
        }
    }
}

// ════════════════════════════════════════════════════════════════
//  导航 (10Hz)
// ════════════════════════════════════════════════════════════════

void SystemManager::runNavigation(f32 dt) {
    if (!fsm_.isFlying()) return;

    auto sub_pos = Bus::FlyteBus::subscribe<Bus::MsgPositionEstimate>();
    NEDPosition current;
    if (sub_pos.has()) {
        current.north = sub_pos.get()->north_m;
        current.east  = sub_pos.get()->east_m;
        current.down  = sub_pos.get()->down_m;
    }

    auto nav_out = navigator_.update(current, dt);

    // 发布导航状态
    f32 wind_speed_ms = 0;
    f32 wind_heading_rad = 0;
    auto sub_env = Bus::FlyteBus::subscribe<Bus::MsgEnvironment>();
    if (sub_env.has()) {
        const auto& e = *sub_env.get();
        wind_speed_ms = static_cast<f32>(std::sqrt(e.wind_n_ms * e.wind_n_ms +
                                                     e.wind_e_ms * e.wind_e_ms));
        wind_heading_rad = static_cast<f32>(std::atan2(e.wind_e_ms, e.wind_n_ms));
    }

    f32 ground_speed = 0;
    if (sub_pos.has()) {
        f32 vn = sub_pos.get()->vn_ms;
        f32 ve = sub_pos.get()->ve_ms;
        ground_speed = std::sqrt(vn * vn + ve * ve);
    }

    Bus::FlyteBus::publish<Bus::MsgNavState>(
        Bus::MsgNavState{
            Navigation::toNavPhase(nav_out.state),
            nav_out.bearing_rad,
            ground_speed,
            wind_heading_rad,
            wind_speed_ms,
            nav_out.dist_to_wp > 0 && sub_pos.has() && sub_pos.get()->vd_ms < -0.5f,
            nav_out.dist_to_wp > 0 && sub_pos.has() && sub_pos.get()->vd_ms > 0.5f,
            now_us()
        }
    );
}

// ════════════════════════════════════════════════════════════════
//  辅助方法
// ════════════════════════════════════════════════════════════════

FlightPhase SystemManager::determineFlightPhase() const {
    FlightState fs = fsm_.state();

    switch (fs) {
    case FlightState::DISARMED:
    case FlightState::STANDBY:
        return FlightPhase::GROUND;
    case FlightState::TAKING_OFF:
        return FlightPhase::CLIMBING;
    case FlightState::IN_FLIGHT:
    case FlightState::WAYPOINT_NAV: {
        // 基于垂直速度判断
        auto sub_pos = Bus::FlyteBus::subscribe<Bus::MsgPositionEstimate>();
        if (sub_pos.has()) {
            f32 vd = sub_pos.get()->vd_ms;
            if (vd < -0.5f)   return FlightPhase::CLIMBING;
            if (vd > 0.5f)    return FlightPhase::DESCENDING;
        }
        return FlightPhase::CRUISING;
    }
    case FlightState::HOVERING:
        return FlightPhase::HOVERING;
    case FlightState::LANDING:
        return FlightPhase::LANDING;
    case FlightState::EMERGENCY_LANDING:
    case FlightState::FAILSAFE:
        return FlightPhase::EMERGENCY;
    default:
        return FlightPhase::GROUND;
    }
}

Safety::DetectorContext SystemManager::buildDetectorContext() const {
    Safety::DetectorContext ctx;
    ctx.current_ts = now_us();

    // ── EKF 传感器状态 ──
    const auto& est = ekf_.last();
    ctx.ekf_confidence_att = est.confidence_att;
    ctx.ekf_confidence_pos = est.confidence_pos;
    ctx.ekf_confidence_vel = est.confidence_vel;
    ctx.last_imu_ts  = est.ts;

    auto sub_gps = Bus::FlyteBus::subscribe<Bus::MsgGpsRaw>();
    if (sub_gps.has()) ctx.last_gps_ts = sub_gps.get()->ts;

    auto sub_baro = Bus::FlyteBus::subscribe<Bus::MsgBaro>();
    if (sub_baro.has()) ctx.last_baro_ts = sub_baro.get()->ts;

    // ── 控制状态 ──
    ctx.roll_error  = std::fabs(last_att_cmd_.roll  - est.euler_rad.x);
    ctx.pitch_error = std::fabs(last_att_cmd_.pitch - est.euler_rad.y);
    ctx.yaw_error   = std::fabs(last_att_cmd_.yaw   - est.euler_rad.z);

    auto sub_act = Bus::FlyteBus::subscribe<Bus::MsgActuatorOutput>();
    if (sub_act.has()) {
        f32 max_m = 0;
        for (int i = 0; i < 4; i++) {
            max_m = std::max(max_m, sub_act.get()->motor[i]);
        }
        ctx.max_motor_output = max_m;
        ctx.actuator_saturated = (max_m > 0.95f);
    }

    // ── 能源状态 ──
    auto sub_bat = Bus::FlyteBus::subscribe<Bus::MsgBattery>();
    if (sub_bat.has()) {
        ctx.battery_percent = sub_bat.get()->remaining_pct;
    }

    const auto& gs = gas_cell_.state();
    ctx.helium_pressure_pa = gs.pressure_pa;
    ctx.gas_buoyancy_n     = gs.buoyancy_n;
    ctx.weight_n           = cfg_.aircraft_mass_kg * 9.80665;
    if (ctx.weight_n > 0) {
        ctx.buoyancy_margin_pct = (ctx.gas_buoyancy_n - ctx.weight_n * 0.7) / ctx.weight_n * 100.0;
    }

    // ── 结构状态 ──
    ctx.tilt_rad = std::sqrt(est.euler_rad.x * est.euler_rad.x +
                              est.euler_rad.y * est.euler_rad.y);
    // 振动水平（简化：取陀螺噪声标准差）
    ctx.vibration_level = std::sqrt(
        est.gyro_bias.x * est.gyro_bias.x +
        est.gyro_bias.y * est.gyro_bias.y +
        est.gyro_bias.z * est.gyro_bias.z
    ) * 10.0f;  // 放大因子

    return ctx;
}

Error SystemManager::shutdown() {
    state_ = State::SHUTDOWN;
    return Error::ok();
}

} // namespace FlyteOS::Core
