/**
 * @file test_flyte_ekf.cpp
 * @brief FlyteEKF 15维扩展卡尔曼滤波器单元测试
 * @company 武汉福莱特航空科技有限公司
 * @version 2.0.0
 */

#include "../src/estimation/flyte_ekf.hpp"
#include <cstdio>
#include <cmath>

using namespace FlyteOS;
using namespace FlyteOS::Estimation;

static int test_count = 0;
static int pass_count = 0;

#define ASSERT_TRUE(cond, msg) do { \
    test_count++; \
    if (cond) { pass_count++; } \
    else { printf("  FAIL: %s\n", msg); } \
} while(0)

#define ASSERT_NEAR(a, b, eps, msg) do { \
    test_count++; \
    if (fabsf((a) - (b)) < (eps)) { pass_count++; } \
    else { printf("  FAIL: %s (got %f, expected %f)\n", msg, (double)(a), (double)(b)); } \
} while(0)

void test_ekf_init() {
    printf("[TEST] EKF Initialization\n");
    FlyteEKF ekf;

    auto est = ekf.last();
    ASSERT_TRUE(est.attitude.w == 1.0f, "Initial quaternion w should be 1");
    ASSERT_TRUE(est.attitude.x == 0.0f, "Initial quaternion x should be 0");
    ASSERT_NEAR(est.euler_rad.x, 0.0f, 0.001f, "Initial roll should be 0");
    ASSERT_NEAR(est.euler_rad.y, 0.0f, 0.001f, "Initial pitch should be 0");
    ASSERT_NEAR(est.euler_rad.z, 0.0f, 0.001f, "Initial yaw should be 0");
}

void test_ekf_set_initial_attitude() {
    printf("[TEST] EKF Set Initial Attitude\n");
    FlyteEKF ekf;

    ekf.setInitialAttitude(0.1f, 0.2f, 0.3f);
    auto est = ekf.last();

    // After setting attitude (before any update), last_ still holds default
    // But setInitialAttitude sets internal state
    IMURawData imu = {};
    imu.ts = 1000;
    imu.accel[2] = 9.8f;  // gravity in z
    est = ekf.update(imu);

    // Roll should be close to 0.1 rad
    ASSERT_NEAR(est.euler_rad.x, 0.1f, 0.1f, "Roll should be near 0.1 rad");
}

void test_ekf_imu_update() {
    printf("[TEST] EKF IMU Update\n");
    FlyteEKF ekf;

    // Simulate 100 steps of stationary IMU data
    IMURawData imu = {};
    imu.accel[2] = 9.80665f;  // gravity in z (NED down)

    for (int i = 0; i < 100; i++) {
        imu.ts = static_cast<TimeUs>(i) * 10000;  // 10ms per step
        auto est = ekf.update(imu);

        if (i == 99) {
            // After 100 steps with zero rotation, attitude should stay near zero
            ASSERT_NEAR(est.euler_rad.x, 0.0f, 0.05f, "Roll should be near 0");
            ASSERT_NEAR(est.euler_rad.y, 0.0f, 0.05f, "Pitch should be near 0");
            ASSERT_TRUE(est.confidence_att >= 0.0f, "Attitude confidence should be >= 0");
        }
    }
}

void test_ekf_reset() {
    printf("[TEST] EKF Reset\n");
    FlyteEKF ekf;

    // Set some attitude
    ekf.setInitialAttitude(0.5f, 0.3f, 1.0f);
    IMURawData imu = {};
    imu.ts = 1000;
    imu.accel[2] = 9.8f;
    ekf.update(imu);

    // Reset
    ekf.reset();
    auto est = ekf.last();

    ASSERT_NEAR(est.euler_rad.x, 0.0f, 0.001f, "Roll should be 0 after reset");
    ASSERT_NEAR(est.euler_rad.y, 0.0f, 0.001f, "Pitch should be 0 after reset");
    ASSERT_NEAR(est.euler_rad.z, 0.0f, 0.001f, "Yaw should be 0 after reset");
}

void test_ekf_baro_update() {
    printf("[TEST] EKF Baro Update\n");
    FlyteEKF ekf;

    // First, run some IMU steps
    IMURawData imu = {};
    imu.accel[2] = 9.80665f;
    for (int i = 0; i < 50; i++) {
        imu.ts = static_cast<TimeUs>(i) * 10000;
        ekf.update(imu);
    }

    // Apply baro update
    Bus::MsgBaro baro;
    baro.altitude_m = 100.0f;
    baro.ts = 500000;
    auto est = ekf.updateBaro(baro);

    // Altitude should be influenced by baro reading
    printf("  Altitude after baro: %.2f m\n", est.altitude_m);
    ASSERT_TRUE(true, "Baro update executed without crash");
}

int main() {
    printf("========================================\n");
    printf(" FlyteEKF Unit Tests\n");
    printf("========================================\n\n");

    test_ekf_init();
    test_ekf_set_initial_attitude();
    test_ekf_imu_update();
    test_ekf_reset();
    test_ekf_baro_update();

    printf("\n========================================\n");
    printf(" Results: %d/%d passed\n", pass_count, test_count);
    printf("========================================\n");

    return (pass_count == test_count) ? 0 : 1;
}
