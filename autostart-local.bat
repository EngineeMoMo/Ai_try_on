@echo off
chcp 65001 >nul
setlocal EnableExtensions
title 衣序 - 开机自动启动

rem Switches "start Yixu when I sign in to Windows" on or off. On: a shortcut called 衣序 is put into the
rem Startup folder of this Windows account; it runs start-local.bat /logon, minimised. Off: that shortcut
rem is removed. Nothing else on the computer is changed. More about it: docs\deploy-local.md
rem The shortcut holds the place of this folder: after moving the folder, run this again and it offers to
rem point the shortcut here.
rem
rem   autostart-local.bat                 says how it is now, and asks before changing it
rem   autostart-local.bat on|off|status   does that without asking (for testing this file)
rem
rem   YIXU_STARTUP_DIR   another folder than the Startup folder (for testing this file)

set "YIXU_ROOT=%~dp0"
if "%YIXU_ROOT:~-1%"=="\" set "YIXU_ROOT=%YIXU_ROOT:~0,-1%"
set "YIXU_START=%YIXU_ROOT%\start-local.bat"
if not exist "%YIXU_START%" goto no_start

if defined YIXU_STARTUP_DIR goto folder_known
for /f "usebackq delims=" %%D in (`powershell -NoProfile -Command "[Environment]::GetFolderPath('Startup')"`) do set "YIXU_STARTUP_DIR=%%D"
if not defined YIXU_STARTUP_DIR goto no_folder
:folder_known
if not exist "%YIXU_STARTUP_DIR%\" goto no_folder
set "YIXU_LINK=%YIXU_STARTUP_DIR%\衣序.lnk"
set "YIXU_LINK_NOTE=登录 Windows 时启动衣序和试穿模型"

if /i "%~1"=="on" goto on
if /i "%~1"=="off" goto off
if /i "%~1"=="status" goto status
if not "%~1"=="" goto usage

if exist "%YIXU_LINK%" goto ask_off
echo 开机自动启动现在是关着的。
echo.
echo 打开以后，每次登录 Windows 会自己启动试穿模型和衣序，和双击 start-local.bat 一样，
echo 只是不打开浏览器。任务栏上会一直有那两个最小化的窗口，模型会一直占着显存。
echo.
choice /c YN /n /m "要打开吗？按 Y 打开，按 N 不改："
if errorlevel 2 goto unchanged
goto on
:ask_off
call :read_target
if defined YIXU_ELSEWHERE goto ask_elsewhere
echo 开机自动启动现在是开着的。
echo.
choice /c YN /n /m "要关掉吗？按 Y 关掉，按 N 不改："
if errorlevel 2 goto unchanged
goto off
:ask_elsewhere
echo 开机自动启动现在是开着的，不过它启动的是另一个位置的衣序：
echo   %YIXU_LINK_TARGET%
echo 项目文件夹挪过位置的话，那个位置已经没有了，登录以后什么也不会启动。
echo.
choice /c YDN /n /m "按 Y 改成启动这个文件夹里的，按 D 关掉，按 N 不改："
if errorlevel 3 goto unchanged
if errorlevel 2 goto off
goto on

:on
powershell -NoProfile -Command "$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:YIXU_LINK); $s.TargetPath = $env:YIXU_START; $s.Arguments = '/logon'; $s.WorkingDirectory = $env:YIXU_ROOT; $s.WindowStyle = 7; $s.Description = $env:YIXU_LINK_NOTE; $s.Save()"
if errorlevel 1 goto on_failed
if not exist "%YIXU_LINK%" goto on_failed
echo 已经打开。下次登录 Windows 时会自己启动；现在就要用，双击 start-local.bat。
echo 要关掉，再双击一次这个文件。它只往“启动”文件夹里放了这个快捷方式：
echo   %YIXU_LINK%
goto done

:off
if not exist "%YIXU_LINK%" goto off_done
del /f /q "%YIXU_LINK%"
if exist "%YIXU_LINK%" goto off_failed
:off_done
echo 已经关掉。正在运行的不受影响，要停止就关掉任务栏上那两个窗口。
goto done

:status
if not exist "%YIXU_LINK%" goto status_off
call :read_target
if defined YIXU_ELSEWHERE goto status_elsewhere
echo 开
goto end
:status_elsewhere
echo 开，启动的是另一个位置：%YIXU_LINK_TARGET%
goto end
:status_off
echo 关
goto end

rem Where the shortcut that is there points to, and whether that is another place than this folder. One file can be
rem written with long and with short folder names (PROGRA~1), so both are brought to the short form first.
:read_target
set "YIXU_LINK_TARGET="
set "YIXU_ELSEWHERE="
for /f "usebackq delims=" %%T in (`powershell -NoProfile -Command "(New-Object -ComObject WScript.Shell).CreateShortcut($env:YIXU_LINK).TargetPath"`) do set "YIXU_LINK_TARGET=%%T"
if not defined YIXU_LINK_TARGET goto :eof
for %%A in ("%YIXU_LINK_TARGET%") do for %%B in ("%YIXU_START%") do if /i not "%%~sA"=="%%~sB" set "YIXU_ELSEWHERE=1"
goto :eof

:unchanged
echo 没有改。
:done
if not "%~1"=="" goto end
echo.
echo 按任意键关闭。
pause >nul
:end
endlocal
exit /b 0

:usage
echo 用法：autostart-local.bat [on^|off^|status]
endlocal
exit /b 2
:no_start
echo 没有找到 start-local.bat。这个文件要和它放在同一个文件夹里。
goto failed
:no_folder
echo 没有找到这个 Windows 账户的“启动”文件夹，没有改。
goto failed
:on_failed
echo 没有打开成功：快捷方式没有建出来。
goto failed
:off_failed
echo 没有关掉：快捷方式删不掉。可以自己打开这个文件夹，把里面的“衣序”删掉：
echo   %YIXU_STARTUP_DIR%
:failed
if not "%~1"=="" goto failed_end
echo.
pause
:failed_end
endlocal
exit /b 1
