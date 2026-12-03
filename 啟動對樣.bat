@echo off
cd /d "%~dp0"
set PYTHONIOENCODING=utf-8
echo 石紋對樣 http://127.0.0.1:8765
python server.py
pause
