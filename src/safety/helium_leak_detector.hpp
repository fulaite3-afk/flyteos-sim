#pragma once
/**
 * @file helium_leak_detector.hpp
 * @brief 氦气泄漏检测器：基于压力趋势分析和热效应补偿
 * @company 武汉福莱特航空科技有限公司
 * @version 2.0.0
 */

#include "../../include/flyteos_types.hpp"
#include "../../include/flyteos_types_v2.hpp"
#include <deque>
#include <cstddef>

namespace FlyteOS::Safety {

class HeliumLeakDetector {
public:
    struct Config {
        f64 leak_rate_threshold_atm_s  = 0.005;  ///< 泄漏率阈值 atm/s
        f64 pressure_window_s          = 30.0;    ///< 压力趋势分析窗口
        size_t max_history_size        = 300;     ///< 历史数据点数（30s @ 10Hz）
        f32 confidence_threshold       = 0.8f;    ///< 泄漏置信度阈值
        f64 thermal_comp_gain          = 0.9;     ///< 热效应补偿增益
    };

    explicit HeliumLeakDetector(Config cfg = Config{});
    HeliumLeakDetector() : HeliumLeakDetector(Config{}) {}

    /**
     * @brief 检测氦气泄漏
     * @param gas_pressure_pa    气囊当前气压
     * @param gas_volume_m3      气囊当前体积
     * @param gas_temperature_k  气囊气体温度
     * @param ambient_temp_k     环境温度
     * @param dt                 时间步长
     * @return 泄漏检测结果
     */
    LeakResult detect(
        f64 gas_pressure_pa,
        f64 gas_volume_m3,
        f64 gas_temperature_k,
        f64 ambient_temp_k,
        f32 dt
    );

    void reset();

private:
    Config cfg_;

    struct PressurePoint {
        f64 pressure_pa;
        f64 temperature_k;
        f64 compensated_pressure_pa;  ///< 热效应补偿后
        TimeUs ts;
    };
    std::deque<PressurePoint> pressure_history_;

    /// 分析压力趋势，返回补偿后的压力下降率 (atm/s)
    f64 analyzePressureTrend() const;

    /// 补偿热效应：计算等温条件下的压力变化
    f64 compensateThermalEffect(
        f64 pressure_pa, f64 temperature_k,
        f64 ambient_temp_k) const;
};

} // namespace FlyteOS::Safety
