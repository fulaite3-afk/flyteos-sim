#pragma once
/**
 * @file flyte_ekf.hpp
 * @brief FlyteEKF 15维扩展卡尔曼滤波器 —— FlyteOS v2.0 核心状态估计
 * @company 武汉福莱特航空科技有限公司
 * @version 2.0.0
 *
 * 15维状态向量：
 *   索引 0-3  : q0,q1,q2,q3  姿态四元数
 *   索引 4-6  : bx,by,bz     陀螺偏差 (rad/s)
 *   索引 7-9  : vn,ve,vd     NED速度 (m/s)
 *   索引 10-12: pn,pe,pd     NED位置 (m)
 *   索引 13-14: ax,ay        加速度计偏差 (m/s²)
 *
 * 设计原则：
 *   - 内部使用 Eigen3 进行矩阵运算
 *   - 外部接口仅使用 C 数组 / f32，不暴露 Eigen 类型
 *   - 兼容旧版 AttitudeEstimator 接口
 */

#include "../../include/flyteos_types.hpp"
#include "../../include/flyteos_types_v2.hpp"
#include "../bus/flytebus.hpp"

#include <Eigen/Dense>
#include <cmath>
#include <cstring>

namespace FlyteOS::Estimation {

/// 15维 EKF 状态索引常量
constexpr int STATE_DIM = 15;

constexpr int IDX_Q0  = 0;
constexpr int IDX_Q1  = 1;
constexpr int IDX_Q2  = 2;
constexpr int IDX_Q3  = 3;
constexpr int IDX_BX  = 4;
constexpr int IDX_BY  = 5;
constexpr int IDX_BZ  = 6;
constexpr int IDX_VN  = 7;
constexpr int IDX_VE  = 8;
constexpr int IDX_VD  = 9;
constexpr int IDX_PN  = 10;
constexpr int IDX_PE  = 11;
constexpr int IDX_PD  = 12;
constexpr int IDX_AX  = 13;
constexpr int IDX_AY  = 14;

class FlyteEKF {
public:
    /// EKF 噪声参数
    struct NoiseParams {
        f32 gyro_noise     = 0.001f;    // 陀螺过程噪声 (rad/s)
        f32 accel_noise    = 0.1f;      // 加速度计过程噪声 (m/s²)
        f32 mag_noise      = 0.01f;     // 磁力计观测噪声 (μT)
        f32 bias_rw        = 0.0001f;   // 陀螺偏差随机游走 (rad/s/√s)
        f32 vel_noise      = 0.5f;      // 速度过程噪声 (m/s)
        f32 pos_noise      = 2.0f;      // 位置过程噪声 (m)
        f32 baro_noise     = 1.0f;      // 气压计观测噪声 (m)
        f32 accel_bias_rw  = 0.001f;    // 加速度计偏差随机游走 (m/s²/√s)
    };

    /// 估计输出结构体
    struct Estimate {
        Quat attitude;              // 姿态四元数
        Vec3 euler_rad;             // 欧拉角 (roll, pitch, yaw) rad
        Vec3 gyro_bias;             // 陀螺偏差 (rad/s)
        Vec3 velocity_ned;          // NED速度 (m/s)
        Vec3 position_ned;          // NED位置 (m)
        f32  accel_bias_x = 0;      // 加速度计偏差X (m/s²)
        f32  accel_bias_y = 0;      // 加速度计偏差Y (m/s²)
        f32  altitude_m   = 0;      // 海拔高度 (m)
        f32  confidence_att = 0;    // 姿态置信度 0~1
        f32  confidence_pos = 0;    // 位置置信度 0~1
        f32  confidence_vel = 0;    // 速度置信度 0~1
        TimeUs ts = 0;
    };

    explicit FlyteEKF(NoiseParams np);
    FlyteEKF() : FlyteEKF(NoiseParams{}) {}

    // ── 核心更新方法 ──────────────────────────────────────────

    /**
     * @brief IMU-only 更新（兼容旧版接口）
     * @param imu IMU原始数据
     * @return 当前估计结果
     */
    Estimate update(const IMURawData& imu);

    /**
     * @brief IMU + GPS 联合更新
     * @param imu IMU原始数据
     * @param gps GPS原始数据
     * @return 当前估计结果
     */
    Estimate updateWithGPS(const IMURawData& imu, const GPSRawData& gps);

    /**
     * @brief 气压计高度更新
     * @param baro 气压计消息
     * @return 当前估计结果
     */
    Estimate updateBaro(const Bus::MsgBaro& baro);

