/**
 * @file sitl_manager.cpp
 * @brief SITL仿真管理器 v2.0 实现 —— FlyteOS闭环仿真核心
 * @company 武汉福莱特航空科技有限公司
 * @version 2.0.0
 *
 * 数据流：
 *   RC输入 → FlyteBus(MsgRcInput)
 *   传感器注入 → FlyteBus(MsgImuRaw, MsgGpsRaw, MsgBaro)
 *   EKF估计 ← FlyteBus(MsgImuRaw, MsgGpsRaw, MsgBaro) → FlyteBus(MsgAttitudeEstimate, MsgPositionEstimate)
 *   浮力规划(1Hz) → FlyteBus(MsgBuoyancyPlan)
 *   浮力优化(10Hz) ← FlyteBus(MsgBuoyancyPlan) → FlyteBus(MsgBuoyancyCmd)
 *   浮力执行(50Hz) ← FlyteBus(MsgBuoyancyCmd) → FlyteBus(MsgBuoyancyActuator) → GasCell
 *   气囊更新(50Hz) → FlyteBus(MsgGasCellState)
 *   飞控三环 ← FlyteBus(MsgAttitudeEstimate, MsgGasCellState) → FlyteBus(MsgActuatorOutput)
 *   物理推进 ← FlyteBus(MsgActuatorOutput, MsgGasCellState) → 更新physics_
 *   安全检查(10Hz) ← buildDetectorContext → FlyteBus(MsgFaultReport)
 *   导航(10Hz) → FlyteBus(MsgNavState)
 */

#include "sitl_manager.hpp"
#include <algorithm>
#include <cstdlib>

