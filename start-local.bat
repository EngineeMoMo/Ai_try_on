@echo off
chcp 65001 >nul
setlocal EnableExtensions
title 衣序 - 启动

rem Starts the try-on model and the Yixu server, each in a window of its own, waits until both answer,
rem and opens the app in the browser. Whatever is already running is left as it is, so it is safe to
rem run twice. What each step does, and how to do it by hand: docs\deploy-local.md
rem
rem In its window each of the two is started again when it stops by itself (tools\keep-running.py). A window
rem that is busy starting its program again counts as running too: no second one is opened beside it.
rem
rem   start-local.bat /logon   the way autostart-local.bat has it run when Windows starts: no browser and
rem                            no question; its window closes when all is well and stays when not
rem
rem These may be set before running it; otherwise the usual values are used:
rem   YIXU_PORT, YIXU_MODEL_PORT, YIXU_ACCESS_TOKEN_FILE, YIXU_DATA_DIR
rem   YIXU_START_QUIET=1   no browser, no question, no waiting for a key (for testing this file)

set "LOGON="
if /i "%~1"=="/logon" set "LOGON=1"
rem How long it waits for the server, in rounds of about a second. Right after signing in the computer is busy
rem with everything else that starts, so there it waits longer.
set "PATIENCE=60"
set "WAITED=一分钟"
if defined LOGON set "PATIENCE=180"
if defined LOGON set "WAITED=三分钟"

set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"
cd /d "%ROOT%"

set "API_PY=%ROOT%\services\api\.venv\Scripts\python.exe"
set "MODEL_DIR=%ROOT%\services\local-models\fashn-vton"
set "MODEL_PY=%MODEL_DIR%\.venv\Scripts\python.exe"
set "WEB=%ROOT%\apps\mobile\dist\build\h5\index.html"
if not defined YIXU_PORT set "YIXU_PORT=8000"
if not defined YIXU_MODEL_PORT set "YIXU_MODEL_PORT=9000"
if not defined YIXU_ACCESS_TOKEN_FILE set "YIXU_ACCESS_TOKEN_FILE=%ROOT%\services\api\.data\access-token.txt"
set "APP=http://127.0.0.1:%YIXU_PORT%"
set "MODEL=http://127.0.0.1:%YIXU_MODEL_PORT%"
set "CURL=%SystemRoot%\System32\curl.exe"
if not exist "%CURL%" set "CURL=curl.exe"

if not exist "%API_PY%" goto no_backend
if not exist "%WEB%" goto no_build

rem The access token is made once and never shown.
if exist "%YIXU_ACCESS_TOKEN_FILE%" goto token_ready
echo 第一次启动，先生成访问口令。
"%API_PY%" "%ROOT%\tools\create-access-token.py" --path "%YIXU_ACCESS_TOKEN_FILE%" >nul
if errorlevel 1 goto token_failed
echo 访问口令在这个文件里，不要发给别人：
echo   %YIXU_ACCESS_TOKEN_FILE%
:token_ready

rem The model. Without it the server still starts, and the app says that photo try-on is not available.
set "YIXU_LOCAL_MODEL_URL="
set "MODEL_PORT_BUSY="
if not exist "%MODEL_PY%" goto model_missing
set "YIXU_LOCAL_MODEL_URL=%MODEL%"
call :model_answers
if not errorlevel 1 goto model_running
"%API_PY%" tools\keep-running.py --held model-%YIXU_MODEL_PORT%
if not errorlevel 1 goto model_restarting
rem No window keeps a model, yet something has its port and does not answer as the model: a model whose window was
rem ended without it, or another program. A second model would only be started again and again against that port.
call :listening %YIXU_MODEL_PORT%
if not errorlevel 1 goto model_port_busy
echo 启动试穿模型。
start "衣序 - 试穿模型" /min /d "%ROOT%" cmd /k ""%API_PY%" tools\keep-running.py --name model --one model-%YIXU_MODEL_PORT% --cwd "%MODEL_DIR%" -- "%MODEL_PY%" server.py"
goto server
:model_restarting
echo 试穿模型的窗口开着，它正在重新启动。
goto server
:model_running
echo 试穿模型已经在运行。
goto server
:model_port_busy
echo %YIXU_MODEL_PORT% 端口已经有程序占着，没有再启动一个试穿模型。衣序照常启动。
echo 如果占着它的是上一次没关掉的试穿模型，等它加载好试穿就能用；如果是别的程序，办法在 docs\deploy-local.md 的“出问题时”。
set "MODEL_PORT_BUSY=1"
goto server
:model_missing
echo 这台电脑上没有装试穿模型，只启动衣序，试穿会写着不可用。

