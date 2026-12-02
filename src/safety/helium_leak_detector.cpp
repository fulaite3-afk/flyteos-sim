/**
 * @file helium_leak_detector.cpp
 * @brief 氦气泄漏检测器实现
 * @company 武汉福莱特航空科技有限公司
 * @version 2.0.0
 */

#include "helium_leak_detector.hpp"
#include <cmath>
#include <algorithm>

namespace FlyteOS::Safety {

// ════════════════════════════════════════════════════════════════
//  常量
// ════════════════════════════════════════════════════════════════

static constexpr f64 kAtmPa = 101325.0;  ///< 1标准大气压 (Pa)

// ════════════════════════════════════════════════════════════════
//  构造
// ════════════════════════════════════════════════════════════════

HeliumLeakDetector::HeliumLeakDetector(Config cfg)
    : cfg_(cfg)
{
}

// ════════════════════════════════════════════════════════════════
//  compensateThermalEffect
// ════════════════════════════════════════════════════════════════

f64 HeliumLeakDetector::compensateThermalEffect(
    f64 pressure_pa,
    f64 temperature_k,
    f64 ambient_temp_k) const
{
    // 基于理想气体定律：
    // 热膨胀导致压力升高 P_thermal = P * (T_gas / T_ambient)
    // 补偿后压力 = P - (P_thermal - P) * thermal_comp_gain
    // 即: compensated_P = P * (1 - thermal_comp_gain * (T_gas/T_ambient - 1))

    if (ambient_temp_k <= 0.0)
    {
        // 环境温度无效，不做补偿
        return pressure_pa;
    }

    f64 ratio = temperature_k / ambient_temp_k;
    f64 compensated = pressure_pa * (1.0 - cfg_.thermal_comp_gain * (ratio - 1.0));

    // 补偿后压力不应为负
    return std::fmax(0.0, compensated);
}

// ════════════════════════════════════════════════════════════════
//  analyzePressureTrend
// ════════════════════════════════════════════════════════════════

f64 HeliumLeakDetector::analyzePressureTrend() const
{
    if (pressure_history_.size() < 2)
    {
        return 0.0;
    }

    // 取最近 pressure_window_s 内的数据
    TimeUs newest_ts = pressure_history_.back().ts;
    TimeUs window_us = static_cast<TimeUs>(cfg_.pressure_window_s * 1e6);

    // 收集窗口内的数据点
    // 使用简单的线性回归: y = a + b*x, 计算斜率 b
    f64 sum_x  = 0.0;
    f64 sum_y  = 0.0;
    f64 sum_xx = 0.0;
    f64 sum_xy = 0.0;
    int n = 0;

    f64 base_ts = static_cast<f64>(newest_ts) / 1e6;  // 转为秒作为基准

    for (auto it = pressure_history_.rbegin(); it != pressure_history_.rend(); ++it)
    {
        if (newest_ts - it->ts > window_us)
        {
            break;
        }

        f64 x = static_cast<f64>(it->ts) / 1e6 - base_ts;  // 相对时间 (s)
        f64 y = it->compensated_pressure_pa / kAtmPa;        // 压力 (atm)

        sum_x  += x;
        sum_y  += y;
        sum_xx += x * x;
        sum_xy += x * y;
        ++n;
    }

    if (n < 2)
    {
        return 0.0;
    }

    // 线性回归斜率: b = (n*sum_xy - sum_x*sum_y) / (n*sum_xx - sum_x^2)
    f64 denominator = static_cast<f64>(n) * sum_xx - sum_x * sum_x;
    if (std::fabs(denominator) < 1e-12)
    {
        return 0.0;
    }

    f64 slope = (static_cast<f64>(n) * sum_xy - sum_x * sum_y) / denominator;

    // slope 为负表示压力下降，返回绝对值作为泄漏率 (atm/s)
    // 正斜率表示压力上升，非泄漏
    return -slope;
}

// ════════════════════════════════════════════════════════════════
//  detect
// ════════════════════════════════════════════════════════════════

LeakResult HeliumLeakDetector::detect(
    f64 gas_pressure_pa,
    f64 gas_volume_m3,
    f64 gas_temperature_k,
    f64 ambient_temp_k,
    f32 dt)
{
    LeakResult result;

    // 计算热效应补偿后的压力
    f64 compensated_pa = compensateThermalEffect(
        gas_pressure_pa, gas_temperature_k, ambient_temp_k);

    // 记录当前压力点到历史队列
    PressurePoint point;
    point.pressure_pa          = gas_pressure_pa;
    point.temperature_k        = gas_temperature_k;
    point.compensated_pressure_pa = compensated_pa;
    point.ts                   = now_us();

    pressure_history_.push_back(point);

    // 限制历史数据长度
    while (pressure_history_.size() > cfg_.max_history_size)
    {
        pressure_history_.pop_front();
    }

    // 历史数据不足，无法判断
    if (pressure_history_.size() < 10)
    {
        result.leaked          = false;
        result.leak_rate_atm_s = 0.0;
        result.confidence      = 0.0f;
        return result;
    }

    // 分析压力趋势
    f64 leak_rate = analyzePressureTrend();
    result.leak_rate_atm_s = leak_rate;

    // 计算置信度：基于泄漏率大小和历史数据一致性
    // 置信度 = min(1.0, leak_rate / threshold * confidence_base)
    f64 ratio = leak_rate / cfg_.leak_rate_threshold_atm_s;
    result.confidence = static_cast<f32>(std::fmin(1.0, ratio));

    // 判定泄漏：泄漏率超过阈值 且 置信度足够
    if (leak_rate > cfg_.leak_rate_threshold_atm_s &&
        result.confidence >= cfg_.confidence_threshold)
    {
        result.leaked = true;
    }
    else
    {
        result.leaked = false;
    }

    return result;
}

// ════════════════════════════════════════════════════════════════
//  reset
// ════════════════════════════════════════════════════════════════

void HeliumLeakDetector::reset()
{
    pressure_history_.clear();
}

} // namespace FlyteOS::Safety
