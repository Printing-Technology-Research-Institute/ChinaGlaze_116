@echo off
cd /d "%~dp0"
set PYTHONIOENCODING=utf-8
echo 自然連紋搜圖 http://127.0.0.1:8765
python server.py
pause