:server
call :server_ok
if not errorlevel 1 goto server_running
"%API_PY%" tools\keep-running.py --held server-%YIXU_PORT%
if not errorlevel 1 goto server_restarting
call :listening %YIXU_PORT%
if not errorlevel 1 goto port_busy
echo 启动衣序。
start "衣序 - 服务" /min /d "%ROOT%" cmd /k ""%API_PY%" tools\keep-running.py --name server --one server-%YIXU_PORT% -- "%API_PY%" tools\start-server.py --port %YIXU_PORT%"
goto wait_server
:server_restarting
echo 衣序的窗口开着，它正在重新启动。
goto wait_server
:server_running
echo 衣序已经在运行。

:wait_server
set /a TRIES=0
:wait_server_again
call :server_ok
if not errorlevel 1 goto wait_model
set /a TRIES+=1
if %TRIES% geq %PATIENCE% goto server_failed
ping -n 2 127.0.0.1 >nul
goto wait_server_again

:wait_model
if not defined YIXU_LOCAL_MODEL_URL goto ready
rem Whatever has the model's port was not started here: there is no window to look into, and nothing to wait for.
if defined MODEL_PORT_BUSY goto ready
call :model_ready
if not errorlevel 1 goto ready
echo 等试穿模型加载好，一般十秒左右。
set /a TRIES=0
:wait_model_again
call :model_ready
if not errorlevel 1 goto ready
set /a TRIES+=1
if %TRIES% geq 120 goto model_slow
ping -n 2 127.0.0.1 >nul
goto wait_model_again
:model_slow
echo 试穿模型两分钟还没有加载好。看一下标题是“衣序 - 试穿模型”的窗口里写了什么。
echo 衣序本身已经启动，模型好了以后试穿自己会变成可用。

:ready
echo.
echo 好了，衣序的地址是 %APP%/
echo.
echo 任务栏上有两个最小化的窗口：“衣序 - 试穿模型”和“衣序 - 服务”。
echo 用的时候它们要一直开着，把这两个窗口关掉就是停止。
echo 哪一个中途自己停了，会在它的窗口里重新启动。
echo.
echo 在衣序里点“我的”，再点“试穿服务”，把访问口令粘贴进去，点“保存并连接”。
if defined YIXU_START_QUIET goto end
if defined LOGON goto end
start "" "%APP%/"
echo.
choice /c YN /n /m "要把访问口令复制到剪贴板吗？按 Y 复制，按 N 不复制："
if errorlevel 2 goto finished
powershell -NoProfile -Command "Set-Clipboard -Value ((Get-Content -Raw -LiteralPath $env:YIXU_ACCESS_TOKEN_FILE).Trim())"
if errorlevel 1 goto copy_failed
echo 已经复制。粘贴以后再复制点别的东西，口令就不在剪贴板里了。
goto finished
:copy_failed
echo 没有复制成功。用记事本打开这个文件，自己复制：
echo   %YIXU_ACCESS_TOKEN_FILE%
:finished
echo.
echo 这个窗口可以关掉了，按任意键关闭。
pause >nul
:end
endlocal
exit /b 0

:no_backend
echo 没有找到后端环境：
echo   %API_PY%
echo 按 docs\quickstart.md 的第 2 步装好以后再来。
goto failed
:no_build
echo 网页应用还没有构建，做法在 docs\deploy-local.md 的 1.1。
goto failed
:token_failed
echo 访问口令没有生成成功，衣序没有启动。
goto failed
:port_busy
echo %YIXU_PORT% 端口被别的程序占着，衣序没有启动。
goto failed
:server_failed
echo 等了%WAITED%，衣序没有准备好。看一下标题是“衣序 - 服务”的窗口里写了什么。
:failed
echo.
rem Started by Windows there is nobody in front of this window: it stays, and its title says why.
if defined LOGON title 衣序 - 没有启动
if not defined YIXU_START_QUIET pause
endlocal
exit /b 1

rem Questions, answered with errorlevel 0 for yes. A port that nothing listens on is not asked at all: on Windows
rem that takes two seconds to fail, and a round of waiting would take three seconds instead of one.
:listening
netstat -ano -p TCP | findstr /r /c:":%~1 .*LISTENING" >nul
exit /b %errorlevel%

:server_ok
call :listening %YIXU_PORT%
if errorlevel 1 exit /b 1
"%CURL%" -s -m 3 "%APP%/api/health" 2>nul | findstr /c:"\"status\":\"ok\"" >nul
exit /b %errorlevel%

:model_answers
call :listening %YIXU_MODEL_PORT%
if errorlevel 1 exit /b 1
"%CURL%" -s -m 3 "%MODEL%/health" 2>nul | findstr /c:"\"ready\"" >nul
exit /b %errorlevel%

:model_ready
call :listening %YIXU_MODEL_PORT%
if errorlevel 1 exit /b 1
"%CURL%" -s -m 3 "%MODEL%/health" 2>nul | findstr /r /c:"\"ready\": *true" >nul
exit /b %errorlevel%