namespace FlyteOS::Sim {

// ════════════════════════════════════════════════════════════════
//  构造/初始化
// ════════════════════════════════════════════════════════════════

SITLManager::SITLManager(Config cfg) : cfg_(cfg) {}

Error SITLManager::init() {
    // 1. 清空FlyteBus
    Bus::FlyteBus::reset();

    // 2. 初始化物理状态
    physics_ = {};
    physics_.pos_d = -cfg_.launch_altitude_m;

    // 3. 初始化气囊
    gas_cell_ = Power::GasCell(cfg_.gas_cell_cfg);
    gas_cell_.initialize(0.95, cfg_.aircraft_mass_kg);

    // 4. 初始化EKF
    ekf_.reset();

    // 5. 重置飞控
    pos_ctrl_.reset();
    vel_ctrl_.reset();
    att_ctrl_.reset();

    // 6. 重置浮力控制器
    executor_.reset();

    // 7. 发布初始状态
    Bus::FlyteBus::publish<Bus::MsgFlightState>(
        Bus::MsgFlightState{FlightState::DISARMED, now_us()}
    );
    Bus::FlyteBus::publish<Bus::MsgEnvironment>(
        Bus::MsgEnvironment{
            cfg_.launch_altitude_m, 288.15, 101325.0,
            cfg_.wind_n_ms, cfg_.wind_e_ms, 0,
            cfg_.solar_elevation_rad, cfg_.solar_irradiance_wm2,
            now_us()
        }
    );
    Bus::FlyteBus::publish<Bus::MsgBattery>(
        Bus::MsgBattery{22.2f, 0.0f, 100.0f, now_us()}
    );

    sim_time_s_ = 0;
    step_count_ = 0;
    last_att_cmd_ = AttitudeCmd{};
    running_ = true;

    printf("[SITL v2.0] Initialized: mass=%.1fkg, gas_cell=%.0fm³, B/W=0.95\n"
           "  EKF+Planner+Optimizer+Executor+FlyteSafe enabled\n",
           cfg_.aircraft_mass_kg, cfg_.gas_cell_cfg.max_volume_m3);
    return Error::ok();
}

// ════════════════════════════════════════════════════════════════
//  主步进 —— 分层调度
// ════════════════════════════════════════════════════════════════

Error SITLManager::step() {
    if (!running_) {
        return Error{ErrorKind::ControlLoopFailure, 0, "SITL not running", __FILE__, now_us()};
    }

    f32 dt = cfg_.sim_dt;
    step_count_++;
    sim_time_s_ += dt;

    // 1. 环境更新（50Hz）
    if (step_count_ % ENV_DIV == 0) {
        updateEnvironment();
    }

    // 2. 传感器注入（400Hz）
    injectSensors();

    // 3. EKF 姿态估计（200Hz）
    if (step_count_ % EKF_DIV == 0) {
        runEstimation();
    }

    // 4. 气囊物理更新（50Hz）
    if (step_count_ % POS_CTRL_DIV == 0) {
        runGasCellUpdate();
    }

    // 5. 位置控制（50Hz）
    if (step_count_ % POS_CTRL_DIV == 0) {
        runPositionControl();
    }

    // 6. 浮力执行器（50Hz）
    if (step_count_ % POS_CTRL_DIV == 0) {
        runBuoyancyExecutor();
    }

    // 7. 姿态控制（400Hz）
    runAttitudeControl();

    // 8. 物理推进（400Hz）
    applyForces(dt);

    // 9. 浮力优化器（10Hz）
    if (step_count_ % OPTIMIZER_DIV == 0) {
        runBuoyancyOptimizer();
    }

    // 10. 安全检查（10Hz）
    if (step_count_ % OPTIMIZER_DIV == 0) {
        runSafetyCheck();
    }

    // 11. 导航（10Hz）
    if (step_count_ % OPTIMIZER_DIV == 0) {
        runNavigation();
    }

    // 12. 浮力规划器（1Hz）
    if (step_count_ % PLANNER_DIV == 0) {
        runBuoyancyPlanner();
    }

    return Error::ok();
}

// ════════════════════════════════════════════════════════════════
//  传感器注入
// ════════════════════════════════════════════════════════════════

Bus::MsgImuRaw SITLManager::generateIMU() {
    Bus::MsgImuRaw imu;

    // 角速度（简化模型）
    imu.gyro[0] = 0;
    imu.gyro[1] = 0;
    imu.gyro[2] = 0;

    // 线加速度
    f32 g = 9.81f;
    f32 thrust_n = 0;
    auto sub_act = Bus::FlyteBus::subscribe<Bus::MsgActuatorOutput>();
    if (sub_act.has()) {
        thrust_n = sub_act.get()->thrust_n;
    }

    f64 buoyancy_n = 0;
    auto sub_gas = Bus::FlyteBus::subscribe<Bus::MsgGasCellState>();
    if (sub_gas.has()) {
        buoyancy_n = sub_gas.get()->buoyancy_n;
    }

    f32 weight_n = cfg_.aircraft_mass_kg * g;
    f32 net_vertical_n = thrust_n + static_cast<f32>(buoyancy_n) - weight_n;

    imu.accel[0] = 0;
    imu.accel[1] = 0;
    imu.accel[2] = -net_vertical_n / cfg_.aircraft_mass_kg;

    imu.mag[0] = 20.0f;
    imu.mag[1] = 0.0f;
    imu.mag[2] = -40.0f;

    addNoise(imu.gyro, 3, cfg_.gyro_noise_rads);
    addNoise(imu.accel, 3, cfg_.accel_noise_ms2);

    imu.ts = now_us();
    return imu;
}

Bus::MsgGpsRaw SITLManager::generateGPS() {
    Bus::MsgGpsRaw gps;

    f64 ref_lat = 28.0;
    f64 ref_lon = 112.0;
    gps.lat = ref_lat + physics_.pos_n / 111320.0;
    gps.lon = ref_lon + physics_.pos_e / (111320.0 * cos(ref_lat * M_PI / 180.0));
    gps.alt_msl = -physics_.pos_d;

    gps.vel_ned[0] = physics_.vel_n;
    gps.vel_ned[1] = physics_.vel_e;
    gps.vel_ned[2] = physics_.vel_d;

    gps.hdop = 0.8f + (rand() % 100) / 100.0f * 0.4f;
    gps.fix = 5;
    gps.ts = now_us();
    return gps;
}

Bus::MsgBaro SITLManager::generateBaro() {
    Bus::MsgBaro baro;
    baro.altitude_m = -physics_.pos_d + ((rand() % 1000) - 500) / 1000.0f * cfg_.baro_noise_m;
    baro.pressure_pa = 101325.0f * powf(1.0f - 0.0065f * baro.altitude_m / 288.15f, 5.255f);
    baro.temperature_k = 288.15f - 0.0065f * baro.altitude_m;
    baro.ts = now_us();
    return baro;
}

void SITLManager::injectSensors() {
    Bus::FlyteBus::publish<Bus::MsgImuRaw>(generateIMU());
    Bus::FlyteBus::publish<Bus::MsgGpsRaw>(generateGPS());
    Bus::FlyteBus::publish<Bus::MsgBaro>(generateBaro());
}

void SITLManager::addNoise(f32* data, int count, f32 sigma) {
    for (int i = 0; i < count; i++) {
        f32 u1 = (rand() + 1) / (f32)(RAND_MAX + 1u);
        f32 u2 = (rand() + 1) / (f32)(RAND_MAX + 1u);
        f32 z0 = sqrtf(-2.0f * logf(u1)) * cosf(2.0f * M_PI * u2);
        data[i] += z0 * sigma;
    }
}

// ════════════════════════════════════════════════════════════════
//  EKF 估计 (200Hz)
// ════════════════════════════════════════════════════════════════

void SITLManager::runEstimation() {
    auto sub_imu  = Bus::FlyteBus::subscribe<Bus::MsgImuRaw>();
    auto sub_gps  = Bus::FlyteBus::subscribe<Bus::MsgGpsRaw>();
    auto sub_baro = Bus::FlyteBus::subscribe<Bus::MsgBaro>();

    if (!sub_imu.has()) return;
    const auto& imu = *sub_imu.get();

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
        gps_data.lat        = gps.lat;
        gps_data.lon        = gps.lon;
        gps_data.alt        = gps.alt_msl;
        gps_data.vel_ned[0] = gps.vel_ned[0];
        gps_data.vel_ned[1] = gps.vel_ned[1];
        gps_data.vel_ned[2] = gps.vel_ned[2];
        gps_data.hdop       = gps.hdop;
        gps_data.fix        = gps.fix;
        gps_data.ts         = gps.ts;
        est = ekf_.updateWithGPS(imu_data, gps_data);
    } else {
        est = ekf_.update(imu_data);
    }

