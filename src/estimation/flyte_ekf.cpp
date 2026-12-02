/**
 * @file flyte_ekf.cpp
 * @brief FlyteEKF 15维扩展卡尔曼滤波器实现
 * @company 武汉福莱特航空科技有限公司
 * @version 2.0.0
 *
 * 状态向量 (15维)：
 *   [q0, q1, q2, q3, bx, by, bz, vn, ve, vd, pn, pe, pd, ax, ay]
 *
 * 预测模型：
 *   - 四元数运动学：q_new = q ⊗ δq, δq = [1, 0.5*ωx*dt, 0.5*ωy*dt, 0.5*ωz*dt]
 *   - 速度：v_new = v_old + (R * accel - [0,0,g]) * dt
 *   - 位置：p_new = p_old + v * dt
 *   - 偏差：随机游走模型，b_new = b_old
 *   - 协方差：P = F * P * F^T + Q
 *
 * 观测更新：
 *   - 加速度计：重力方向约束 roll/pitch
 *   - 磁力计：地磁场约束 yaw
 *   - GPS速度：直接观测 vn,ve,vd
 *   - GPS位置：直接观测 pn,pe,pd
 *   - 气压计：直接观测 pd (高度)
 */

#include "flyte_ekf.hpp"
#include <cmath>
#include <algorithm>

