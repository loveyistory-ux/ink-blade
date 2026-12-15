@echo off
chcp 65001 >nul
setlocal

where node >nul 2>nul
if errorlevel 1 (
  if exist "C:\Users\Administrator\.workbuddy-ai\binaries\node\versions\22.22.2-6\node.exe" (
    set "PATH=C:\Users\Administrator\.workbuddy-ai\binaries\node\versions\22.22.2-6;%PATH%"
  ) else (
    echo [错误] 未检测到 Node.js，请先安装 Node.js 20+ 后重试。
    pause
    exit /b 1
  )
)

cd /d "%~dp0"
echo 正在启动《墨刃》联机 PvP 权威服务端 (端口 8787) 与前端开发服务器 (端口 5173)...
start "墨刃 PvP 服务端" cmd /k "set PATH=%PATH% && cd /d "%~dp0" && npm run server"
timeout /t 2 /nobreak >nul
npm run dev
pause