    /**
     * @brief 重置滤波器到初始状态
     */
    void reset();

    /**
     * @brief 设置初始姿态（欧拉角）
     * @param roll  横滚 (rad)
     * @param pitch 俯仰 (rad)
     * @param yaw   偏航 (rad)
     */
    void setInitialAttitude(f32 roll, f32 pitch, f32 yaw);

    /**
     * @brief 设置GPS参考点（WGS84→NED坐标转换用）
     * @param lat 参考纬度 (deg)
     * @param lon 参考经度 (deg)
     * @param alt 参考高度 (m MSL)
     *
     * EKF内部使用NED坐标系，需要参考点将GPS经纬度转换为NED位置。
     * 如果不设置，将在首次收到有效GPS数据时自动设置。
     */
    void setReferencePoint(f64 lat, f64 lon, f64 alt);

    /**
     * @brief 获取最近一次估计结果
     */
    const Estimate& last() const { return last_; }

private:
    NoiseParams np_;
    Estimate    last_;

    // ── Eigen 状态向量 ──
    Eigen::VectorXf X_;   // 15维状态向量
    Eigen::MatrixXf P_;   // 15×15协方差矩阵

    bool   initialized_  = false;
    TimeUs last_imu_ts_  = 0;
    TimeUs last_gps_ts_  = 0;
    TimeUs last_baro_ts_ = 0;

    // ── GPS参考点（WGS84→NED坐标转换用）──
    f64    ref_lat_       = 0;        // 参考纬度 (deg)
    f64    ref_lon_       = 0;        // 参考经度 (deg)
    f64    ref_alt_       = 0;        // 参考高度 (m MSL)
    bool   ref_set_       = false;    // 参考点是否已设置

    // ── EKF 核心方法 ──

    /**
     * @brief 预测步骤：用IMU数据传播状态和协方差
     * @param gyro  去偏差后的陀螺数据 [3] (rad/s)
     * @param accel 加速度计数据 [3] (m/s²)
     * @param dt    时间步长 (s)
     */
    void predict(const f32 gyro[3], const f32 accel[3], f32 dt);

    /**
     * @brief 加速度计观测更新：利用重力方向约束姿态
     * @param accel 加速度计测量 [3] (m/s²)
     */
    void updateAccel(const f32 accel[3]);

    /**
     * @brief 磁力计观测更新：约束偏航角
     * @param mag 磁力计测量 [3] (μT)
     */
    void updateMag(const f32 mag[3]);

    /**
     * @brief GPS速度观测更新
     * @param vel_ned GPS NED速度 [3] (m/s)
     */
    void updateVelocity(const f32 vel_ned[3]);

    /**
     * @brief GPS位置观测更新
     * @param pos_ned GPS NED位置 [3] (m)
     */
    void updatePosition(const f32 pos_ned[3]);

    /**
     * @brief 气压计高度观测更新
     * @param altitude_m 气压计高度 (m)
     */
    void updateBaroAltitude(f32 altitude_m);

    // ── 工具方法 ──

    /** 四元数乘法 c = a ⊗ b */
    static void qMultiply(const f32 a[4], const f32 b[4], f32 c[4]);

    /** 四元数归一化 */
    static void qNormalize(f32 q[4]);

    /** 四元数 → 欧拉角 (roll, pitch, yaw) */
    static Vec3 qToEuler(const f32 q[4]);

    /** 从四元数计算旋转矩阵 R (NED) */
    static Eigen::Matrix3f qToRotationMatrix(const f32 q[4]);

    /** GPS时间对齐：缓存最近GPS数据并按时间戳匹配 */
    Bus::MsgGpsRaw timeAlignGPS(const Bus::MsgGpsRaw& gps);

    /** WGS84经纬度→NED坐标转换 */
    void gpsToNED(f64 lat, f64 lon, f64 alt_msl,
                  f32& north_m, f32& east_m, f32& down_m) const;

    /** 从协方差矩阵计算置信度 (0~1) */
    static f32 computeConfidence(f32 sigma, f32 sigma_max);

    /** 从内部状态向量提取估计结果到 last_ */
    void extractEstimate(TimeUs ts);

    // ── GPS缓冲 ──
    static constexpr size_t GPS_BUF_SIZE = 10;
    SensorBuffer<Bus::MsgGpsRaw, GPS_BUF_SIZE> gps_buf_;

    // ── 重力常数 ──
    static constexpr f32 GRAVITY_MSS = 9.80665f;
};

} // namespace FlyteOS::Estimation