namespace FlyteOS::Estimation {

// ════════════════════════════════════════════════════════════════
//  构造函数与初始化
// ════════════════════════════════════════════════════════════════

FlyteEKF::FlyteEKF(NoiseParams np)
    : np_(np)
    , X_(STATE_DIM)
    , P_(STATE_DIM, STATE_DIM)
{
    reset();
}

void FlyteEKF::reset() {
    // 状态向量初始化：单位四元数，零偏差，零速度/位置
    X_.setZero();
    X_(IDX_Q0) = 1.0f;   // q0 = 1 (单位四元数)

    // 协方差矩阵初始化
    P_.setZero();
    // 四元数初始不确定性
    P_(IDX_Q0, IDX_Q0) = 0.01f;
    P_(IDX_Q1, IDX_Q1) = 0.01f;
    P_(IDX_Q2, IDX_Q2) = 0.01f;
    P_(IDX_Q3, IDX_Q3) = 0.01f;
    // 陀螺偏差初始不确定性
    P_(IDX_BX, IDX_BX) = 0.01f;
    P_(IDX_BY, IDX_BY) = 0.01f;
    P_(IDX_BZ, IDX_BZ) = 0.01f;
    // 速度初始不确定性
    P_(IDX_VN, IDX_VN) = 10.0f;
    P_(IDX_VE, IDX_VE) = 10.0f;
    P_(IDX_VD, IDX_VD) = 10.0f;
    // 位置初始不确定性
    P_(IDX_PN, IDX_PN) = 100.0f;
    P_(IDX_PE, IDX_PE) = 100.0f;
    P_(IDX_PD, IDX_PD) = 100.0f;
    // 加速度计偏差初始不确定性
    P_(IDX_AX, IDX_AX) = 0.1f;
    P_(IDX_AY, IDX_AY) = 0.1f;

    initialized_  = false;
    last_imu_ts_  = 0;
    last_gps_ts_  = 0;
    last_baro_ts_ = 0;

    ref_lat_ = 0;
    ref_lon_ = 0;
    ref_alt_ = 0;
    ref_set_ = false;

    last_ = Estimate{};
    gps_buf_.clear();
}

void FlyteEKF::setInitialAttitude(f32 roll, f32 pitch, f32 yaw) {
    f32 cr = cosf(roll * 0.5f),   sr = sinf(roll * 0.5f);
    f32 cp = cosf(pitch * 0.5f),  sp = sinf(pitch * 0.5f);
    f32 cy = cosf(yaw * 0.5f),    sy = sinf(yaw * 0.5f);

    X_(IDX_Q0) = cr * cp * cy + sr * sp * sy;
    X_(IDX_Q1) = sr * cp * cy - cr * sp * sy;
    X_(IDX_Q2) = cr * sp * cy + sr * cp * sy;
    X_(IDX_Q3) = cr * cp * sy - sr * sp * cy;

    initialized_ = true;
}

void FlyteEKF::setReferencePoint(f64 lat, f64 lon, f64 alt) {
    ref_lat_ = lat;
    ref_lon_ = lon;
    ref_alt_ = alt;
    ref_set_ = true;
}

void FlyteEKF::gpsToNED(f64 lat, f64 lon, f64 alt_msl,
                         f32& north_m, f32& east_m, f32& down_m) const {
    // WGS84 → NED 转换（平面近似，适用于小范围）
    // 1度纬度 ≈ 111320m
    // 1度经度 ≈ 111320 * cos(lat) m
    constexpr f64 DEG_TO_M_LAT = 111320.0;  // 1度纬度对应米数
    f64 cos_lat = cos(ref_lat_ * M_PI / 180.0);
    f64 deg_to_m_lon = DEG_TO_M_LAT * cos_lat;

    north_m = static_cast<f32>((lat - ref_lat_) * DEG_TO_M_LAT);
    east_m  = static_cast<f32>((lon - ref_lon_) * deg_to_m_lon);
    down_m  = static_cast<f32>(-(alt_msl - ref_alt_));  // NED: 向下为正
}

// ════════════════════════════════════════════════════════════════
//  核心更新方法
// ════════════════════════════════════════════════════════════════

FlyteEKF::Estimate FlyteEKF::update(
    const IMURawData& imu)
{
    if (!initialized_) {
        setInitialAttitude(0, 0, 0);
        last_imu_ts_ = imu.ts;
    }

    // 计算时间步长
    f32 dt = 0.01f;
    if (imu.ts > last_imu_ts_) {
        dt = static_cast<f32>(imu.ts - last_imu_ts_) * 1e-6f;
        dt = std::min(dt, 0.1f);   // 限制最大步长
    }
    last_imu_ts_ = imu.ts;

    // 去偏差后的陀螺数据
    f32 gyro_unbiased[3] = {
        imu.gyro[0] - X_(IDX_BX),
        imu.gyro[1] - X_(IDX_BY),
        imu.gyro[2] - X_(IDX_BZ)
    };

    // 预测步骤
    predict(gyro_unbiased, imu.accel, dt);

    // 观测更新
    updateAccel(imu.accel);
    if (imu.mag[0] != 0.0f || imu.mag[1] != 0.0f || imu.mag[2] != 0.0f) {
        updateMag(imu.mag);
    }

    // 提取估计结果
    extractEstimate(imu.ts);
    return last_;
}

FlyteEKF::Estimate FlyteEKF::updateWithGPS(
    const IMURawData& imu,
    const GPSRawData& gps)
{
    // 先做IMU更新
    update(imu);

    // GPS有效性检查
    if (gps.fix >= 3 && gps.hdop < 5.0f) {
        // 将 GPSRawData 转换为 MsgGpsRaw 用于时间对齐
        Bus::MsgGpsRaw gps_msg;
        gps_msg.lat      = gps.lat;
        gps_msg.lon      = gps.lon;
        gps_msg.alt_msl  = gps.alt;
        gps_msg.vel_ned[0] = gps.vel_ned[0];
        gps_msg.vel_ned[1] = gps.vel_ned[1];
        gps_msg.vel_ned[2] = gps.vel_ned[2];
        gps_msg.hdop     = gps.hdop;
        gps_msg.fix      = gps.fix;
        gps_msg.ts       = gps.ts;

        Bus::MsgGpsRaw aligned = timeAlignGPS(gps_msg);

        // GPS速度更新
        f32 vel_ned[3] = {
            aligned.vel_ned[0],
            aligned.vel_ned[1],
            aligned.vel_ned[2]
        };
        if (aligned.hdop < 2.0f) {
            updateVelocity(vel_ned);
        }

        // GPS位置更新：WGS84 → NED 坐标转换
        // 自动设置参考点（首次有效GPS）
        if (!ref_set_) {
            ref_lat_ = aligned.lat;
            ref_lon_ = aligned.lon;
            ref_alt_ = aligned.alt_msl;
            ref_set_ = true;
        }

        f32 pos_ned[3];
        gpsToNED(aligned.lat, aligned.lon, aligned.alt_msl,
                 pos_ned[0], pos_ned[1], pos_ned[2]);

        if (aligned.hdop < 3.0f) {
            updatePosition(pos_ned);
        }

        last_gps_ts_ = aligned.ts;
    }

    extractEstimate(imu.ts);
    return last_;
}

FlyteEKF::Estimate FlyteEKF::updateBaro(const Bus::MsgBaro& baro) {
    if (initialized_) {
        updateBaroAltitude(baro.altitude_m);
        last_baro_ts_ = baro.ts;
    }
    return last_;
}

// ════════════════════════════════════════════════════════════════
//  预测步骤
// ════════════════════════════════════════════════════════════════

void FlyteEKF::predict(const f32 gyro[3], const f32 accel[3], f32 dt) {
    if (dt <= 0.0f) return;

    // ── 当前状态 ──
    f32 q[4] = { X_(IDX_Q0), X_(IDX_Q1), X_(IDX_Q2), X_(IDX_Q3) };
    f32 bx = X_(IDX_BX), by = X_(IDX_BY), bz = X_(IDX_BZ);
    f32 vn = X_(IDX_VN), ve = X_(IDX_VE), vd = X_(IDX_VD);
    f32 pn = X_(IDX_PN), pe = X_(IDX_PE), pd = X_(IDX_PD);
    f32 ax_bias = X_(IDX_AX), ay_bias = X_(IDX_AY);

    // ── 四元数预测 ──
    // 小角近似：δq = [1, 0.5*ωx*dt, 0.5*ωy*dt, 0.5*ωz*dt]
    f32 dq[4] = {
        1.0f,
        0.5f * gyro[0] * dt,
        0.5f * gyro[1] * dt,
        0.5f * gyro[2] * dt
    };
    qNormalize(dq);

    // q_new = q ⊗ δq
    f32 q_new[4];
    qMultiply(q, dq, q_new);
    qNormalize(q_new);

    // ── 旋转矩阵 ──
    Eigen::Matrix3f R = qToRotationMatrix(q_new);

    // ── 速度预测 ──
    // 去偏差后的加速度
    f32 accel_unbiased[3] = {
        accel[0] - ax_bias,
        accel[1] - ay_bias,
        accel[2]
    };

    // 机体坐标系加速度转换到NED: a_ned = R * a_body
    Eigen::Vector3f a_body(accel_unbiased[0], accel_unbiased[1], accel_unbiased[2]);
    Eigen::Vector3f a_ned = R * a_body;

    // v_new = v_old + (a_ned - g) * dt
    f32 vn_new = vn + (a_ned(0))             * dt;
    f32 ve_new = ve + (a_ned(1))             * dt;
    f32 vd_new = vd + (a_ned(2) + GRAVITY_MSS) * dt;   // NED中重力为+g

    // ── 位置预测 ──
    f32 pn_new = pn + vn * dt;
    f32 pe_new = pe + ve * dt;
    f32 pd_new = pd + vd * dt;

    // ── 偏差预测（随机游走，保持不变）──
    // bx, by, bz, ax, ay 不变

    // ── 更新状态向量 ──
    X_(IDX_Q0) = q_new[0];
    X_(IDX_Q1) = q_new[1];
    X_(IDX_Q2) = q_new[2];
    X_(IDX_Q3) = q_new[3];
    X_(IDX_VN) = vn_new;
    X_(IDX_VE) = ve_new;
    X_(IDX_VD) = vd_new;
    X_(IDX_PN) = pn_new;
    X_(IDX_PE) = pe_new;
    X_(IDX_PD) = pd_new;
    // 偏差不变，无需再赋值

    // ── 协方差预测 P = F * P * F^T + Q ──

    // 构建状态转移雅可比矩阵 F (15×15)
    Eigen::MatrixXf F = Eigen::MatrixXf::Identity(STATE_DIM, STATE_DIM);

    // F(q, δω): 四元数对角速率的偏导
    // ∂q_new/∂ω = 0.5 * dt * [0, -q1, -q2, -q3;
    //                           q0,  q3, -q2;
    //                          -q3,  q0,  q1;
    //                           q2, -q1,  q0]  (简化近似)
    // 这里使用小角近似后的雅可比
    f32 half_dt = 0.5f * dt;
    // ∂q0/∂bx..bz: 未直接依赖（δq中用的是去偏差后的ω）
    // 但 ω_unbiased = gyro_measured - b，所以 ∂q/∂b = -∂q/∂ω
    F(IDX_Q0, IDX_BX) =  half_dt * q[1];
    F(IDX_Q0, IDX_BY) =  half_dt * q[2];
    F(IDX_Q0, IDX_BZ) =  half_dt * q[3];
    F(IDX_Q1, IDX_BX) = -half_dt * q[0];
    F(IDX_Q1, IDX_BY) =  half_dt * q[3];
    F(IDX_Q1, IDX_BZ) = -half_dt * q[2];
    F(IDX_Q2, IDX_BX) = -half_dt * q[3];
    F(IDX_Q2, IDX_BY) = -half_dt * q[0];
    F(IDX_Q2, IDX_BZ) =  half_dt * q[1];
    F(IDX_Q3, IDX_BX) =  half_dt * q[2];
    F(IDX_Q3, IDX_BY) = -half_dt * q[1];
    F(IDX_Q3, IDX_BZ) = -half_dt * q[0];

    // F(v, v): 速度对速度的雅可比已为 I
    // F(v, q): 速度对四元数的偏导 (加速度投影 R*a 依赖于 q)
    // 简化处理：忽略速度对四元数的耦合（小幅运动下近似可接受）
    // 更精确的实现应计算 ∂(R*a)/∂q，但增加计算量显著

    // F(v, a_bias): 速度对加速度计偏差的偏导
    // v_new = v_old + R * (a_measured - a_bias) * dt - [0,0,g]*dt
    // ∂v_n/∂ax = -R(0,0)*dt, ∂v_n/∂ay = -R(0,1)*dt
    // ∂v_e/∂ax = -R(1,0)*dt, ∂v_e/∂ay = -R(1,1)*dt
    // ∂v_d/∂ax = -R(2,0)*dt, ∂v_d/∂ay = -R(2,1)*dt
    F(IDX_VN, IDX_AX) = -R(0, 0) * dt;
    F(IDX_VN, IDX_AY) = -R(0, 1) * dt;
    F(IDX_VE, IDX_AX) = -R(1, 0) * dt;
    F(IDX_VE, IDX_AY) = -R(1, 1) * dt;
    F(IDX_VD, IDX_AX) = -R(2, 0) * dt;
    F(IDX_VD, IDX_AY) = -R(2, 1) * dt;

    // F(p, v): 位置对速度的雅可比
    F(IDX_PN, IDX_VN) = dt;
    F(IDX_PE, IDX_VE) = dt;
    F(IDX_PD, IDX_VD) = dt;

    // ── 过程噪声矩阵 Q ──
    Eigen::MatrixXf Q = Eigen::MatrixXf::Zero(STATE_DIM, STATE_DIM);

    // 四元数过程噪声（来自陀螺噪声）
    f32 qn2 = np_.gyro_noise * np_.gyro_noise * dt;
    Q(IDX_Q1, IDX_Q1) = 0.25f * qn2;
    Q(IDX_Q2, IDX_Q2) = 0.25f * qn2;
    Q(IDX_Q3, IDX_Q3) = 0.25f * qn2;
    Q(IDX_Q0, IDX_Q0) = 0.25f * qn2;

    // 陀螺偏差随机游走
    f32 bn2 = np_.bias_rw * np_.bias_rw * dt;
    Q(IDX_BX, IDX_BX) = bn2;
    Q(IDX_BY, IDX_BY) = bn2;
    Q(IDX_BZ, IDX_BZ) = bn2;

    // 速度过程噪声
    f32 vn2 = np_.vel_noise * np_.vel_noise * dt;
    Q(IDX_VN, IDX_VN) = vn2;
    Q(IDX_VE, IDX_VE) = vn2;
    Q(IDX_VD, IDX_VD) = vn2;

    // 位置过程噪声
    f32 pn2 = np_.pos_noise * np_.pos_noise * dt;
    Q(IDX_PN, IDX_PN) = pn2;
    Q(IDX_PE, IDX_PE) = pn2;
    Q(IDX_PD, IDX_PD) = pn2;

    // 加速度计偏差随机游走
    f32 an2 = np_.accel_bias_rw * np_.accel_bias_rw * dt;
    Q(IDX_AX, IDX_AX) = an2;
    Q(IDX_AY, IDX_AY) = an2;

    // ── 协方差传播 ──
    P_ = F * P_ * F.transpose() + Q;

    // 对称性保证
    P_ = (P_ + P_.transpose()) * 0.5f;
}

// ════════════════════════════════════════════════════════════════
//  观测更新方法
// ════════════════════════════════════════════════════════════════

void FlyteEKF::updateAccel(const f32 accel[3]) {
    // 归一化加速度计测量（假设静止或低动态时近似重力方向）
    f32 ax = accel[0], ay = accel[1], az = accel[2];
    f32 norm = sqrtf(ax * ax + ay * ay + az * az);
    if (norm < 5.0f || norm > 15.0f) {
        // 非正常重力范围，跳过更新
        return;
    }
    ax /= norm; ay /= norm; az /= norm;

    // 从当前四元数计算旋转矩阵
    f32 q[4] = { X_(IDX_Q0), X_(IDX_Q1), X_(IDX_Q2), X_(IDX_Q3) };
    Eigen::Matrix3f R = qToRotationMatrix(q);

    // 预测的重力方向（NED坐标系中重力为 [0, 0, 1]）
    // 在机体坐标系中的预测：g_body = R^T * [0, 0, 1]
    Eigen::Vector3f g_pred = R.transpose() * Eigen::Vector3f(0, 0, 1);

    // 新息（innovation）：测量 - 预测
    Eigen::Vector2f z;
    z(0) = ax - g_pred(0);
    z(1) = ay - g_pred(1);

    // 观测矩阵 H (2×15)：加速度计观测只对 roll/pitch 敏感
    // ∂g_body/∂q 的前两行（x和y分量）
    Eigen::MatrixXf H = Eigen::MatrixXf::Zero(2, STATE_DIM);

    // ∂(R^T * [0,0,1])_x / ∂q
    // g_body_x = 2*(q1*q3 - q0*q2)
    H(0, IDX_Q0) = -2.0f * q[2];
    H(0, IDX_Q1) =  2.0f * q[3];
    H(0, IDX_Q2) = -2.0f * q[0];
    H(0, IDX_Q3) =  2.0f * q[1];

    // ∂(R^T * [0,0,1])_y / ∂q
    // g_body_y = 2*(q0*q1 + q2*q3)
    H(1, IDX_Q0) =  2.0f * q[1];
    H(1, IDX_Q1) =  2.0f * q[0];
    H(1, IDX_Q2) =  2.0f * q[3];
    H(1, IDX_Q3) =  2.0f * q[2];

    // 观测噪声
    Eigen::Matrix2f R_obs = Eigen::Matrix2f::Identity() * (np_.accel_noise * np_.accel_noise);

    // 卡尔曼增益
    Eigen::MatrixXf S = H * P_ * H.transpose() + R_obs;
    Eigen::MatrixXf K = P_ * H.transpose() * S.inverse();

    // 状态更新
    Eigen::VectorXf dx = K * z;
    X_ += dx;

    // 四元数重新归一化
    f32 q_updated[4] = { X_(IDX_Q0), X_(IDX_Q1), X_(IDX_Q2), X_(IDX_Q3) };
    qNormalize(q_updated);
    X_(IDX_Q0) = q_updated[0];
    X_(IDX_Q1) = q_updated[1];
    X_(IDX_Q2) = q_updated[2];
    X_(IDX_Q3) = q_updated[3];

    // 协方差更新: P = (I - K*H) * P
    Eigen::MatrixXf I_KH = Eigen::MatrixXf::Identity(STATE_DIM, STATE_DIM) - K * H;
    P_ = I_KH * P_;

    // 对称性保证
    P_ = (P_ + P_.transpose()) * 0.5f;
}

void FlyteEKF::updateMag(const f32 mag[3]) {
    f32 mx = mag[0], my = mag[1], mz = mag[2];
    f32 norm = sqrtf(mx * mx + my * my + mz * mz);
    if (norm < 1.0f) return;
    mx /= norm; my /= norm; mz /= norm;

    // 从当前四元数计算偏航角
    f32 q[4] = { X_(IDX_Q0), X_(IDX_Q1), X_(IDX_Q2), X_(IDX_Q3) };
    Vec3 euler = qToEuler(q);
    f32 yaw_pred = euler.z;

    // 从磁力计计算偏航角（简化：假设磁北方向已知）
    f32 yaw_mag = atan2f(-my, mx);

    // 新息
    f32 innov = yaw_mag - yaw_pred;
    // 归一化到 [-π, π]
    while (innov > M_PI)  innov -= 2.0f * static_cast<f32>(M_PI);
    while (innov < -M_PI) innov += 2.0f * static_cast<f32>(M_PI);

    // 观测矩阵 H (1×15)：偏航对四元数的偏导
    // yaw = atan2(2*(q0*q3+q1*q2), 1-2*(q2^2+q3^2))
    // ∂yaw/∂q0 = 2*q3 / denom, ∂yaw/∂q1 = 2*q2 / denom, etc.
    f32 q0 = q[0], q1 = q[1], q2 = q[2], q3 = q[3];
    f32 siny = 2.0f * (q0 * q3 + q1 * q2);
    f32 cosy = 1.0f - 2.0f * (q2 * q2 + q3 * q3);
    f32 denom = siny * siny + cosy * cosy;
    if (fabsf(denom) < 1e-8f) return;

    Eigen::MatrixXf H = Eigen::MatrixXf::Zero(1, STATE_DIM);
    H(0, IDX_Q0) =  2.0f * q3 / denom;
    H(0, IDX_Q1) =  2.0f * q2 / denom;
    H(0, IDX_Q2) =  2.0f * q1 / denom;
    H(0, IDX_Q3) =  2.0f * q0 / denom;

    // 观测噪声
    f32 R_mag = np_.mag_noise * np_.mag_noise;

    // 卡尔曼增益
    Eigen::MatrixXf S = H * P_ * H.transpose();
    S(0, 0) += R_mag;
    Eigen::MatrixXf K = P_ * H.transpose() * S.inverse();

    // 状态更新
    Eigen::VectorXf dx = K * Eigen::Matrix<f32, 1, 1>(innov);
    X_ += dx;

    // 四元数重新归一化
    f32 q_updated[4] = { X_(IDX_Q0), X_(IDX_Q1), X_(IDX_Q2), X_(IDX_Q3) };
    qNormalize(q_updated);
    X_(IDX_Q0) = q_updated[0];
    X_(IDX_Q1) = q_updated[1];
    X_(IDX_Q2) = q_updated[2];
    X_(IDX_Q3) = q_updated[3];

    // 协方差更新
    Eigen::MatrixXf I_KH = Eigen::MatrixXf::Identity(STATE_DIM, STATE_DIM) - K * H;
    P_ = I_KH * P_;
    P_ = (P_ + P_.transpose()) * 0.5f;
}

void FlyteEKF::updateVelocity(const f32 vel_ned[3]) {
    // 观测矩阵 H (3×15)：直接观测 vn, ve, vd
    Eigen::MatrixXf H = Eigen::MatrixXf::Zero(3, STATE_DIM);
    H(0, IDX_VN) = 1.0f;
    H(1, IDX_VE) = 1.0f;
    H(2, IDX_VD) = 1.0f;

    // 新息
    Eigen::Vector3f z;
    z(0) = vel_ned[0] - X_(IDX_VN);
    z(1) = vel_ned[1] - X_(IDX_VE);
    z(2) = vel_ned[2] - X_(IDX_VD);

    // GPS速度观测噪声（根据HDOP缩放）
    f32 gps_vel_var = 0.5f * 0.5f;  // 0.5 m/s 标准差
    Eigen::Matrix3f R_obs = Eigen::Matrix3f::Identity() * gps_vel_var;

    // 卡尔曼增益
    Eigen::Matrix3f S = H * P_ * H.transpose() + R_obs;
    Eigen::MatrixXf K = P_ * H.transpose() * S.inverse();

    // 状态更新
    Eigen::VectorXf dx = K * z;
    X_ += dx;

    // 协方差更新
    Eigen::MatrixXf I_KH = Eigen::MatrixXf::Identity(STATE_DIM, STATE_DIM) - K * H;
    P_ = I_KH * P_;
    P_ = (P_ + P_.transpose()) * 0.5f;
}

void FlyteEKF::updatePosition(const f32 pos_ned[3]) {
    // 观测矩阵 H (3×15)：直接观测 pn, pe, pd
    Eigen::MatrixXf H = Eigen::MatrixXf::Zero(3, STATE_DIM);
    H(0, IDX_PN) = 1.0f;
    H(1, IDX_PE) = 1.0f;
    H(2, IDX_PD) = 1.0f;

    // 新息
    Eigen::Vector3f z;
    z(0) = pos_ned[0] - X_(IDX_PN);
    z(1) = pos_ned[1] - X_(IDX_PE);
    z(2) = pos_ned[2] - X_(IDX_PD);

    // GPS位置观测噪声
    f32 gps_pos_var = 3.0f * 3.0f;  // 3 m 标准差
    Eigen::Matrix3f R_obs = Eigen::Matrix3f::Identity() * gps_pos_var;

    // 卡尔曼增益
    Eigen::Matrix3f S = H * P_ * H.transpose() + R_obs;
    Eigen::MatrixXf K = P_ * H.transpose() * S.inverse();

    // 状态更新
    Eigen::VectorXf dx = K * z;
    X_ += dx;

    // 协方差更新
    Eigen::MatrixXf I_KH = Eigen::MatrixXf::Identity(STATE_DIM, STATE_DIM) - K * H;
    P_ = I_KH * P_;
    P_ = (P_ + P_.transpose()) * 0.5f;
}

void FlyteEKF::updateBaroAltitude(f32 altitude_m) {
    // 观测矩阵 H (1×15)：仅观测 pd 分量（气压计高度 = -pd）
    // 注意：NED坐标系中 pd > 0 表示在地平线以下
    // 气压计高度取负号对应 pd
    Eigen::MatrixXf H = Eigen::MatrixXf::Zero(1, STATE_DIM);
    H(0, IDX_PD) = 1.0f;

    // 新息：观测到的 -altitude_m 是 pd（高度向下为正）
    // 此处假设 altitude_m 已经是相对高度，直接对应 -pd
    // 实际使用中需要零点偏置，这里简化为直接更新 pd
    f32 z_val = -altitude_m - X_(IDX_PD);

    // 观测噪声
    f32 R_baro = np_.baro_noise * np_.baro_noise;

    // 卡尔曼增益
    Eigen::MatrixXf S = H * P_ * H.transpose();
    S(0, 0) += R_baro;
    Eigen::MatrixXf K = P_ * H.transpose() * S.inverse();

    // 状态更新
    Eigen::VectorXf dx = K * Eigen::Matrix<f32, 1, 1>(z_val);
    X_ += dx;

    // 协方差更新
    Eigen::MatrixXf I_KH = Eigen::MatrixXf::Identity(STATE_DIM, STATE_DIM) - K * H;
    P_ = I_KH * P_;
    P_ = (P_ + P_.transpose()) * 0.5f;
}

// ════════════════════════════════════════════════════════════════
//  工具方法
// ════════════════════════════════════════════════════════════════

void FlyteEKF::qMultiply(const f32 a[4], const f32 b[4], f32 c[4]) {
    c[0] = a[0]*b[0] - a[1]*b[1] - a[2]*b[2] - a[3]*b[3];
    c[1] = a[0]*b[1] + a[1]*b[0] + a[2]*b[3] - a[3]*b[2];
    c[2] = a[0]*b[2] - a[1]*b[3] + a[2]*b[0] + a[3]*b[1];
    c[3] = a[0]*b[3] + a[1]*b[2] - a[2]*b[1] + a[3]*b[0];
}

void FlyteEKF::qNormalize(f32 q[4]) {
    f32 n = sqrtf(q[0]*q[0] + q[1]*q[1] + q[2]*q[2] + q[3]*q[3]);
    if (n < 1e-8f) {
        q[0] = 1.0f; q[1] = 0; q[2] = 0; q[3] = 0;
        return;
    }
    q[0] /= n; q[1] /= n; q[2] /= n; q[3] /= n;
}

Vec3 FlyteEKF::qToEuler(const f32 q[4]) {
    Vec3 e;
    // roll (x-axis rotation)
    f32 sinr_cosp = 2.0f * (q[0]*q[1] + q[2]*q[3]);
    f32 cosr_cosp = 1.0f - 2.0f * (q[1]*q[1] + q[2]*q[2]);
    e.x = atan2f(sinr_cosp, cosr_cosp);

    // pitch (y-axis rotation)
    f32 sinp = 2.0f * (q[0]*q[2] - q[3]*q[1]);
    if (fabsf(sinp) >= 1.0f) {
        e.y = copysignf(static_cast<f32>(M_PI) / 2.0f, sinp);
    } else {
        e.y = asinf(sinp);
    }

    // yaw (z-axis rotation)
    f32 siny_cosp = 2.0f * (q[0]*q[3] + q[1]*q[2]);
    f32 cosy_cosp = 1.0f - 2.0f * (q[2]*q[2] + q[3]*q[3]);
    e.z = atan2f(siny_cosp, cosy_cosp);

    return e;
}

Eigen::Matrix3f FlyteEKF::qToRotationMatrix(const f32 q[4]) {
    Eigen::Matrix3f R;
    f32 q0 = q[0], q1 = q[1], q2 = q[2], q3 = q[3];

    // NED旋转矩阵（从机体系到NED系）
    R(0, 0) = 1.0f - 2.0f*(q2*q2 + q3*q3);
    R(0, 1) = 2.0f*(q1*q2 - q0*q3);
    R(0, 2) = 2.0f*(q1*q3 + q0*q2);

    R(1, 0) = 2.0f*(q1*q2 + q0*q3);
    R(1, 1) = 1.0f - 2.0f*(q1*q1 + q3*q3);
    R(1, 2) = 2.0f*(q2*q3 - q0*q1);

    R(2, 0) = 2.0f*(q1*q3 - q0*q2);
    R(2, 1) = 2.0f*(q2*q3 + q0*q1);
    R(2, 2) = 1.0f - 2.0f*(q1*q1 + q2*q2);

    return R;
}

Bus::MsgGpsRaw FlyteEKF::timeAlignGPS(const Bus::MsgGpsRaw& gps) {
    // 将GPS数据推入缓冲区
    gps_buf_.push(gps);

    // 如果有IMU时间戳，查找时间最接近的GPS数据
    if (last_imu_ts_ > 0) {
        auto opt = gps_buf_.findByTime(last_imu_ts_, 50000);  // 50ms容差
        if (opt.is_some()) {
            return opt.value;
        }
    }

    // 无法对齐时返回最新GPS数据
    auto latest = gps_buf_.latest();
    return latest.is_some() ? latest.value : gps;
}

f32 FlyteEKF::computeConfidence(f32 sigma, f32 sigma_max) {
    // 基于标准差计算置信度 0~1
    // sigma 越小 → 置信度越高
    if (sigma_max <= 0.0f) return 0.0f;
    f32 ratio = sigma / sigma_max;
    f32 conf = 1.0f - ratio;
    return std::max(0.0f, std::min(1.0f, conf));
}

// ════════════════════════════════════════════════════════════════
//  内部辅助：提取估计结果
// ════════════════════════════════════════════════════════════════

void FlyteEKF::extractEstimate(TimeUs ts) {
    // 四元数
    last_.attitude = Quat{X_(IDX_Q0), X_(IDX_Q1), X_(IDX_Q2), X_(IDX_Q3)};

    // 欧拉角
    f32 q[4] = {X_(IDX_Q0), X_(IDX_Q1), X_(IDX_Q2), X_(IDX_Q3)};
    last_.euler_rad = qToEuler(q);

    // 陀螺偏差
    last_.gyro_bias = Vec3{X_(IDX_BX), X_(IDX_BY), X_(IDX_BZ)};

    // NED速度
    last_.velocity_ned = Vec3{X_(IDX_VN), X_(IDX_VE), X_(IDX_VD)};

    // NED位置
    last_.position_ned = Vec3{X_(IDX_PN), X_(IDX_PE), X_(IDX_PD)};

    // 加速度计偏差
    last_.accel_bias_x = X_(IDX_AX);
    last_.accel_bias_y = X_(IDX_AY);

    // 高度（取 -pd）
    last_.altitude_m = -X_(IDX_PD);

    // 置信度（基于协方差对角线元素）
    f32 sigma_att = sqrtf(P_(IDX_Q1, IDX_Q1) + P_(IDX_Q2, IDX_Q2) + P_(IDX_Q3, IDX_Q3));
    last_.confidence_att = computeConfidence(sigma_att, 0.5f);

    f32 sigma_pos = sqrtf((P_(IDX_PN, IDX_PN) + P_(IDX_PE, IDX_PE) + P_(IDX_PD, IDX_PD)) / 3.0f);
    last_.confidence_pos = computeConfidence(sigma_pos, 50.0f);

    f32 sigma_vel = sqrtf((P_(IDX_VN, IDX_VN) + P_(IDX_VE, IDX_VE) + P_(IDX_VD, IDX_VD)) / 3.0f);
    last_.confidence_vel = computeConfidence(sigma_vel, 10.0f);

    last_.ts = ts;
}

} // namespace FlyteOS::Estimation