    if (sub_baro.has()) {
        est = ekf_.updateBaro(*sub_baro.get());
    }

    // 发布姿态估计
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
            0, 0,
            est.ts
        }
    );
}

// ════════════════════════════════════════════════════════════════
//  位置控制 (50Hz)
// ════════════════════════════════════════════════════════════════

void SITLManager::runPositionControl() {
    if (!fsm_.isFlying()) return;

    auto sub_pos = Bus::FlyteBus::subscribe<Bus::MsgPositionEstimate>();

    NEDPosition target;
    NEDPosition current;
    NEDVelocity vel;

    if (sub_pos.has()) {
        current.north = sub_pos.get()->north_m;
        current.east  = sub_pos.get()->east_m;
        current.down  = sub_pos.get()->down_m;
        target = current;  // 悬停模式
        vel.vn = sub_pos.get()->vn_ms;
        vel.ve = sub_pos.get()->ve_ms;
        vel.vd = sub_pos.get()->vd_ms;
    }

    f32 dt = cfg_.sim_dt * POS_CTRL_DIV;
    VelocityCmd vel_cmd = pos_ctrl_.update(target, current, vel, dt);

    f32 yaw = 0;
    auto sub_att = Bus::FlyteBus::subscribe<Bus::MsgAttitudeEstimate>();
    if (sub_att.has()) yaw = sub_att.get()->yaw_rad;

    last_att_cmd_ = vel_ctrl_.update(vel_cmd, vel, yaw, dt);
}

// ════════════════════════════════════════════════════════════════
//  姿态控制 (400Hz)
// ════════════════════════════════════════════════════════════════

