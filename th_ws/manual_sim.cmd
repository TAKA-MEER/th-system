@echo off
chcp 65001 >nul
setlocal EnableExtensions DisableDelayedExpansion
rem manual_sim.cmd - entry point from Windows to manual_sim.sh in WSL.
rem The WebUI dist is built by Windows node; --no-webui-build is passed to .sh.
rem The distro is WSL Ubuntu (override with TH_WSL_DISTRO).

set "TH_WSL_DISTRO=%TH_WSL_DISTRO%"
if "%TH_WSL_DISTRO%"=="" set "TH_WSL_DISTRO=Ubuntu"

rem Convert %~dp0 (the folder of this file) to a WSL path.
for %%D in ("%~dp0.") do set "WIN_ROOT=%%~fD"
set "WSL_ROOT="
for /F "usebackq delims=" %%P in (`wsl -d %TH_WSL_DISTRO% -- wslpath -a "%WIN_ROOT%" 2^>nul`) do set "WSL_ROOT=%%P"
if "%WSL_ROOT%"=="" (
    echo エラー: WSL のパス変換に失敗しました。WSL（%TH_WSL_DISTRO%）が起動できるか確認してください。
    exit /b 1
)
set "WSL_SCRIPT=%WSL_ROOT%/scripts/manual_sim.sh"

rem If npm is missing on Windows, skip the Windows build and pass
rem --webui-docker so the .sh side builds the WebUI in the node container.
set "BUILD_FLAG=--no-webui-build"
where npm >nul 2>&1
if errorlevel 1 (
    set "BUILD_FLAG=--webui-docker"
    goto :args_start
)

rem Build the WebUI dist with Windows npm if it is missing or older than src / package-lock.json.
powershell -NoProfile -Command "$dist = Join-Path $env:WIN_ROOT 'web_ui\dist\index.html'; $src = Join-Path $env:WIN_ROOT 'web_ui\src'; $lock = Join-Path $env:WIN_ROOT 'web_ui\package-lock.json'; $old = $true; if (Test-Path -LiteralPath $dist) { $dt = (Get-Item -LiteralPath $dist).LastWriteTime; $newest = Get-ChildItem -LiteralPath $src -Recurse -File | Sort-Object LastWriteTime -Descending | Select-Object -First 1; if ($newest -and $newest.LastWriteTime -le $dt) { $old = $false }; if ((Test-Path -LiteralPath $lock) -and ((Get-Item -LiteralPath $lock).LastWriteTime -gt $dt)) { $old = $true } }; if ($old) { exit 10 } else { exit 0 }"
if not errorlevel 10 goto :args_start
echo WebUI をビルドします…
pushd "%WIN_ROOT%\web_ui"
if exist node_modules goto :ci_check_lock
goto :do_npm_ci
:ci_check_lock
powershell -NoProfile -Command "$lock = Join-Path $env:WIN_ROOT 'web_ui\package-lock.json'; $nm = Join-Path $env:WIN_ROOT 'web_ui\node_modules'; if ((Test-Path -LiteralPath $lock) -and ((Get-Item -LiteralPath $lock).LastWriteTime -gt (Get-Item -LiteralPath $nm).LastWriteTime)) { exit 10 } else { exit 0 }"
if not errorlevel 10 goto :do_build
:do_npm_ci
echo 依存関係を入れ直します（npm ci）…
call npm ci
if errorlevel 1 (
    echo エラー: npm ci が失敗しました。
    popd
    exit /b 1
)
:do_build
call npm run build
if errorlevel 1 (
    echo エラー: WebUI のビルドが失敗しました。
    popd
    exit /b 1
)
popd

:args_start

rem Build the arguments: only the --scene value is converted from a Windows path to a WSL path;
rem the rest is passed to .sh as-is. --no-webui-build is always passed.
set "WSL_ARGS="
set "NEED_VALUE="
set "SCENE_GIVEN="

:loop
if "%~1"=="" goto :run
if "%NEED_VALUE%"=="scene" goto :scene_value
if "%~1"=="--scene" goto :scene_flag
set "WSL_ARGS=%WSL_ARGS% %1"
shift
goto :loop

:scene_flag
set "SCENE_GIVEN=1"
set "NEED_VALUE=scene"
shift
goto :loop

:scene_value
set "WIN_SCENE=%~1"
rem default is a keyword, not a path, so it is passed without conversion.
if "%WIN_SCENE%"=="default" goto :scene_default
set "WSL_SCENE="
for /F "usebackq delims=" %%P in (`wsl -d %TH_WSL_DISTRO% -- wslpath -a "%WIN_SCENE%" 2^>nul`) do set "WSL_SCENE=%%P"
if "%WSL_SCENE%"=="" (
    echo エラー: --scene のパス変換に失敗しました: %WIN_SCENE%
    exit /b 1
)
set "WSL_ARGS=%WSL_ARGS% --scene "%WSL_SCENE%""
set "NEED_VALUE="
shift
goto :loop

:scene_default
set "WSL_ARGS=%WSL_ARGS% --scene default"
set "NEED_VALUE="
shift
goto :loop

:run
rem Without --scene, pass TH_SIM_SCENE_DIR (Windows path) converted to a WSL path.
rem If that is not set, look for the default scene next to the main repo using Windows git
rem (only check existence, do not read the contents). If neither exists, .sh uses panel_room.
if defined SCENE_GIVEN goto :exec
if not "%TH_SIM_SCENE_DIR%"=="" goto :env_scene
set "WIN_FK="
for /F "usebackq delims=" %%P in (`powershell -NoProfile -Command "$cd = git -C $env:WIN_ROOT rev-parse --path-format=absolute --git-common-dir 2>$null; if ($LASTEXITCODE -eq 0 -and $cd) { $main = Split-Path $cd -Parent; $sib = Split-Path $main -Parent; $cand = Join-Path $sib 'fk-simulation\scenes\site\out\site'; if (Test-Path -LiteralPath $cand -PathType Container) { $cand } }"`) do set "WIN_FK=%%P"
if "%WIN_FK%"=="" goto :exec
echo 既定の現場シーンを使います: %WIN_FK%
set "WIN_SCENE=%WIN_FK%"
goto :convert_fallback
:env_scene
set "WIN_SCENE=%TH_SIM_SCENE_DIR%"
:convert_fallback
set "WSL_SCENE="
for /F "usebackq delims=" %%P in (`wsl -d %TH_WSL_DISTRO% -- wslpath -a "%WIN_SCENE%" 2^>nul`) do set "WSL_SCENE=%%P"
if "%WSL_SCENE%"=="" (
    echo エラー: シーンのパス変換に失敗しました: %WIN_SCENE%
    exit /b 1
)
set "WSL_ARGS=--scene "%WSL_SCENE%" %WSL_ARGS%"
:exec
rem Pass the arguments directly to WSL so an empty variable is not dropped (do not use bash -lc).
wsl -d %TH_WSL_DISTRO% -- bash "%WSL_SCRIPT%" %BUILD_FLAG% %WSL_ARGS%
exit /b %ERRORLEVEL%
