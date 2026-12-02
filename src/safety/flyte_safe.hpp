#pragma once
/**
 * @file flyte_safe.hpp
 * @brief FlyteSafe 安全门面类：聚合五维故障检测 + 氦气泄漏 + 应急降落
 * @company 武汉福莱特航空科技有限公司
 * @version 2.0.0
 */

#include "fault_detector.hpp"
#include "helium_leak_detector.hpp"
#include "emergency_lander.hpp"
#include "../bus/flytebus.hpp"

namespace FlyteOS::Safety {

class FlyteSafe {
public:
    struct Config {
        SensorFaultDetector::Config sensor_cfg;
        ControlFaultDetector::Config control_cfg;
        CommFaultDetector::Config    comm_cfg;
        PowerFaultDetector::Config   power_cfg;
        StructFaultDetector::Config  struct_cfg;
        HeliumLeakDetector::Config   leak_cfg;
        EmergencyLander::Config      lander_cfg;
    };

    explicit FlyteSafe(Config cfg);
    FlyteSafe() : FlyteSafe(Config{}) {}

    /**
     * @brief 10Hz 安全检测主入口
     * @return 最严重的故障报告（通过FlyteBus发布）
     */
    Bus::MsgFaultReport update(const DetectorContext& ctx, f32 dt);

    /**
     * @brief 获取应急降落指令
     */
    Bus::MsgEmergencyLanding getEmergencyLanding(
        f64 current_buoyancy_n, f64 weight_n) const;

    /**
     * @brief 获取应急降落浮力控制指令
     */
    Bus::MsgBuoyancyCmd getEmergencyBuoyancyCmd(
        f64 current_buoyancy_n, f64 weight_n, f32 dt);

    void reset();

    /// 获取当前最严重故障等级
    FaultLevel currentMaxFaultLevel() const { return max_fault_level_; }

private:
    Config cfg_;
    SensorFaultDetector  sensor_det_;
    ControlFaultDetector control_det_;
    CommFaultDetector    comm_det_;
    PowerFaultDetector   power_det_;
    StructFaultDetector  struct_det_;
    HeliumLeakDetector   leak_det_;
    EmergencyLander      lander_;

    FaultLevel max_fault_level_ = FaultLevel::NONE;
    Bus::MsgFaultReport last_report_;
    LeakResult last_leak_result_;
    Bus::MsgEmergencyLanding last_landing_cmd_;
};

} // namespace FlyteOS::Safety