void SITLManager::runAttitudeControl() {
    auto sub_rc = Bus::FlyteBus::subscribe<Bus::MsgRcInput>();

    // ── 状态机事件处理 ──
    if (sub_rc.has()) {
        const auto& rc = *sub_rc.get();
        if (rc.arm) {
            fsm_.handleEvent(Control::FlightStateMachine::Event::ARM);
        }
        if (rc.takeoff && fsm_.state() == FlightState::STANDBY) {
            fsm_.handleEvent(Control::FlightStateMachine::Event::TAKEOFF);
        }
        if (rc.land && fsm_.isFlying()) {
            fsm_.handleEvent(Control::FlightStateMachine::Event::LAND);
        }
        if (rc.emergency) {
            fsm_.handleEvent(Control::FlightStateMachine::Event::EMERGENCY);
        }
    }

    // 自动转IN_FLIGHT
    if (fsm_.state() == FlightState::TAKING_OFF && (-physics_.pos_d) > 2.0f) {
        fsm_.handleEvent(Control::FlightStateMachine::Event::AIRBORNE);
    }

    // 发布飞行状态
    Bus::FlyteBus::publish<Bus::MsgFlightState>(
        Bus::MsgFlightState{fsm_.state(), now_us()}
    );

    if (!fsm_.isFlying()) {
        Bus::FlyteBus::publish<Bus::MsgActuatorOutput>(Bus::MsgActuatorOutput{});
        return;
    }

    // 构造AttitudeCmd
    AttitudeCmd cmd = last_att_cmd_;
    if (sub_rc.has()) {
        const auto& rc = *sub_rc.get();
        if (rc.throttle > 0.01f) {
            cmd.roll   = rc.roll * 0.35f;
            cmd.pitch  = rc.pitch * 0.35f;
            cmd.yaw    = physics_.yaw + rc.yaw * 0.5f;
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

    f32 dt = cfg_.sim_dt;
    ActuatorOutput act_out = att_ctrl_.update(cmd, est, buoy_status, gas_buoyancy_n, dt);

    // 发布执行器输出
    Bus::MsgActuatorOutput msg_act;
    for (int i = 0; i < 4; i++) msg_act.motor[i] = act_out.motor[i];
    msg_act.thrust_n = act_out.thrust_n;
    msg_act.vent_open = act_out.vent_open;
    msg_act.pump_01   = act_out.pump_01;
    msg_act.ts = now_us();
    Bus::FlyteBus::publish<Bus::MsgActuatorOutput>(msg_act);
}

// ════════════════════════════════════════════════════════════════
//  气囊物理更新 (50Hz)
// ════════════════════════════════════════════════════════════════

void SITLManager::runGasCellUpdate() {
    auto sub_env = Bus::FlyteBus::subscribe<Bus::MsgEnvironment>();

    Power::GasCell::EnvInput env;
    if (sub_env.has()) {
        const auto& e = *sub_env.get();
        env.altitude_m          = e.altitude_m;
        env.air_temp_k          = e.air_temp_k;
        env.air_pressure_pa     = e.air_pressure_pa;
        env.solar_elevation_rad = e.solar_elevation_rad;
        env.solar_irradiance_wm2 = e.solar_irradiance_wm2;
        env.wind_speed_ms       = sqrt(e.wind_n_ms * e.wind_n_ms + e.wind_e_ms * e.wind_e_ms);
    }
    env.dt = cfg_.sim_dt * POS_CTRL_DIV;

    auto gas_state = gas_cell_.update(env);

    // 发布气囊状态
    Bus::FlyteBus::publish<Bus::MsgGasCellState>(
        Bus::MsgGasCellState{
            gas_state.volume_m3, gas_state.pressure_pa, gas_state.temperature_k,
            gas_state.buoyancy_n, gas_state.net_lift_kg,
            cfg_.aircraft_mass_kg * 9.80665 > 0 ?
                gas_state.buoyancy_n / (cfg_.aircraft_mass_kg * 9.80665) : 0,
            gas_state.vent_open, gas_state.pump_active,
            now_us()
        }
    );
}

// ════════════════════════════════════════════════════════════════
//  浮力规划器 (1Hz)
// ════════════════════════════════════════════════════════════════

void SITLManager::runBuoyancyPlanner() {
    FlightPhase phase = determineFlightPhase();

    const auto& gs = gas_cell_.state();
    f64 gas_buoyancy_n  = gs.buoyancy_n;
    f64 gas_volume_m3   = gs.volume_m3;
    f64 gas_pressure_pa = gs.pressure_pa;
    f64 weight_n        = cfg_.aircraft_mass_kg * 9.80665;

    f32 wind_speed_ms = 0;
    auto sub_env = Bus::FlyteBus::subscribe<Bus::MsgEnvironment>();
    if (sub_env.has()) {
        const auto& e = *sub_env.get();
        wind_speed_ms = static_cast<f32>(std::sqrt(e.wind_n_ms * e.wind_n_ms +
                                                     e.wind_e_ms * e.wind_e_ms));
    }

    f32 battery_pct = 100;
    auto sub_bat = Bus::FlyteBus::subscribe<Bus::MsgBattery>();
    if (sub_bat.has()) {
        battery_pct = sub_bat.get()->remaining_pct;
    }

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

void SITLManager::runBuoyancyOptimizer() {
    auto sub_plan = Bus::FlyteBus::subscribe<Bus::MsgBuoyancyPlan>();
    if (!sub_plan.has()) return;
    const auto& plan = *sub_plan.get();

    const auto& gs = gas_cell_.state();
    f64 current_buoyancy_n = gs.buoyancy_n;
    f64 current_volume_m3  = gs.volume_m3;
    f64 max_volume_m3      = gas_cell_.config().max_volume_m3;
    f64 weight_n           = cfg_.aircraft_mass_kg * 9.80665;

    f32 descent_rate_ms = 0;
    auto sub_pos = Bus::FlyteBus::subscribe<Bus::MsgPositionEstimate>();
    if (sub_pos.has()) {
        descent_rate_ms = -sub_pos.get()->vd_ms;
    }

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

void SITLManager::runBuoyancyExecutor() {
    auto sub_cmd = Bus::FlyteBus::subscribe<Bus::MsgBuoyancyCmd>();
    if (!sub_cmd.has()) return;

    // 应急降落时直接驱动气囊放气
    if (fsm_.state() == FlightState::EMERGENCY_LANDING) {
        f64 weight_n = cfg_.aircraft_mass_kg * 9.80665;
        auto emer_cmd = flyte_safe_.getEmergencyBuoyancyCmd(
            gas_cell_.state().buoyancy_n, weight_n,
            cfg_.sim_dt * POS_CTRL_DIV);
        gas_cell_.setVentOpen(0.8);
        gas_cell_.setPumpActive(0.0);
        return;
    }

    const auto& cmd = *sub_cmd.get();
    const auto& gs  = gas_cell_.state();
    f32 current_buoyancy_n = static_cast<f32>(gs.buoyancy_n);
    f32 dt = cfg_.sim_dt * POS_CTRL_DIV;

    Bus::MsgBuoyancyActuator act = executor_.update(cmd, current_buoyancy_n, dt);

    // 驱动气囊执行器
    gas_cell_.setVentOpen(static_cast<f64>(act.vent_open));
    gas_cell_.setPumpActive(static_cast<f64>(act.pump_01));
}

// ════════════════════════════════════════════════════════════════
//  安全检查 (10Hz)
// ════════════════════════════════════════════════════════════════

void SITLManager::runSafetyCheck() {
    Safety::DetectorContext ctx = buildDetectorContext();
    f32 dt = cfg_.sim_dt * OPTIMIZER_DIV;
    Bus::MsgFaultReport report = flyte_safe_.update(ctx, dt);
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

void SITLManager::runNavigation() {
    if (!fsm_.isFlying()) return;

    auto sub_pos = Bus::FlyteBus::subscribe<Bus::MsgPositionEstimate>();
    NEDPosition current;
    if (sub_pos.has()) {
        current.north = sub_pos.get()->north_m;
        current.east  = sub_pos.get()->east_m;
        current.down  = sub_pos.get()->down_m;
    }

    f32 dt = cfg_.sim_dt * OPTIMIZER_DIV;
    auto nav_out = navigator_.update(current, dt);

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

    bool climbing = false;
    bool descending = false;
    if (sub_pos.has()) {
        climbing   = sub_pos.get()->vd_ms < -0.5f;
        descending = sub_pos.get()->vd_ms > 0.5f;
    }

    Bus::FlyteBus::publish<Bus::MsgNavState>(
        Bus::MsgNavState{
            Navigation::toNavPhase(nav_out.state),
            nav_out.bearing_rad,
            ground_speed,
            wind_heading_rad,
            wind_speed_ms,
            climbing,
            descending,
            now_us()
        }
    );
}

// ════════════════════════════════════════════════════════════════
//  物理推进
// ════════════════════════════════════════════════════════════════

void SITLManager::applyForces(f32 dt) {
    auto sub_act = Bus::FlyteBus::subscribe<Bus::MsgActuatorOutput>();
    auto sub_gas = Bus::FlyteBus::subscribe<Bus::MsgGasCellState>();
    auto sub_env = Bus::FlyteBus::subscribe<Bus::MsgEnvironment>();

    f32 g = 9.80665f;
    f32 mass = cfg_.aircraft_mass_kg;

    f32 thrust_n = 0;
    if (sub_act.has()) thrust_n = sub_act.get()->thrust_n;

    f64 buoyancy_n = 0;
    if (sub_gas.has()) buoyancy_n = sub_gas.get()->buoyancy_n;

    f32 weight_n = mass * g;

    f32 cd = cfg_.drag_coefficient;
    f32 drag_n = cd * physics_.vel_n;
    f32 drag_e = cd * physics_.vel_e;
    f32 drag_d = cd * physics_.vel_d;

    f64 wind_n = 0, wind_e = 0;
    if (sub_env.has()) {
        wind_n = sub_env.get()->wind_n_ms;
        wind_e = sub_env.get()->wind_e_ms;
    }
    f32 wind_force_n = cd * (static_cast<f32>(wind_n) - physics_.vel_n) * 0.1f;
    f32 wind_force_e = cd * (static_cast<f32>(wind_e) - physics_.vel_e) * 0.1f;

    f32 F_n = -drag_n + wind_force_n;
    f32 F_e = -drag_e + wind_force_e;
    f32 F_d = weight_n - static_cast<f32>(buoyancy_n) - thrust_n - drag_d;

    f32 a_n = F_n / mass;
    f32 a_e = F_e / mass;
    f32 a_d = F_d / mass;

    physics_.vel_n += a_n * dt;
    physics_.vel_e += a_e * dt;
    physics_.vel_d += a_d * dt;

    f32 horiz_speed = sqrtf(physics_.vel_n * physics_.vel_n + physics_.vel_e * physics_.vel_e);
    if (horiz_speed > 18.0f) {
        f32 ratio = 18.0f / horiz_speed;
        physics_.vel_n *= ratio;
        physics_.vel_e *= ratio;
    }
    physics_.vel_d = std::clamp(physics_.vel_d, -8.0f, 5.0f);

    physics_.pos_n += physics_.vel_n * dt;
    physics_.pos_e += physics_.vel_e * dt;
    physics_.pos_d += physics_.vel_d * dt;

    if (physics_.pos_d > 0) {
        physics_.pos_d = 0;
        if (physics_.vel_d > 0) physics_.vel_d = 0;
    }

    if (sub_act.has()) {
        f32 tau = 0.1f;
        physics_.roll  += (0 - physics_.roll) * dt / tau;
        physics_.pitch += (0 - physics_.pitch) * dt / tau;
    }
}

// ════════════════════════════════════════════════════════════════
//  环境更新 (50Hz)
// ════════════════════════════════════════════════════════════════

void SITLManager::updateEnvironment() {
    f64 alt = -physics_.pos_d;

    f64 T = 288.15 - 0.0065 * alt;
    f64 P = 101325.0 * pow(1.0 - 0.0065 * alt / 288.15, 5.255);

    Bus::FlyteBus::publish<Bus::MsgEnvironment>(
        Bus::MsgEnvironment{
            alt, T, P,
            cfg_.wind_n_ms, cfg_.wind_e_ms, 0,
            cfg_.solar_elevation_rad, cfg_.solar_irradiance_wm2,
            now_us()
        }
    );
}

// ════════════════════════════════════════════════════════════════
//  辅助方法
// ════════════════════════════════════════════════════════════════

FlightPhase SITLManager::determineFlightPhase() const {
    FlightState fs = fsm_.state();

    switch (fs) {
    case FlightState::DISARMED:
    case FlightState::STANDBY:
        return FlightPhase::GROUND;
    case FlightState::TAKING_OFF:
        return FlightPhase::CLIMBING;
    case FlightState::IN_FLIGHT:
    case FlightState::WAYPOINT_NAV: {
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

Safety::DetectorContext SITLManager::buildDetectorContext() const {
    Safety::DetectorContext ctx;
    ctx.current_ts = now_us();

    const auto& est = ekf_.last();
    ctx.ekf_confidence_att = est.confidence_att;
    ctx.ekf_confidence_pos = est.confidence_pos;
    ctx.ekf_confidence_vel = est.confidence_vel;
    ctx.last_imu_ts = est.ts;

    auto sub_gps = Bus::FlyteBus::subscribe<Bus::MsgGpsRaw>();
    if (sub_gps.has()) ctx.last_gps_ts = sub_gps.get()->ts;

    auto sub_baro = Bus::FlyteBus::subscribe<Bus::MsgBaro>();
    if (sub_baro.has()) ctx.last_baro_ts = sub_baro.get()->ts;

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

    ctx.tilt_rad = std::sqrt(est.euler_rad.x * est.euler_rad.x +
                              est.euler_rad.y * est.euler_rad.y);
    ctx.vibration_level = std::sqrt(
        est.gyro_bias.x * est.gyro_bias.x +
        est.gyro_bias.y * est.gyro_bias.y +
        est.gyro_bias.z * est.gyro_bias.z
    ) * 10.0f;

    return ctx;
}

// ════════════════════════════════════════════════════════════════
//  遥控/遥测
// ════════════════════════════════════════════════════════════════

void SITLManager::setRcInput(const Bus::MsgRcInput& rc) {
    rc_input_ = rc;
    Bus::FlyteBus::publish<Bus::MsgRcInput>(rc);
}

SITLManager::TelemetrySnapshot SITLManager::telemetry() const {
    TelemetrySnapshot snap;
    snap.pos_n = physics_.pos_n;
    snap.pos_e = physics_.pos_e;
    snap.pos_d = physics_.pos_d;
    snap.vel_n = physics_.vel_n;
    snap.vel_e = physics_.vel_e;
    snap.vel_d = physics_.vel_d;
    snap.roll_rad  = physics_.roll;
    snap.pitch_rad = physics_.pitch;
    snap.yaw_rad   = physics_.yaw;

    auto sub_fsm = Bus::FlyteBus::subscribe<Bus::MsgFlightState>();
    snap.flight_state = sub_fsm.has() ? sub_fsm.get()->state : FlightState::DISARMED;

    auto sub_act = Bus::FlyteBus::subscribe<Bus::MsgActuatorOutput>();
    if (sub_act.has()) {
        for (int i = 0; i < 4; i++) snap.motor[i] = sub_act.get()->motor[i];
        snap.thrust_n = sub_act.get()->thrust_n;
    }

    auto sub_gas = Bus::FlyteBus::subscribe<Bus::MsgGasCellState>();
    if (sub_gas.has()) {
        snap.buoyancy_n     = sub_gas.get()->buoyancy_n;
        snap.buoyancy_ratio = sub_gas.get()->buoyancy_ratio;
        snap.gas_volume_m3  = sub_gas.get()->volume_m3;
        snap.gas_temp_k     = sub_gas.get()->temperature_k;
        snap.gas_pressure_pa = sub_gas.get()->pressure_pa;
        snap.vent_open      = sub_gas.get()->vent_open;
        snap.pump_active    = sub_gas.get()->pump_active;
    }

    auto sub_bat = Bus::FlyteBus::subscribe<Bus::MsgBattery>();
    if (sub_bat.has()) {
        snap.battery_pct = sub_bat.get()->remaining_pct;
    }

    snap.sim_time_s  = sim_time_s_;
    snap.step_count  = step_count_;
    return snap;
}

void SITLManager::reset() {
    physics_ = {};
    physics_.pos_d = -cfg_.launch_altitude_m;
    sim_time_s_ = 0;
    step_count_ = 0;
    last_att_cmd_ = AttitudeCmd{};
    Bus::FlyteBus::reset();
    printf("[SITL v2.0] Reset\n");
}

} // namespace FlyteOS::Sim
