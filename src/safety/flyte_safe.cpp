/**
 * @file flyte_safe.cpp
 * @brief FlyteSafe 安全门面类实现
 * @company 武汉福莱特航空科技有限公司
 * @version 2.0.0
 */

#include "flyte_safe.hpp"
#include <algorithm>
#include <cstring>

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
//  构造
// ════════════════════════════════════════════════════════════════

FlyteSafe::FlyteSafe(Config cfg)
    : cfg_(cfg)
    , sensor_det_(cfg.sensor_cfg)
    , control_det_(cfg.control_cfg)
    , comm_det_(cfg.comm_cfg)
    , power_det_(cfg.power_cfg)
    , struct_det_(cfg.struct_cfg)
    , leak_det_(cfg.leak_cfg)
    , lander_(cfg.lander_cfg)
{
}

// ════════════════════════════════════════════════════════════════
//  update
// ════════════════════════════════════════════════════════════════

Bus::MsgFaultReport FlyteSafe::update(const DetectorContext& ctx, f32 dt)
{
    // ── 1. 依次调用5个检测器 ──
    FaultLevel sensor_level  = sensor_det_.detect(ctx);
    FaultLevel control_level = control_det_.detect(ctx);
    FaultLevel comm_level    = comm_det_.detect(ctx);
    FaultLevel power_level   = power_det_.detect(ctx);
    FaultLevel struct_level  = struct_det_.detect(ctx);

    // ── 2. 找出最高 FaultLevel ──
    FaultLevel overall = FaultLevel::NONE;
    overall = max_fault(overall, sensor_level);
    overall = max_fault(overall, control_level);
    overall = max_fault(overall, comm_level);
    overall = max_fault(overall, power_level);
    overall = max_fault(overall, struct_level);

    // ── 3. 确定故障域（取最高级别对应的域）──
    FaultDomain dominant_domain = FaultDomain::SENSOR;
    if (overall != FaultLevel::NONE)
    {
        // 按优先级选择故障域：结构 > 动力 > 控制 > 传感器 > 通信
        if (struct_level == overall)
        {
            dominant_domain = FaultDomain::STRUCTURE;
        }
        else if (power_level == overall)
        {
            dominant_domain = FaultDomain::POWER;
        }
        else if (control_level == overall)
        {
            dominant_domain = FaultDomain::CONTROL;
        }
        else if (sensor_level == overall)
        {
            dominant_domain = FaultDomain::SENSOR;
        }
        else if (comm_level == overall)
        {
            dominant_domain = FaultDomain::COMM;
        }
    }

    // ── 4. 氦气泄漏检测 ──
    last_leak_result_ = leak_det_.detect(
        ctx.helium_pressure_pa,
        0.0,   // 体积信息暂不可用
        288.15, // 默认气体温度
        288.15, // 默认环境温度
        dt
    );

    // 泄漏确认 → 故障升级为 CRITICAL
    if (last_leak_result_.leaked)
    {
        overall = max_fault(overall, FaultLevel::CRITICAL);
        // 泄漏归入动力故障域
        if (static_cast<u8>(dominant_domain) < static_cast<u8>(FaultDomain::POWER))
        {
            dominant_domain = FaultDomain::POWER;
        }
    }

    // ── 5. 故障等级 >= CRITICAL → 自动触发应急降落策略 ──
    if (overall >= FaultLevel::CRITICAL)
    {
        last_landing_cmd_ = lander_.computeStrategy(
            overall,
            dominant_domain,
            ctx.gas_buoyancy_n,
            ctx.weight_n
        );
    }

    // ── 6. 构建故障报告 ──
    Bus::MsgFaultReport report;
    report.fault_level  = overall;
    report.fault_domain = dominant_domain;
    report.ts           = now_us();

    // 生成描述信息
    if (overall == FaultLevel::NONE)
    {
        report.fault_code  = 0;
        report.description = "System nominal";
    }
    else
    {
        // 故障码编码：域(高8位) + 级别(低8位)
        report.fault_code = (static_cast<u32>(dominant_domain) << 8)
                          | static_cast<u32>(overall);

        // 构建描述字符串
        report.description = "";

        if (sensor_level != FaultLevel::NONE)
        {
            report.description += "Sensor:";
            report.description += (sensor_level >= FaultLevel::CRITICAL) ? "CRIT " : "WARN ";
        }
        if (control_level != FaultLevel::NONE)
        {
            report.description += "Control:";
            report.description += (control_level >= FaultLevel::CRITICAL) ? "CRIT " : "WARN ";
        }
        if (comm_level != FaultLevel::NONE)
        {
            report.description += "Comm:";
            report.description += (comm_level >= FaultLevel::CRITICAL) ? "CRIT " : "WARN ";
        }
        if (power_level != FaultLevel::NONE)
        {
            report.description += "Power:";
            report.description += (power_level >= FaultLevel::CRITICAL) ? "CRIT " : "WARN ";
        }
        if (struct_level != FaultLevel::NONE)
        {
            report.description += "Struct:";
            report.description += (struct_level >= FaultLevel::CRITICAL) ? "CRIT " : "WARN ";
        }
        if (last_leak_result_.leaked)
        {
            report.description += "Leak:DETECTED";
        }
    }

    // ── 7. 更新状态 ──
    max_fault_level_ = overall;
    last_report_     = report;

    // ── 8. 发布到 FlyteBus ──
    Bus::FlyteBus::publish(report);

    return report;
}

// ════════════════════════════════════════════════════════════════
//  getEmergencyLanding
// ════════════════════════════════════════════════════════════════

Bus::MsgEmergencyLanding FlyteSafe::getEmergencyLanding(
    f64 current_buoyancy_n,
    f64 weight_n) const
{
    (void)current_buoyancy_n;
    (void)weight_n;
    return last_landing_cmd_;
}

// ════════════════════════════════════════════════════════════════
//  getEmergencyBuoyancyCmd
// ════════════════════════════════════════════════════════════════

Bus::MsgBuoyancyCmd FlyteSafe::getEmergencyBuoyancyCmd(
    f64 current_buoyancy_n,
    f64 weight_n,
    f32 dt)
{
    return lander_.update(
        last_landing_cmd_,
        current_buoyancy_n,
        weight_n,
        dt
    );
}

// ════════════════════════════════════════════════════════════════
//  reset
// ════════════════════════════════════════════════════════════════

void FlyteSafe::reset()
{
    sensor_det_.reset();
    control_det_.reset();
    comm_det_.reset();
    power_det_.reset();
    struct_det_.reset();
    leak_det_.reset();
    lander_.reset();

    max_fault_level_ = FaultLevel::NONE;
    last_report_     = Bus::MsgFaultReport{};
    last_leak_result_ = LeakResult{};
    last_landing_cmd_ = Bus::MsgEmergencyLanding{};
}

} // namespace FlyteOS::Safety
