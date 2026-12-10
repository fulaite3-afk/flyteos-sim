"""
Unit tests for python/geofence/geofence.py — _haversine_distance basics.

任务: CR-2026-002 (带教: 刘总管)
范围: 纯新增测试文件，不修改任何既有代码。

覆盖 4 类情况:
1. 相同点     -> 距离为 0
2. 已知基准   -> 赤道经差 1 度 ≈ 111195 m (±2 m)
3. 对称性     -> d(A, B) == d(B, A)
4. 小距离     -> 同纬度极小经差，结果为小的正值（不被误判为 0）

坐标一律使用中性合成值，不指向任何真实地点。

Run:
    python -m unittest python/geofence/test_haversine_basic.py -v
"""

import math
import os
import sys
import unittest

# 与同目录 test_geofence.py 保持一致的导入方式
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from geofence import GeoPoint, _haversine_distance  # noqa: E402

# 地球半径（米），与 geofence.py 内部常量一致，仅用于推导校验基准值
EARTH_RADIUS_M = 6371000.0

# 中性测试点位（合成值，不对应真实地点）
P_A = GeoPoint(lat=12.5, lon=101.25)
P_B = GeoPoint(lat=-8.75, lon=35.5)
P_C = GeoPoint(lat=52.25, lon=-70.75)


class TestHaversineBasic(unittest.TestCase):
    """_haversine_distance 基础行为校验（单位：米）"""

    def test_same_point_distance_is_zero(self):
        """1. 相同点：距离应为 0"""
        self.assertEqual(_haversine_distance(P_A, P_A), 0.0)
        self.assertEqual(_haversine_distance(GeoPoint(0.0, 0.0), GeoPoint(0.0, 0.0)), 0.0)

    def test_equator_one_degree_baseline(self):
        """2. 已知基准：赤道上经度差 1 度 ≈ 111195 米（允许 ±2 米）"""
        a = GeoPoint(lat=0.0, lon=0.0)
        b = GeoPoint(lat=0.0, lon=1.0)
        self.assertAlmostEqual(_haversine_distance(a, b), 111195.0, delta=2.0)

    def test_symmetry(self):
        """3. 对称性：A→B 与 B→A 距离相等"""
        self.assertEqual(_haversine_distance(P_A, P_B), _haversine_distance(P_B, P_A))
        self.assertAlmostEqual(
            _haversine_distance(P_B, P_C),
            _haversine_distance(P_C, P_B),
            places=9,
        )

    def test_small_distance_is_positive(self):
        """4. 小距离：同纬度极小经差，应为小的正值且不被误判为 0"""
        tiny_lon = 1e-5
        b = GeoPoint(lat=P_A.lat, lon=P_A.lon + tiny_lon)
        d = _haversine_distance(P_A, b)

        self.assertGreater(d, 0.0)
        self.assertLess(d, 10.0)
        # 同纬度极小经差可用 R*cos(lat)*dLon 线性近似，此处校验数量级与吻合度
        expected = EARTH_RADIUS_M * math.cos(math.radians(P_A.lat)) * math.radians(tiny_lon)
        self.assertAlmostEqual(d, expected, places=3)


if __name__ == "__main__":
    unittest.main(verbosity=2)
