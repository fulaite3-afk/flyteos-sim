#pragma once
/**
 * @file flyteos_types_v2.hpp
 * @brief FlyteOS v2.0 扩展类型定义 —— 浮力协同控制、安全、估计
 * @company 武汉福莱特航空科技有限公司
 * @version 2.0.0
 */

#include "flyteos_types.hpp"
#include <array>
#include <algorithm>
#include <cstdint>

namespace FlyteOS {

// ════════════════════════════════════════════════════════════════
//  传感器时间同步缓冲区
// ════════════════════════════════════════════════════════════════

/**
 * @brief 传感器时间同步缓冲区模板
 *
 * 存储最近 N 条带时间戳的传感器数据，支持按时间戳查询最近数据。
 * 用于多传感器时间对齐场景。
 *
 * @tparam T    数据类型，必须包含 TimeUs ts 字段
 * @tparam N    缓冲区容量
 */
template<typename T, size_t N>
class SensorBuffer {
public:
    SensorBuffer() : count_(0), head_(0) {}

    /**
     * @brief 推入一条新数据（覆盖最旧数据）
     */
    void push(const T& item) {
        buffer_[head_] = item;
        head_ = (head_ + 1) % N;
        if (count_ < N) {
            count_++;
        }
    }

    /**
     * @brief 获取最新一条数据
     * @return Option<T> 可能无数据
     */
    Option<T> latest() const {
        if (count_ == 0) {
            return Option<T>::None();
        }
        size_t idx = (head_ + N - 1) % N;
        return Option<T>::Some(buffer_[idx]);
    }

    /**
     * @brief 按时间戳查询最近的数据
     *
     * 在缓冲区中查找时间戳最接近 target_ts 的数据。
     * 如果最大时间偏差超过 max_delta_us，返回 None。
     *
     * @param target_ts      目标时间戳 (us)
     * @param max_delta_us   最大允许时间偏差 (us)
     * @return Option<T>     最近的数据或 None
     */
    Option<T> findByTime(TimeUs target_ts, TimeUs max_delta_us = 20000) const {
        if (count_ == 0) {
            return Option<T>::None();
        }

        TimeUs min_delta = UINT64_MAX;
        size_t best_idx = 0;
        bool found = false;

        for (size_t i = 0; i < count_; i++) {
            size_t idx = (head_ + N - count_ + i) % N;
            TimeUs delta = (buffer_[idx].ts > target_ts)
                           ? (buffer_[idx].ts - target_ts)
                           : (target_ts - buffer_[idx].ts);
            if (delta < min_delta) {
                min_delta = delta;
                best_idx = idx;
                found = true;
            }
        }

        if (!found || min_delta > max_delta_us) {
            return Option<T>::None();
        }
        return Option<T>::Some(buffer_[best_idx]);
    }

    /**
     * @brief 当前缓冲区中的数据条数
     */
    size_t size() const { return count_; }

    /**
     * @brief 缓冲区是否为空
     */
    bool empty() const { return count_ == 0; }

    /**
     * @brief 清空缓冲区
     */
    void clear() {
        count_ = 0;
        head_ = 0;
    }

private:
    std::array<T, N> buffer_;
    size_t count_;   // 当前有效数据条数
    size_t head_;    // 下一个写入位置（环形）
};

// ════════════════════════════════════════════════════════════════
//  浮力协同控制类型
// ════════════════════════════════════════════════════════════════

/// 浮力-重量比范围
struct BWRange {
    f32 min = 0.0f;
    f32 max = 1.0f;
};

/// 浮力分配指令
struct BuoyancyAllocation {
    f64 target_buoyancy_n      = 0.0;   // 目标浮力 (N)
    f64 thrust_allocation_pct  = 0.0;   // 推力分配比例 (0~1)
};

/// 安全限制参数
struct SafetyLimit {
    f32 max_vent_rate    = 1.0f;   // 最大放气速率 (0~1)
    f32 max_pump_rate    = 1.0f;   // 最大充气速率 (0~1)
    f32 max_buoyancy_n   = 500.0f; // 最大浮力 (N)
};

/// 放气阀/压气机执行器指令
struct VentPumpCmd {
    f32 vent_open = 0.0f;   // 放气阀开度 (0~1)
    f32 pump_01   = 0.0f;   // 压气机状态 (0~1)
};

/// 气囊泄漏检测结果
struct LeakResult {
    bool leaked          = false;
    f64  leak_rate_atm_s = 0.0;   // 泄漏速率 (atm/s)
    f32  confidence      = 0.0f;  // 检测置信度 (0~1)
};

/// 着陆策略
enum class LandingStrategy : u8 {
    POSITIVE_GLIDE      = 0,
    CONTROLLED_DESCENT  = 1,
    EMERGENCY_DUMP      = 2,
};

// ════════════════════════════════════════════════════════════════
//  传感器原始数据类型（供 EKF 和姿态估计器共用）
// ════════════════════════════════════════════════════════════════

/// IMU原始数据（通用定义，避免循环引用）
struct IMURawData {
    f32    gyro[3]  = {};    // rad/s  (x,y,z)
    f32    accel[3] = {};    // m/s²
    f32    mag[3]   = {};    // μT
    TimeUs ts       = 0;
};

/// GPS原始数据（通用定义，避免循环引用）
struct GPSRawData {
    f64    lat = 0, lon = 0;
    f32    alt = 0;
    f32    vel_ned[3] = {};  // m/s
    f32    hdop = 99.9f;
    u8     fix  = 0;
    TimeUs ts   = 0;
};

} // namespace FlyteOS
