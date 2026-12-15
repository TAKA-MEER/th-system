@echo off
setlocal EnableExtensions DisableDelayedExpansion
chcp 65001 >nul
rem manual_sim.cmd — Windows から WSL の manual_sim.sh を呼ぶだけの入口。
rem WebUI の dist は Windows の node で作り、.sh には --no-webui-build を渡す。
rem 配布先は WSL の Ubuntu（TH_WSL_DISTRO で変更可）。

set "TH_WSL_DISTRO=%TH_WSL_DISTRO%"
if "%TH_WSL_DISTRO%"=="" set "TH_WSL_DISTRO=Ubuntu"

rem %~dp0（このファイルのあるフォルダ）を WSL パスへ変換する。
for %%D in ("%~dp0.") do set "WIN_ROOT=%%~fD"
set "WSL_ROOT="
for /F "usebackq delims=" %%P in (`wsl -d %TH_WSL_DISTRO% -- wslpath -a "%WIN_ROOT%" 2^>nul`) do set "WSL_ROOT=%%P"
if "%WSL_ROOT%"=="" (
    echo エラー: WSL のパス変換に失敗しました。WSL（%TH_WSL_DISTRO%）が起動できるか確認してください。
    exit /b 1
)
set "WSL_SCRIPT=%WSL_ROOT%/scripts/manual_sim.sh"

rem WebUI の dist が無いか src より古ければ Windows の npm で作る。
powershell -NoProfile -Command "$dist = Join-Path $env:WIN_ROOT 'web_ui\dist\index.html'; $src = Join-Path $env:WIN_ROOT 'web_ui\src'; $old = $true; if (Test-Path -LiteralPath $dist) { $dt = (Get-Item -LiteralPath $dist).LastWriteTime; $newest = Get-ChildItem -LiteralPath $src -Recurse -File | Sort-Object LastWriteTime -Descending | Select-Object -First 1; if ($newest -and $newest.LastWriteTime -le $dt) { $old = $false } }; if ($old) { exit 10 } else { exit 0 }"
if errorlevel 10 (
    echo WebUI をビルドします…
    pushd "%WIN_ROOT%\web_ui"
    call npm run build
    if errorlevel 1 (
        echo エラー: WebUI のビルドが失敗しました。
        popd
        exit /b 1
    )
    popd
)

rem 引数を組み立てる（--scene の値だけ Windows パス → WSL パスへ変換し、
rem それ以外はそのまま .sh へ渡す。--no-webui-build は必ず付ける）。
set "WSL_ARGS="
set "NEED_VALUE="

:loop
if "%~1"=="" goto :run
if "%NEED_VALUE%"=="scene" goto :scene_value
if "%~1"=="--scene" goto :scene_flag
set "WSL_ARGS=%WSL_ARGS% %1"
shift
goto :loop

:scene_flag
set "NEED_VALUE=scene"
shift
goto :loop

:scene_value
set "WIN_SCENE=%~1"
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

:run
rem 変数が空に展開されないよう、WSL へは引数を直接渡す（bash -lc の文字列にはしない）。
wsl -d %TH_WSL_DISTRO% -- bash "%WSL_SCRIPT%" --no-webui-build %WSL_ARGS%
exit /b %ERRORLEVEL%
