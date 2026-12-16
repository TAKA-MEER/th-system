@echo off
chcp 65001 >nul
setlocal EnableExtensions DisableDelayedExpansion
rem sim.cmd - double-click entry for the manual sim (WSL).
rem Runs th_ws\manual_sim.cmd, which calls th_ws\scripts\manual_sim.sh.

set "DISTRO_GIVEN="
if not "%TH_WSL_DISTRO%"=="" set "DISTRO_GIVEN=1"
if "%TH_WSL_DISTRO%"=="" set "TH_WSL_DISTRO=Ubuntu"

set "NO_PAUSE=0"
if "%TH_SIM_NO_PAUSE%"=="1" set "NO_PAUSE=1"

for %%D in ("%~dp0.") do set "WIN_ROOT=%%~fD"

rem 1. Check whether WSL has the Ubuntu distro.
call wsl -d %TH_WSL_DISTRO% -- true >nul 2>&1
if not errorlevel 1 goto :check_docker

if defined DISTRO_GIVEN goto :show_wsl_help
call :ask "WSL の Ubuntu を入れてよいですか？ Y/N"
if not "%ANSWER%"=="y" goto :show_wsl_help
echo 管理者の PowerShell で WSL の Ubuntu を入れます...
powershell -NoProfile -Command "Start-Process wsl -Verb RunAs -ArgumentList '--install','-d','Ubuntu'"
echo 終わったら PC を再起動し、Ubuntu のユーザー名とパスワードを決めてから、もう一度 sim.cmd を開いてください。
set "EXIT_CODE=1"
goto :end

:show_wsl_help
echo WSL の Ubuntu がありません。
echo 管理者の PowerShell で次を実行して入れてください:
echo     wsl --install -d Ubuntu
echo 終わったら PC を再起動し、Ubuntu のユーザー名とパスワードを決めてから、もう一度 sim.cmd を開いてください。
set "EXIT_CODE=1"
goto :end

:check_docker
rem 2. Check whether docker runs inside WSL.
call wsl -d %TH_WSL_DISTRO% -- docker version >nul 2>&1
if not errorlevel 1 goto :run_sim

call :ask "WSL の Ubuntu に Docker を入れてよいですか？ Y/N"
if not "%ANSWER%"=="y" goto :show_docker_help
echo WSL の Ubuntu に Docker を入れます...
set "WSL_USER="
for /F "usebackq delims=" %%U in (`wsl -d %TH_WSL_DISTRO% -- whoami 2^>nul`) do set "WSL_USER=%%U"
if "%WSL_USER%"=="" (
    echo エラー: WSL のユーザー名を取得できませんでした。
    set "EXIT_CODE=1"
    goto :end
)
set "WSL_ROOT="
for /F "usebackq delims=" %%P in (`wsl -d %TH_WSL_DISTRO% -- wslpath -a "%WIN_ROOT%" 2^>nul`) do set "WSL_ROOT=%%P"
if "%WSL_ROOT%"=="" (
    echo エラー: WSL のパス変換に失敗しました。
    set "EXIT_CODE=1"
    goto :end
)
set "WSL_SETUP=%WSL_ROOT%/th_ws/scripts/sim_setup_docker.sh"
call wsl -d %TH_WSL_DISTRO% -u root -- bash "%WSL_SETUP%" "%WSL_USER%"
set "SETUP_RC=%ERRORLEVEL%"
if "%SETUP_RC%"=="0" goto :setup_ok
if "%SETUP_RC%"=="3" goto :setup_reboot
echo Docker を入れられませんでした。インターネットにつながっているか確かめて、もう一度 sim.cmd を開いてください。
set "EXIT_CODE=1"
goto :end

:setup_ok
call wsl -d %TH_WSL_DISTRO% -- docker version >nul 2>&1
if not errorlevel 1 goto :run_sim
:setup_reboot
echo PC を再起動してもう一度 sim.cmd を開いてください。
set "EXIT_CODE=1"
goto :end

:show_docker_help
echo WSL の Ubuntu に Docker が入っていないか、動いていません。
echo もう一度 sim.cmd を開き、Y を選んで入れてください。
set "EXIT_CODE=1"
goto :end

:run_sim
call "%~dp0th_ws\manual_sim.cmd" --scene default --open %*
set "EXIT_CODE=%ERRORLEVEL%"
if "%EXIT_CODE%"=="0" goto :end
if "%EXIT_CODE%"=="130" goto :end
echo エラーで止まりました。上の文とログを見てください
goto :end

:end
if "%NO_PAUSE%"=="0" pause
endlocal & exit /b %EXIT_CODE%

:ask
set "ANSWER="
set /p "ANSWER=%~1 "
set "ANSWER=%ANSWER: =%"
if /i "%ANSWER%"=="y" (set "ANSWER=y") else (set "ANSWER=n")
exit /b 0
