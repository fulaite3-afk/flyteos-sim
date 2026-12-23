@echo off
chcp 65001 >nul
echo ============================================
echo  FR-39 下行触达闭环 demo - 师傅版（云中鹤）
echo  董事会演示用
echo ============================================
echo.
echo 演示模式：360倍速（1小时=10秒，约1分钟看完）
set DEMO_SCALE=360
node run_demo.js
echo.
pause
