#!/usr/bin/env python3
"""
gazebo.launch.py — Gazebo シミュレーション起動ファイル
==========================================================
実機モード (sim:=false) とシミュレーションモード (sim:=true) を
単一の launch ファイルで切り替える。

シナリオプリセット:
  scenario:=<name> で config/scenarios/<name>.yaml を読み込み、
  ワールド・地図・スポーン位置・人物経路・障害物・プランナ上書きを
  一括設定する。優先順位: CLI 明示指定 > シナリオプリセット > 従来デフォルト。
  scenario 未指定時は従来 (panel_room + patrol) と同一挙動。

  例: ros2 launch th_bringup gazebo.launch.py scenario:=narrow_room
"""

import glob
import json
import os
import sys
import time
import yaml
from ament_index_python.packages import get_package_share_directory
from launch import LaunchDescription
from launch.actions import (
    DeclareLaunchArgument, GroupAction, IncludeLaunchDescription,
    SetLaunchConfiguration, TimerAction, LogInfo, OpaqueFunction,
)
from launch.conditions import IfCondition, UnlessCondition
from launch.launch_description_sources import PythonLaunchDescriptionSource
from launch.substitutions import (
    Command, LaunchConfiguration, PathJoinSubstitution,
    PythonExpression,
)
from launch_ros.actions import Node, SetParameter
from launch_ros.substitutions import FindPackageShare
from launch_ros.parameter_descriptions import ParameterValue

# WP-PARAM-02: registry.yaml → /root/th_data/generated/*.yaml のパラメータ生成
# ヘルパー。launch ファイルと同じディレクトリに share インストールされるが
# sys.path には自動で乗らないため、自分でパスを通してから import する。
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from params_generation import GENERATED_DIR, add_depth_map_layer, make_opaque_function  # noqa: E402
from prelaunch_guard import make_guard_opaque_function  # noqa: E402

BRINGUP_DIR  = get_package_share_directory('th_bringup')
DESC_DIR     = get_package_share_directory('th_description')
NAV2_DIR     = get_package_share_directory('nav2_bringup')
SLAM_DIR     = get_package_share_directory('slam_toolbox')
SAFETY_DIR   = get_package_share_directory('th_safety')

# sim 用 safety_monitor の enabled_targets の固定分（O-7。F-5 のゲート。
# spec_ref: DetailedDesign-names.md §7.3）。'localization' は自己位置推定が
# 起動するときだけ足すため、ここには入れず _scenario_setup 内で一時リストへ
# append する（WP-SAFE-05 故障注入13。Spec-safety.md §3.5.0「使っていない間は
# 監視しない」）。case_09 の静的読取（_sim_enabled_targets）がこの名前を
# 参照しているため、名前は変えていない。
SAFETY_ENABLED_TARGETS_SIM = ['lidar', 'limiter',
                              # §5.5（P-02）: person を監視対象に足す。tracker OFF
                              # （既定）の間は safety 側のゲートで判定しない。
                              # report_only=true のため sim の挙動は変わらない。
                              'person',
                              # SG-A11: 記録だけ（mux_report_only=true）。bringup と揃える。
                              'mux',
                              # Spec-safety §6.4: bringup と揃える（記録だけ）。
                              'controller']
# sim 用 safety_monitor の静的パラメータ。safety_monitor の構築は「slam_on の
# 解決が必要」なため _scenario_setup（OpaqueFunction・モジュールレベル関数）の
# sim 分岐内で行う。そのため generate_launch_description のローカル変数では
# なくモジュールレベル定数にする。
SAFETY_MONITOR_SIM_YAML = os.path.join(BRINGUP_DIR, 'config', 'safety_monitor_sim.yaml')

def _resolve_depth_sim(is_sim, depth_camera, link_delay):
    """depth_camera / link_delay の起動引数を (depth_on, link_on) に解決する。

    大文字小文字は区別しない。depth_camera は true/false、link_delay は
    auto/true/false のみ受け付け、それ以外は RuntimeError を送出する。
    auto は depth_on と同じ。is_sim が False なら常に (False, False)。
    """
    d = str(depth_camera).strip().lower()
    l = str(link_delay).strip().lower()
    if d not in ('true', 'false'):
        raise RuntimeError(
            f"depth_camera は true か false でなければなりません: {depth_camera!r}")
    if l not in ('auto', 'true', 'false'):
        raise RuntimeError(
            f"link_delay は auto・true・false のいずれかでなければなりません: {link_delay!r}")
    if not is_sim:
        return (False, False)
    depth_on = (d == 'true')
    link_on = depth_on if l == 'auto' else (l == 'true')
    return (depth_on, link_on)


def _resolve_depth_planning(word, depth_on, registry_value) -> bool:
    """depth_planning の起動引数を bool に解決する。

    大文字小文字は区別しない。auto/true/false のみ受け付け、それ以外は
    RuntimeError を送出する。auto は registry_value。depth_on が偽なら常に False。
    """
    w = str(word).strip().lower()
    if w not in ('auto', 'true', 'false'):
        raise RuntimeError(
            f"depth_planning は auto・true・false のいずれかでなければなりません: {word!r}")
    if not depth_on:
        return False
    return bool(registry_value) if w == 'auto' else (w == 'true')


def _set_depth_planning(path, on):
    """生成済みの depth_map.yaml の depth_planning_enabled を on にする。"""
    with open(path, encoding='utf-8') as f:
        doc = yaml.safe_load(f)
    doc['depth_map']['ros__parameters']['depth_planning_enabled'] = bool(on)
    with open(path, 'w', encoding='utf-8') as f:
        yaml.safe_dump(doc, f, allow_unicode=True, sort_keys=True)


def _check_display(env, x11_dir='/tmp/.X11-unix'):
    """深度カメラの描画に必要な DISPLAY が生きているか確認する。

    DISPLAY が未設定・空、またはローカル画面 (:N / :N.M) で対応ソケット
    <x11_dir>/XN が無い場合に RuntimeError を送出する。ホスト名付きは調べない。
    """
    import re
    display = (env.get('DISPLAY') or '').strip()
    usage = 'xvfb-run -a -s "-screen 0 1024x768x24" ros2 launch …'
    if not display:
        raise RuntimeError(
            f'depth_camera:=true には DISPLAY が必要です（未設定または空）。'
            f'画面の無い環境では次のように起動してください: {usage}')
    m = re.match(r'^:(\d+)(?:\.\d+)?$', display)
    if m:
        sock = os.path.join(x11_dir, f'X{m.group(1)}')
        if not os.path.exists(sock):
            raise RuntimeError(
                f'DISPLAY={display} のソケット ({sock}) が見つかりません。'
                f'画面の無い環境では次のように起動してください: {usage}')


def _load_occlusion_file(path: str):
    """person_occlusion_file（world_prep の occlusion.json）を平らな線分列にする。

    受け付ける形は次の3つ（`gazebo_person_relay` の `occlusion_segments`
    パラメータは flat な `[x1,y1,x2,y2, ...]`）:
      - flat リストそのもの
      - `[[x1,y1,x2,y2], ...]` のリスト
      - `{"segments": [[...], ...]}` / `{"occlusion_segments": [...]flat}` の辞書
    読めない・壊れている場合は launch を止める（無言で遮蔽なしにしない）。
    """
    try:
        with open(path, encoding='utf-8') as f:
            data = json.load(f)
    except (OSError, ValueError) as e:
        raise RuntimeError(
            f'person_occlusion_file が読めません: {path} ({e})') from e
    segs = data
    if isinstance(data, dict):
        segs = data.get('segments', data.get('occlusion_segments'))
    flat = []
    if isinstance(segs, list):
        for item in segs:
            if isinstance(item, (list, tuple)):
                flat.extend(float(v) for v in item)
            else:
                flat.append(float(item))
    if not isinstance(segs, list) or len(flat) % 4 != 0:
        raise RuntimeError(
            f'person_occlusion_file の形が不正です（線分は4数の倍数）: {path}')
    return flat


def _set_sim_time(context, *args, **kwargs):
    is_sim = LaunchConfiguration('sim').perform(context).lower() in ('true', '1', 'yes')
    return [SetParameter(name='use_sim_time', value=is_sim)]  # Python bool を渡す


# ── シナリオ未指定時の従来デフォルト ─────────────────────────
_LEGACY = {
    'world':     'panel_room_no_actor.world',
    'robot_x':   -4.0,
    'robot_y':   -3.0,
    'robot_yaw':  0.0,
    'slam':       True,
    'map_yaml':   '',
    'obstacle':   True,
}


def _load_scenario(name: str) -> dict:
    """config/scenarios/<name>.yaml を読み込む。未存在なら候補一覧付きでエラー。"""
    scen_dir = os.path.join(BRINGUP_DIR, 'config', 'scenarios')
    path = os.path.join(scen_dir, name + '.yaml')
    if not os.path.exists(path):
        avail = sorted(
            os.path.splitext(os.path.basename(p))[0]
            for p in glob.glob(os.path.join(scen_dir, '*.yaml')))
        raise RuntimeError(
            f"シナリオ '{name}' が見つかりません "
            f"({path})。利用可能なシナリオ: {', '.join(avail) or '(なし)'}")
    with open(path, encoding='utf-8') as f:
        data = yaml.safe_load(f) or {}
    return data.get('scenario', {}) or {}


def _scenario_setup(context, *args, **kwargs):
    """シナリオ依存アクションを構築する OpaqueFunction。

    優先順位: CLI 明示指定 > シナリオプリセット > 従来デフォルト。
    launch 引数 world / robot_x / robot_y / robot_yaw / map_yaml は
    センチネル ''、slam / obstacle は 'auto' が「未指定」を表す。
    """
    is_sim    = LaunchConfiguration('sim').perform(context).lower() in ('true', '1', 'yes')
    depth_on, link_on = _resolve_depth_sim(
        is_sim,
        LaunchConfiguration('depth_camera').perform(context),
        LaunchConfiguration('link_delay').perform(context),
    )
    depth_tilt_err_deg_v = LaunchConfiguration('depth_tilt_err_deg').perform(context)
    if depth_on:
        _check_display(os.environ)
    registry_planning = False
    if depth_on:
        depth_yaml = os.path.join(GENERATED_DIR, 'depth_map.yaml')
        if os.path.exists(depth_yaml):
            with open(depth_yaml, encoding='utf-8') as f:
                depth_doc = yaml.safe_load(f) or {}
            registry_planning = bool(
                ((depth_doc.get('depth_map') or {})
                 .get('ros__parameters') or {}).get('depth_planning_enabled', False))
    planning_on = _resolve_depth_planning(
        LaunchConfiguration('depth_planning').perform(context),
        depth_on,
        registry_planning,
    )

    if planning_on != registry_planning:
        # 辞書で渡すと `/**` の値になり、ノード名つきの生成 yaml に負ける。生成物の方を書き換える
        _set_depth_planning(os.path.join(GENERATED_DIR, 'depth_map.yaml'), planning_on)

    scen_name = LaunchConfiguration('scenario').perform(context).strip()
    scen      = _load_scenario(scen_name) if scen_name else {}

    def cli(name, sentinel=''):
        v = LaunchConfiguration(name).perform(context)
        return None if v == sentinel else v

    def pick(cli_name, scen_value, legacy, sentinel=''):
        v = cli(cli_name, sentinel)
        if v is not None:
            return v
        return legacy if scen_value is None else scen_value

    # ── 有効値の解決 ─────────────────────────────────────────
    world_v = pick('world', scen.get('world'), _LEGACY['world'])
    if not os.path.isabs(world_v):
        world_v = os.path.join(BRINGUP_DIR, 'worlds', world_v)

    spawn = scen.get('robot_spawn') or {}
    rx   = float(pick('robot_x',   spawn.get('x'),   _LEGACY['robot_x']))
    ry   = float(pick('robot_y',   spawn.get('y'),   _LEGACY['robot_y']))
    ryaw = float(pick('robot_yaw', spawn.get('yaw'), _LEGACY['robot_yaw']))

    slam_v = pick('slam', scen.get('slam'), _LEGACY['slam'], sentinel='auto')
    slam_on = str(slam_v).lower() in ('true', '1', 'yes')

    # ── operator（人が操作するシミュレーション。DetailedDesign-manualsim.md §6）──
    # 既定 false では従来どおり。true のときだけ、実機 bringup と同じ
    # 地図の凍結（map_freezer）を足す（slam_toolbox の /map を /map_live へ逃がす）。
    operator_on = LaunchConfiguration('operator').perform(context).lower() in (
        'true', '1', 'yes')
    person_motion_v = LaunchConfiguration('person_motion').perform(
        context).strip().lower()
    if person_motion_v not in ('auto', 'none'):
        raise RuntimeError(
            f"person_motion は auto か none でなければなりません: {person_motion_v!r}")
    occlusion_file_v = LaunchConfiguration(
        'person_occlusion_file').perform(context).strip()

    map_v = pick('map_yaml', scen.get('map_yaml') or None, _LEGACY['map_yaml'])
    if map_v and not os.path.isabs(map_v):
        map_v = os.path.join(BRINGUP_DIR, 'maps', map_v)

    person = scen.get('person') or {}
    relay  = scen.get('relay') or {}
    obst   = scen.get('obstacle') or {}
    obst_v = pick('obstacle', obst.get('enabled'), _LEGACY['obstacle'], sentinel='auto')
    obst_on = str(obst_v).lower() in ('true', '1', 'yes')
    overrides = scen.get('planning_overrides') or {}

    planning_yaml = os.path.join(BRINGUP_DIR, 'config', 'planning_params.yaml')
    nav2_params_sim  = os.path.join(BRINGUP_DIR, 'config', 'nav2_params_sim.yaml')
    # SG-B15(2026-10-08): 実機用だけ生成物を読む（到着許容差を registry から写す）。
    # sim 用は静的のまま（0.25。spec §6.2 は実機の話）。生成はノード起動より前（G-1）。
    nav2_params_real = os.path.join(GENERATED_DIR, 'nav2', 'nav2_params.yaml')
    slam_params_sim  = os.path.join(BRINGUP_DIR, 'config', 'slam_params_sim.yaml')
    slam_params_real = os.path.join(BRINGUP_DIR, 'config', 'slam_params.yaml')

    # ── URDF / robot_description ─────────────────────────────
    # link_delay は auto を解決した true/false を xacro へ渡す。
    urdf_file = os.path.join(DESC_DIR, 'urdf', 'th_robot.urdf.xacro')
    robot_description = ParameterValue(
        Command([
            'xacro ', urdf_file,
            ' depth_camera:=', 'true' if depth_on else 'false',
            ' link_delay:=', 'true' if link_on else 'false',
            ' depth_tilt_err_deg:=', depth_tilt_err_deg_v,
        ]),
        value_type=str,
    )

    actions = [
        # robot_state_publisher（URDF → TF）
        Node(
            package='robot_state_publisher',
            executable='robot_state_publisher',
            name='robot_state_publisher',
            parameters=[{'robot_description': robot_description}],
            output='screen',
        ),
    ]
    if planning_on:
        with open(nav2_params_sim, encoding='utf-8') as f:
            sim_nav2_doc = yaml.safe_load(f) or {}
        sim_nav2_layered = add_depth_map_layer(sim_nav2_doc)
        nav2_sim_out_dir = os.path.join(GENERATED_DIR, 'nav2')
        os.makedirs(nav2_sim_out_dir, exist_ok=True)
        nav2_sim_out_path = os.path.join(nav2_sim_out_dir, 'nav2_params_sim.yaml')
        with open(nav2_sim_out_path, 'w', encoding='utf-8') as f:
            yaml.safe_dump(sim_nav2_layered, f, allow_unicode=True, sort_keys=True)
        actions.insert(0, SetLaunchConfiguration('nav2_params_sim_file', nav2_sim_out_path))
    if scen_name:
        actions.append(LogInfo(msg=[
            f"[scenario:{scen_name}] {scen.get('description', '')} "
            f"(推奨モード {scen.get('recommended_mode', '-')}: "
            f"ros2 service call /mode_manager/set_mode th_system_msgs/srv/SetMode "
            f"\"{{requested_mode: {scen.get('recommended_mode', 2)}, requester: 'cli'}}\")"]))

    # ── 追従プランナ (実機・シミュ共通。シナリオ上書きは dict 後勝ち) ──
    def planner_params(node_key):
        ov = overrides.get(node_key)
        return [planning_yaml] + ([dict(ov)] if ov else [])

    actions += [
        Node(
            package='th_planning',
            executable='follow_planner.py',
            name='follow_planner',
            parameters=planner_params('follow_planner'),
            output='screen',
        ),
        Node(
            package='th_planning',
            executable='follow_planner_mapless.py',
            name='follow_planner_mapless',
            parameters=planner_params('follow_planner_mapless'),
            output='screen',
        ),
    ]

    # ── SLAM / Localization (有効 slam/map 値で分岐) ─────────
    slam_params = slam_params_sim if is_sim else slam_params_real
    nav2_params = nav2_params_sim if is_sim else nav2_params_real
    sim_time_s  = 'True' if is_sim else 'False'
    if slam_on:
        # bringup.launch.py（16.）と同じ map_and_localization_slam_toolbox_node を
        # 起動する。stock の async_slam_toolbox_node には set_localization_mode
        # サービスが無いため、slam_control の地図作成の開始/停止（set_mapping）も
        # 会場地図の読み直し（reload）も sim では通らない（実機確認済み）。
        # respawn=True も bringup と同じ理由: reload／discard_map は slam_toolbox を
        # SIGTERM して respawn で作り直す前提で、respawn が無いとプロセスが
        # 死んだまま戻らない。
        # operator:=true のときだけ実機（bringup 16./16a.）と同じ凍結配線にする:
        # slam_toolbox の出力は /map_live へ逃がし、map_freezer が /map を出す。
        slam_node_kwargs = {}
        if operator_on:
            slam_node_kwargs['remappings'] = [('/map', '/map_live')]
        actions.append(Node(
            package='slam_toolbox',
            executable='map_and_localization_slam_toolbox_node',
            name='slam_toolbox',
            parameters=[slam_params, {'use_sim_time': is_sim}],
            output='screen',
            respawn=True,
            respawn_delay=2.0,
            **slam_node_kwargs,
        ))
        if operator_on:
            actions.append(Node(
                package='th_config_manager',
                executable='map_freezer.py',
                name='map_freezer',
                output='screen',
                respawn=True,
                respawn_delay=2.0,
            ))
    elif map_v:
        actions.append(IncludeLaunchDescription(
            PythonLaunchDescriptionSource(
                os.path.join(NAV2_DIR, 'launch', 'localization_launch.py')),
            launch_arguments={
                'map':          map_v,
                'use_sim_time': sim_time_s,
                'params_file':  nav2_params,
                'autostart':    'true',
            }.items(),
        ))
    else:
        actions.append(LogInfo(msg=[
            '[th_bringup] slam=false かつ map_yaml が空のため '
            'map_server/AMCL を起動しません']))

    if not is_sim:
        return actions

    # ── 以下シミュレーション専用 ─────────────────────────────
    # WP-SAFE-05（故障注入13）: sim 用の safety_monitor はトップレベルでは
    # 組み立てず、この分岐内で組み立てる。enabled_targets へ 'localization' を
    # 足すかが slam_on/map_v の解決（上の SLAM・Localization 節）の後で
    # しか決まらないため。自己位置監視（監視対象＋localization_health の起動）
    # は「自己位置推定が起動するとき」だけ有効にする（Spec-safety.md §3.5.0
    # 「使っていない間は監視しない」。bringup.launch.py の localization_enabled
    # と同じ考え方——推定が居ないのに監視を有効にすると node_down で即誤発火する）。
    estimation_on = slam_on or bool(map_v)
    sim_enabled_targets = list(SAFETY_ENABLED_TARGETS_SIM)
    if estimation_on:
        sim_enabled_targets.append('localization')
    actions.append(Node(
        package='th_safety',
        executable='safety_monitor',
        name='safety_monitor',
        parameters=[SAFETY_MONITOR_SIM_YAML,
                    os.path.join(GENERATED_DIR, 'safety_monitor.yaml'),
                    {'enabled_targets': sim_enabled_targets}],
        output='screen',
    ))
    if estimation_on:
        # 健全性 publisher（safety と同じ条件で起動する。起動していない推定器を
        # 見て node_down と誤判定しないため。bringup.launch.py と同じ流儀）。
        # シミュレーションは /clock 基準で動く（use_sim_time）ため明示的に渡す
        # （渡さないと TF のスタンプと自分側の時計基準が合わず stale 判定が壊れる）。
        actions.append(Node(
            package='th_state',
            executable='localization_health.py',
            name='localization_health',
            parameters=[os.path.join(GENERATED_DIR, 'localization_health.yaml'),
                        {'use_sim_time': True}],
            output='screen',
        ))

    # /clock は gazebo_ros の既定で 10 Hz しか出ず、全ノードの sim 時刻が
    # 100 ms 刻みになって制御と位置配信が遅れる。operator:=true または
    # 深度カメラ／無線遅延の有効時だけ publish_rate 50 Hz の params_file を渡す
    # （既定では引数を足さない）。
    gazebo_launch_args = {
        'world':   world_v,
        'verbose': 'false',
        'pause':   'false',
        # fk 申し送り 26（2026-11-22）: gui:=false で gzclient を出さない
        'gui':     LaunchConfiguration('gui'),
    }
    if operator_on or depth_on or link_on:
        gazebo_launch_args['params_file'] = os.path.join(
            BRINGUP_DIR, 'config', 'gazebo_clock_params.yaml')
    actions.append(IncludeLaunchDescription(
        PythonLaunchDescriptionSource(
            os.path.join(get_package_share_directory('gazebo_ros'),
                         'launch', 'gazebo.launch.py')),
        launch_arguments=gazebo_launch_args.items(),
    ))

    actions.append(TimerAction(
        period=4.5,   # Gazebo 完全起動 + LiDAR/person_relay 安定化に余裕を持たせる
        actions=[Node(
            package='gazebo_ros',
            executable='spawn_entity.py',
            name='spawn_robot',
            arguments=[
                '-topic', '/robot_description',
                '-entity', 'th_robot',
                '-x', str(rx), '-y', str(ry), '-Y', str(ryaw),
            ],
            output='screen',
        )],
    ))

    # Gazebo 中継 → /person/status
    relay_params = {
        'actor_name':       'inspector',
        'robot_name':       'th_robot',
        'base_frame':       'base_link',
        # 部屋対角をカバー (デフォルト8mだと対角の試験員が圏外になる)
        'max_detect_range': float(relay.get('max_detect_range', 12.0)),
    }
    if occlusion_file_v:
        # 明示指定がシナリオ設定より優先（world_prep がワールドから作った線分）。
        segs = _load_occlusion_file(occlusion_file_v)
        relay_params['occlusion_check'] = True
        relay_params['occlusion_segments'] = segs
    elif relay.get('occlusion_check'):
        segs = [float(v) for v in (relay.get('occlusion_segments') or [])]
        relay_params['occlusion_check'] = True
        relay_params['occlusion_segments'] = segs
    actions.append(Node(
        package='th_perception',
        executable='gazebo_person_relay.py',
        name='gazebo_person_relay',
        parameters=[relay_params],
        output='screen',
    ))

    # 試験員シリンダー移動
    mover_params = {
        'pattern':    person.get('pattern', 'patrol'),
        'model_name': 'inspector',
        'move_speed': float(person.get('move_speed', 0.5)),
        'pause_sec':  float(person.get('pause_sec', 4.0)),
    }
    wps = [float(v) for v in (person.get('waypoints') or [])]
    if wps:
        mover_params['waypoints'] = wps
    # person_motion:=none のときは起動しない（ビューアの人が二重に動かないため）。
    if person_motion_v != 'none':
        actions.append(Node(
            package='th_perception',
            executable='person_mover.py',
            name='person_mover',
            parameters=[mover_params],
            output='screen',
        ))

    # ランダム移動障害物 wanderer
    if obst_on:
        bounds = obst.get('bounds') or {}
        actions.append(Node(
            package='th_perception',
            executable='obstacle_mover.py',
            name='obstacle_mover',
            parameters=[{
                'model_name': 'wanderer',
                'move_speed': float(obst.get('move_speed', 0.5)),
                'x_min': float(bounds.get('x_min', -4.0)),
                'x_max': float(bounds.get('x_max',  4.0)),
                'y_min': float(bounds.get('y_min', -3.0)),
                'y_max': float(bounds.get('y_max',  3.0)),
            }],
            output='screen',
        ))

    # 深度カメラ変換・無線遅延の中継（depth_camera / link_delay 有効時だけ起動）
    if depth_on or link_on:
        actions.append(Node(
            package='th_perception',
            executable='sim_link_delay.py',
            name='sim_link_delay',
            parameters=[{
                'link_enabled': bool(link_on),
                'depth_enabled': bool(depth_on),
                'scan_delay_ms': float(
                    LaunchConfiguration('scan_delay_ms').perform(context)),
                'cmd_delay_ms': float(
                    LaunchConfiguration('cmd_delay_ms').perform(context)),
                'depth_delay_ms': float(
                    LaunchConfiguration('depth_delay_ms').perform(context)),
                'depth_drop_rate': float(
                    LaunchConfiguration('depth_drop_rate').perform(context)),
                'depth_hole_ratio': float(
                    LaunchConfiguration('depth_hole_ratio').perform(context)),
            }],
            output='screen',
        ))

    # 深度から障害物の点を取り出す（DC-2。いまは sim だけ。実機の bringup へは DC-8）
    if depth_on:
        actions.append(Node(
            package='th_perception',
            executable='depth_obstacles.py',
            name='depth_obstacles',
            parameters=[os.path.join(GENERATED_DIR, 'depth_obstacles.yaml')],
            output='screen',
        ))
        # 障害物の 3D 地図（DC-3）。会場地図と同じ場所に保存する（slam_control と同じ venue_map_dir）
        actions.append(Node(
            package='th_perception',
            executable='depth_map.py',
            name='depth_map',
            parameters=[os.path.join(GENERATED_DIR, 'depth_map.yaml'),
                        {'venue_map_dir': LaunchConfiguration('venue_dir').perform(context)}],
            output='screen',
        ))
        # カメラだけが見つけた障害物の警告と記録（DC-5。機体は止めない）
        actions.append(Node(
            package='th_perception',
            executable='depth_brake.py',
            name='depth_brake',
            parameters=[os.path.join(GENERATED_DIR, 'depth_brake.yaml')],
            output='screen',
        ))

    return actions

def generate_launch_description():

    # ── 引数定義 ─────────────────────────────────────────────
    declared_args = [
        DeclareLaunchArgument('sim',        default_value='true',
            description='true=Gazebo シミュレーション, false=実機'),
        DeclareLaunchArgument('scenario',   default_value='',
            description='シナリオプリセット名 (config/scenarios/<name>.yaml)。'
                        '未指定=従来挙動'),
        DeclareLaunchArgument('slam',       default_value='auto',
            description='true=SLAM マッピング, false=既存地図でナビ '
                        '(auto=シナリオ設定に従う。シナリオ未指定なら true)'),
        DeclareLaunchArgument('map_yaml',   default_value='',
            description='既存地図 YAML パス (slam:=false 時に使用。'
                        '未指定ならシナリオ設定に従う)'),
        DeclareLaunchArgument('use_stub',   default_value='false',
            description='true=試験員トラッカースタブを使用'),
        DeclareLaunchArgument('obstacle',   default_value='auto',
            description='true=ランダム移動する障害物(wanderer)を動かす(回避検証用) '
                        '(auto=シナリオ設定に従う。シナリオ未指定なら true)'),
        DeclareLaunchArgument('imu_enabled',default_value='false',
            description='true=IMU を EKF に追加'),
        DeclareLaunchArgument('rviz',       default_value='true',
            description='true=RViz2 を起動'),
        DeclareLaunchArgument('gui',        default_value='true',
            description='true=Gazebo の画面 (gzclient) を出す。'
                        'false=gzserver だけ起動 (GPU の無い PC 向け)'),
        DeclareLaunchArgument('log_level',  default_value='info'),
        DeclareLaunchArgument('world',      default_value='',
            description='Gazebo ワールドファイル '
                        '(未指定ならシナリオ設定、それもなければ panel_room_no_actor.world)'),
        DeclareLaunchArgument('robot_x',    default_value=''),
        DeclareLaunchArgument('robot_y',    default_value=''),
        DeclareLaunchArgument('robot_yaw',  default_value=''),
        DeclareLaunchArgument('stage', default_value='1',
            description='params_generation.py が registry.yaml を解決するステージ'
                        '番号 (WP-PARAM-02)'),
        DeclareLaunchArgument('venue_dir', default_value='/root/th_data/sim/venue',
            description='sim の試験場内データの置き場 (pin_registrar の venue_dir と '
                        'slam_control の venue_map_dir。sim:=true のときだけ使う。'
                        '既定は実機の /root/th_data/venue と分けるため sim 配下)'),
        DeclareLaunchArgument('operator', default_value='false',
            description='true=人が操作するシミュレーション（実機と同じ WebUI を '
                        '本物の経路で動かす。jog_gate・地図表示・教示再生・地図凍結を '
                        'bringup.launch.py と同じ定義で足す。DetailedDesign-manualsim.md §6）。'
                        '既定 false では起動するノードも引数も従来どおり'),
        DeclareLaunchArgument('person_motion', default_value='auto',
            description='auto=person_mover を起動（従来どおり） / '
                        'none=起動しない（ビューアから人を動かすとき）'),
        DeclareLaunchArgument('person_occlusion_file', default_value='',
            description='world_prep の occlusion.json のパス。指定すると '
                        'gazebo_person_relay の遮蔽チェックをこの線分で有効化する'),
        DeclareLaunchArgument('depth_camera', default_value='false',
            description='true=Gazebo に深度カメラを載せ、LiDAR 高さを実機に合わせる '
                        '(DetailedDesign-depthcamera.md §1)'),
        DeclareLaunchArgument('link_delay', default_value='auto',
            description='無線の遅れを入れるか (auto/true/false。auto=depth_camera と同じ)'),
        DeclareLaunchArgument('scan_delay_ms', default_value='85.0',
            description='LiDAR→PC の片道遅延 [ms]'),
        DeclareLaunchArgument('cmd_delay_ms', default_value='150.0',
            description='PC→車輪の片道遅延 [ms]'),
        DeclareLaunchArgument('depth_delay_ms', default_value='34.0',
            description='深度画像→PC の片道遅延 [ms]'),
        DeclareLaunchArgument('depth_drop_rate', default_value='0.0',
            description='深度画像のドロップ率 (0.0〜1.0)'),
        DeclareLaunchArgument('depth_hole_ratio', default_value='0.0',
            description='深度画像の欠損画素率 (0.0〜1.0)'),
        DeclareLaunchArgument('depth_tilt_err_deg', default_value='0.0',
            description='TF は変えずにカメラだけ傾ける角度 [deg]（正=上・負=下）'),
        DeclareLaunchArgument('depth_planning', default_value='auto',
            description='3D 地図を経路計画に使うか (auto/true/false。auto=registry の値に従う)'),
    ]

    sim        = LaunchConfiguration('sim')
    slam       = LaunchConfiguration('slam')
    use_stub   = LaunchConfiguration('use_stub')
    rviz       = LaunchConfiguration('rviz')
    operator   = LaunchConfiguration('operator')
    # operator ノード群の条件（sim のときだけ）。use_sim_time は全体へ
    # SetParameter で効いているため、jog_gate への追加設定は不要。
    operator_sim_condition = IfCondition(PythonExpression(
        ["'", sim, "' == 'true' and '", operator,
         "'.lower() in ('true', '1', 'yes')"]))

    # URDF / robot_description と robot_state_publisher は
    # depth_camera / link_delay の解決が必要なため _scenario_setup 内で構築する。

    # ── 設定ファイルパス ─────────────────────────────────────
    nav2_params_sim  = os.path.join(BRINGUP_DIR, 'config', 'nav2_params_sim.yaml')
    # SG-B15: 実機用だけ生成物（上と同じ理由）。sim は静的のまま。
    nav2_params_real = os.path.join(GENERATED_DIR, 'nav2', 'nav2_params.yaml')
    safety_real      = os.path.join(SAFETY_DIR,  'config', 'safety_monitor.yaml')
    ekf_yaml         = os.path.join(BRINGUP_DIR, 'config', 'ekf_params.yaml')
    calib_yaml       = os.path.join(BRINGUP_DIR, 'config', 'calib.yaml')
    panels_yaml      = os.path.join(BRINGUP_DIR, 'config', 'panels.yaml')
    planning_yaml    = os.path.join(BRINGUP_DIR, 'config', 'planning_params.yaml')
    perc_yaml        = os.path.join(BRINGUP_DIR, 'config', 'perception_params.yaml')
    rviz_cfg         = os.path.join(BRINGUP_DIR, 'config', 'rviz', 'th_sim.rviz')

    # ── 前回起動の後始末 (2026-09-05) ────────────────────────
    # bringup.launch.py と同じ理由・同じ実装（prelaunch_guard.py 参照）。
    guard_action = OpaqueFunction(function=make_guard_opaque_function())

    # ── use_sim_time を全ノードに伝播 ────────────────────────
    sim_time_action = OpaqueFunction(function=_set_sim_time)

    # ── パラメータ生成 (WP-PARAM-02) ─────────────────────────
    # registry.yaml → /root/th_data/generated/*.yaml を、ノードを1つも起動する前に
    # 同期生成する（G-1）。アサーション違反なら例外で launch ごと止まる（G-2）。
    # sim launch 引数で --sim の可否を切り替える（sim:=true なら stage=1 の
    # blocking placeholder A8 を回避できる。実機は blocking のため stage:=1 では
    # 起動しない — 意図された挙動。詳細はコミットメッセージ参照）。
    params_generation_action = OpaqueFunction(
        function=make_opaque_function(sim_arg_name='sim'))

    # ════════════════════════════════════════════════════════
    # 共通ノード（実機・シミュレーション共通）
    # ════════════════════════════════════════════════════════
    common_nodes = [
        # twist_mux
        # 静的 th_safety/config/twist_mux.yaml は読まない。generated/twist_mux.yaml
        # が階層構造(locks/topics)を完全に持つ唯一の情報源 (G-3, 二重管理の防止)。
        # WP-SAFE-03: 出力先を /cmd_vel_muxed に変更（後段に obstacle_limiter が入る。
        # /cmd_vel を publish してよいのは obstacle_limiter だけになった）。
        Node(
            package='twist_mux',
            executable='twist_mux',
            name='twist_mux',
            parameters=[os.path.join(GENERATED_DIR, 'twist_mux.yaml')],
            remappings=[('cmd_vel_out', '/cmd_vel_muxed')],
            output='screen',
        ),
        # obstacle_limiter（WP-SAFE-03）: /cmd_vel_muxed → /cmd_vel の最終段速度
        # リミッタ。/cmd_vel の publisher はこのノードだけ。dev_mode は渡さない
        # （names.md §1.3。safety_monitor と同じ構造的な保証）。起動時に
        # base_link<-laser_link TF を有界リトライで取得できないと起動失敗する
        # （obstacle_limiter.cpp。素通しで動かさない設計）。
        Node(
            package='th_safety',
            executable='obstacle_limiter',
            name='obstacle_limiter',
            parameters=[os.path.join(GENERATED_DIR, 'obstacle_limiter.yaml')],
            output='screen',
        ),
        # mode_manager
        Node(
            package='th_mode_manager',
            executable='mode_manager',
            name='mode_manager',
            output='screen',
        ),
        # lidar_filter（/scan → /scan_filtered）
        # 静的ファイルを土台にし、registry.yaml 由来の生成ファイルを後段に重ねる (G-4)。
        Node(
            package='th_perception',
            executable='lidar_filter.py',
            name='lidar_filter',
            parameters=[perc_yaml, os.path.join(GENERATED_DIR, 'lidar_filter.yaml')],
            output='screen',
        ),
        # person_predictor
        Node(
            package='th_perception',
            executable='person_predictor.py',
            name='person_predictor',
            output='screen',
        ),
        # follow_planner / follow_planner_mapless は _scenario_setup 内で起動
        # (シナリオの planning_overrides を dict 後勝ちで適用するため)
        # panel_navigator
        Node(
            package='th_planning',
            executable='panel_navigator.py',
            name='panel_navigator',
            parameters=[{'panels_yaml': panels_yaml}],
            output='screen',
        ),
        # manual_command_handler
        Node(
            package='th_planning',
            executable='manual_command_handler.py',
            name='manual_command_handler',
            output='screen',
        ),
        # summon_navigator（呼び寄せ）
        Node(
            package='th_planning',
            executable='summon_navigator.py',
            name='summon_navigator',
            parameters=[planning_yaml],
            output='screen',
        ),
        # config_manager (WebUI 設定パネル: パラメータ調整の仲介)
        Node(
            package='th_config_manager',
            executable='config_manager.py',
            name='config_manager',
            output='screen',
        ),
        # params_audit (S-50 のパラメータ参照・保存。bringup.launch.py と同じ。A-14)
        Node(
            package='th_params',
            executable='params_audit.py',
            name='params_audit',
            parameters=[os.path.join(GENERATED_DIR, 'params_audit.yaml')],
            output='screen',
        ),
        # slam_control (WebUI: 地図作成 開始/停止の仲介)
        # sim のときだけ venue_map_dir を venue_dir へ向ける（実機の会場データを
        # sim から上書きしないため）。sim:=false では従来どおり実機の置き場。
        # startup_mapping は operator:=true のときだけ true（bringup の
        # enable_route_slam:=true と同じ扱い。start.sh の既定）。false のときは
        # ノード側の既定 false のままで、従来の挙動は変わらない。
        Node(
            package='th_config_manager',
            executable='slam_control.py',
            name='slam_control',
            parameters=[{
                'venue_map_dir': ParameterValue(
                    PythonExpression(
                        ["'", LaunchConfiguration('venue_dir'),
                         "' if '", sim, "' == 'true' else '/root/th_data/venue'"]),
                    value_type=str),
                'startup_mapping': ParameterValue(
                    PythonExpression(
                        ["'", sim, "' == 'true' and '", operator,
                         "'.lower() in ('true', '1', 'yes')"]),
                    value_type=bool),
            }],
            output='screen',
        ),
        # 8-g P6（DetailedDesign-measure.md §6.7）: venue_navigator。
        # 自律測定（AUTO_MEASURE）の目的地への走行（meas.goal → NAV → ALIGN →
        # WAIT）の受け手。state_manager が meas.goal を effect
        # `measure_goal`（dest venue_navigator）で配るため、sim にも起動する
        # （bringup.launch.py の onsite_enabled の下と同じ生成 yaml）。
        # 頼るものは sim に揃っている: Nav2 の FollowPath /
        # ComputePathToPose（nav2_sim）、/map（slam_toolbox）、
        # /map_session/status（slam_control が出す。start_measure_map の
        # effect も slam_control が受ける）。通常の sim では map_freezer は
        # 起動せず /map は slam_toolbox が直接出す（operator:=true のときは
        # _scenario_setup が実機と同じ凍結配線にする。DetailedDesign-manualsim.md §6）。
        # 試験場内の流れ（PANEL_NAV→AT_PANEL→HOME_NAV→AT_HOME）用に
        # pin_registrar と wait_clear_gate も sim のときだけ起動する
        # （bringup.launch.py の 13d・13f と同じ生成 yaml）。venue_dir は
        # 実機の /root/th_data/venue ではなく sim の置き場へ向ける。
        Node(
            package='th_onsite',
            executable='pin_registrar.py',
            name='pin_registrar',
            parameters=[os.path.join(GENERATED_DIR, 'pin_registrar.yaml'),
                        {'venue_dir': LaunchConfiguration('venue_dir')}],
            condition=IfCondition(sim),
            output='screen',
        ),
        Node(
            package='th_onsite',
            executable='wait_clear_gate.py',
            name='wait_clear_gate',
            parameters=[os.path.join(GENERATED_DIR, 'wait_clear_gate.yaml')],
            condition=IfCondition(sim),
            output='screen',
        ),
        Node(
            package='th_onsite',
            executable='venue_navigator.py',
            name='venue_navigator',
            parameters=[os.path.join(GENERATED_DIR, 'venue_navigator.yaml')],
            condition=IfCondition(sim),
            output='screen',
        ),
        # rosbridge
        Node(
            package='rosbridge_server',
            executable='rosbridge_websocket',
            name='rosbridge_websocket',
            parameters=[{'port': 9090}],
            output='screen',
        ),
        # state_manager（新FSM。WP-TEST-01 で追加。bringup.launch.py:283 と
        # 同じ定義。純粋な Python ノードでハードウェアに依存しないため
        # sim/実機共通で無条件起動にする——以前このファイルには定義自体が
        # 無く、`/system/state` の publisher が sim に存在しなかった
        # （obstacle_limiter が常に速度上限0を出す原因になっていた。詳細は
        # conftest.py の `enter_manual_mode()` docstring 参照）。
        Node(
            package='th_state',
            executable='state_manager.py',
            name='state_manager',
            parameters=[os.path.join(GENERATED_DIR, 'state_manager.yaml')],
            output='screen',
        ),
        # WP-TRANSIT-03: follow_runner（追従走行 FOLLOW の走行）。生成 yaml を渡す。
        # /person/targets は gazebo_person_relay が出す（候補 1 人・選択中）。
        Node(
            package='th_planning',
            executable='follow_runner.py',
            name='follow_runner',
            parameters=[os.path.join(GENERATED_DIR, 'follow_runner.yaml')],
            output='screen',
        ),
        # 8-g P1（DetailedDesign-measure.md §6.1）: measure_link。測定機能の
        # 生存確認と /measure/status。state_manager の近くに置く。
        Node(
            package='th_measure',
            executable='measure_link.py',
            name='measure_link',
            parameters=[os.path.join(GENERATED_DIR, 'measure_link.yaml')],
            output='screen',
        ),
        # 8-g P5b: measure_clearance。角が描く円の中の障害物を出し続ける。
        Node(
            package='th_measure',
            executable='measure_clearance.py',
            name='measure_clearance',
            parameters=[os.path.join(GENERATED_DIR, 'measure_clearance.yaml')],
            output='screen',
        ),
        # 8-g P3: measure_adjuster。ADJUST の旋回・並進を /cmd_vel_behavior に出す。
        Node(
            package='th_measure',
            executable='measure_adjuster.py',
            name='measure_adjuster',
            parameters=[os.path.join(GENERATED_DIR, 'measure_adjuster.yaml')],
            output='screen',
        ),
        # connectivity_checker（WP-TEST-01 で追加。state_manager が INIT から
        # IDLE へ進むための evt.link_ok は connectivity_checker だけが出す）。
        # sim パラメータは connectivity_core.py が Gazebo シナリオ向けに
        # 最初から用意していたもの（esp32_bridge が sim に居ないため ESP32の
        # 2項目と required_nodes の判定を除外する。bringup.launch.py の
        # {'sim': False} と対になる設定）。
        # `scan_expected_points`（registry.yaml=1080。実機SLLIDAR値）と
        # Gazebo の LiDAR センサの点数が一致していないと LiDAR 項目の完全
        # 一致判定が常に False になり evt.link_ok が出ない（発見時は
        # <samples>720 で不一致だった）。gazebo_plugins.xacro の <samples>
        # を実機と同じ 1080 へ合わせて解消済み（DetailedDesign-open.md
        # N-22。conftest.py の `enter_manual_mode()` docstring も参照）。
        Node(
            package='th_state',
            executable='connectivity_checker.py',
            name='connectivity_checker',
            parameters=[os.path.join(GENERATED_DIR, 'connectivity_checker.yaml'),
                        {'sim': True}],
            output='screen',
        ),
    ]

    # ════════════════════════════════════════════════════════
    # シナリオ依存アクション
    # (Gazebo 本体 / スポーン / person_relay / person_mover /
    #  obstacle_mover / SLAM・Localization / 追従プランナ)
    # は _scenario_setup 内で構築する
    # ════════════════════════════════════════════════════════
    scenario_action = OpaqueFunction(function=_scenario_setup)

    # enabled_targets (O-7): registry.yaml の既定値は空リストであり、かつ
    # export.py は空リストを生成物からサニタイズして落とす（D3）ため、実際の値は
    # launch から明示的に渡す（DetailedDesign-names.md §7.3 の note の実体）。
    # 対象は「その publisher が実際にこの launch で起動するか」で決める。
    #
    # sim: esp32_bridge は condition=UnlessCondition(sim) で起動しないため
    # esp32 は publisher が無い。runaway は /esp32/wheel_feedback（同じく無い）
    # を要るため除外。firmware も esp32_bridge が publisher のため除外。
    # Gazebo の LiDAR センサプラグインは sim/実機を問わず /scan を出すため
    # lidar は有効にする。
    #
    # state（訂正・2026-08-27）: このコメントは以前「state_manager も
    # condition=UnlessCondition(sim) で起動しないため publisher が無い」と
    # 書いていたが、これは誤りだった——**このファイルには state_manager の
    # Node 定義自体がそもそも存在しなかった**（コメントと実態が最初から
    # 食い違っていた）。WP-TEST-01 で state_manager（＋ connectivity_checker）
    # を common_nodes に追加したことで /system/state の publisher が実在する
    # ようになったが、STATE_INCONSISTENT 検出（'state' target）を有効化する
    # かどうかはこのパケットの範囲外の別判断として意図的に触れていない
    # （'mux' と同じ扱い。安全監視を新たに有効化する変更は、起動直後の
    # モード遷移シーケンス（INIT→IDLE→MANUAL）中に誤検知しないかを別途
    # 検証してから判断すべきと考えたため）。Gazebo の LiDAR センサプラグインは
    # sim/実機を問わず /scan を出すため lidar は有効にする。
    #
    # limiter（WP-TEST-01 の実装中に発見・追加。DetailedDesign-safety.md §10 #11
    # 「obstacle_limiter を SIGKILL → 重大フォルト → ESTOP → 駆動ゼロ」の自動化を
    # 書こうとしたところ、obstacle_limiter は common_nodes で sim/実機いずれでも
    # 無条件に起動し `/safety/limiter_status` を実際に20Hzで発行しているのに、
    # ここに 'limiter' が無いために safety_monitor.cpp の LIMITER_DEAD 検出
    # （targetEnabled("limiter")でゲートされている。F-5・O-7）が sim・実機の
    # 両方で常に無効だったことが判明した。obstacle_limiter 自体は WP-SAFE-03 で
    # 「DEBT-4を塞ぐ」と明記されているが、その前提となる監視の有効化が
    # 漏れていたと判断し、ここで追加する。新しい安全機能ではなく、既に実装
    # 済みの検出ロジックを実際に有効化するだけの1行修正。
    #
    # WP-SAFE-05（故障注入13）: 自己位置監視（'localization' 対象と
    # localization_health の起動）は「自己位置推定が起動するとき」だけ有効（slam_on
    # のとき、または地図指定で localization_launch（AMCL）が起動するとき。
    # Spec-safety.md §3.5.0「使っていない間は監視しない」。bringup.launch.py の
    # localization_enabled と同じ考え方）。slam_on/map_v の解決は _scenario_setup
    # （OpaqueFunction）の中でしか行えないため、sim 用 safety_monitor はそちらの
    # sim 分岐内で組み立てる（トップレベルの safety_sim_node は撤去した。
    # 'localization' はモジュールレベルの SAFETY_ENABLED_TARGETS_SIM には足さず、
    # 推定ありのときだけ一時リストへ append する。case_09 の静的読取が
    # SAFETY_ENABLED_TARGETS_SIM を参照しているため、名前自体は残す）。
    #
    # 実機: bringup.launch.py と同じ判断（WP-SAFE-01 完了報告に詳細）＋ 上記と
    # 同じ理由で limiter を追加（obstacle_limiter は実機でも common_nodes で
    # 無条件に起動する）。
    SAFETY_ENABLED_TARGETS_REAL = ['lidar', 'esp32', 'runaway', 'state', 'firmware', 'limiter',
                                   # §5.5（P-02）: bringup.launch.py の実機側と揃える。
                                   'person',
                                   # SG-A11: bringup.launch.py と同じ（記録だけ）。
                                   'mux',
                                   # Spec-safety §6.4: bringup.launch.py と同じ（記録だけ）。
                                   'controller']

    # safety_monitor: 実機設定
    # 静的ファイルを土台にし、registry.yaml 由来の生成ファイルを後段に重ねる (G-4)。
    safety_real_node = Node(
        package='th_safety',
        executable='safety_monitor',
        name='safety_monitor',
        parameters=[safety_real, os.path.join(GENERATED_DIR, 'safety_monitor.yaml'),
                    {'enabled_targets': SAFETY_ENABLED_TARGETS_REAL}],
        output='screen',
        condition=UnlessCondition(sim),
    )

    # スタブ（use_stub=true の場合）
    person_stub = Node(
        package='th_perception',
        executable='person_tracker_stub.py',
        name='person_tracker',
        parameters=[{'pattern': 'walk_forward', 'initial_x': 1.5}],
        output='screen',
        condition=IfCondition(use_stub),
    )

    # ════════════════════════════════════════════════════════
    # 実機専用ノード（sim:=false）
    # ════════════════════════════════════════════════════════

    lidar_node = Node(
        package='sllidar_ros2',
        executable='sllidar_node',
        name='sllidar_node',
        parameters=[{
            'serial_port':     '/dev/lidar',
            'serial_baudrate': 256000,
            'frame_id':        'laser_link',
            'angle_compensate': True,
            'scan_mode':       'Standard',
        }],
        output='screen',
        condition=UnlessCondition(sim),
    )

    esp32_bridge = Node(
        package='th_esp32_bridge',
        executable='esp32_bridge.py',
        name='esp32_bridge',
        # 静的ファイル（+ calib.yaml があれば）を土台にし、registry.yaml 由来の
        # 生成ファイルを最後段に重ねる (G-4)。
        parameters=[
            os.path.join(get_package_share_directory('th_esp32_bridge'),
                         'config', 'params.yaml'),
        ] + ([calib_yaml] if os.path.exists(calib_yaml) else [])
          + [os.path.join(GENERATED_DIR, 'esp32_bridge.yaml')],
        output='screen',
        condition=UnlessCondition(sim),
    )

    # person_tracker 本番実装 (human_kenchi: DR-SPAAM + PersonTracker leg モード)
    # 実機かつ use_stub:=false のときのみ有効。シミュレーションは常に gazebo_person_relay を使う。
    real_tracker_expr = PythonExpression(
        ["'", sim, "' == 'false' and '", use_stub, "' == 'false'"])

    leg_detection = IncludeLaunchDescription(
        PythonLaunchDescriptionSource(os.path.join(
            get_package_share_directory('leg_detection_bringup'),
            'launch', 'leg_detection.launch.py')),
        launch_arguments={
            'scan_topic':   '/scan_filtered',
            'target_frame': 'base_link',
            'scan_frame':   'laser_link',
            'odom_frame':   'odom',
            'use_rviz':     'false',
            'autostart':    'true',
        }.items(),
        condition=IfCondition(real_tracker_expr),
    )

    person_tracker_bridge = Node(
        package='th_perception',
        executable='person_tracker_bridge.py',
        name='person_tracker_bridge',
        output='screen',
        condition=IfCondition(real_tracker_expr),
    )

    # EKF（実機のみ: Gazebo は diff_drive plugin が /odom を発行する）
    ekf_node = Node(
        package='robot_localization',
        executable='ekf_node',
        name='ekf_filter_node',
        parameters=[ekf_yaml],
        output='screen',
        condition=UnlessCondition(sim),
    )

    # ════════════════════════════════════════════════════════
    # Nav2 + SLAM（実機・シミュレーション共通、設定ファイルのみ異なる）
    # ════════════════════════════════════════════════════════

    # Nav2 (ナビゲーション部分のみ) — シミュレーション
    # WP-SAFE-03 / N-17: nav2_bringup 純正の navigation_launch.py は使わず、
    # th_bringup/launch/navigation_launch.py（ローカルフォーク。ファイル冒頭の
    # コメント参照）を使う。behavior_server が /cmd_vel に直接 publish して
    # 安全チェーンを迂回する問題をここで塞ぐ。
    nav2_sim = IncludeLaunchDescription(
        PythonLaunchDescriptionSource(
            os.path.join(BRINGUP_DIR, 'launch', 'navigation_launch.py')),
        launch_arguments={
            'use_sim_time': 'True',
            'params_file':  LaunchConfiguration('nav2_params_sim_file', default=nav2_params_sim),
            'autostart':    'true',
        }.items(),
        condition=IfCondition(sim),
    )

    # Nav2 (ナビゲーション部分のみ) — 実機
    nav2_real = IncludeLaunchDescription(
        PythonLaunchDescriptionSource(
            os.path.join(BRINGUP_DIR, 'launch', 'navigation_launch.py')),
        launch_arguments={
            'use_sim_time': 'False',
            'params_file':  nav2_params_real,
            'autostart':    'true',
        }.items(),
        condition=UnlessCondition(sim),
    )

    # Localization / SLAM は有効 slam・map_yaml の解決が必要なため
    # _scenario_setup 内で構築する

    # ════════════════════════════════════════════════════════
    # RViz2
    # ════════════════════════════════════════════════════════
    rviz_node = Node(
        package='rviz2',
        executable='rviz2',
        name='rviz2',
        arguments=['-d', rviz_cfg],
        output='screen',
        condition=IfCondition(rviz),
    )

    # ════════════════════════════════════════════════════════
    # operator:=true（人が操作するシミュレーション）で足すノード
    # （DetailedDesign-manualsim.md §6）。定義は bringup.launch.py の
    # 該当ノードに合わせる。既定 false ではどれも起動しない。
    # ════════════════════════════════════════════════════════
    # WS-9K-B: 地図セッション ID（bringup と同じ流儀。1 回だけ生成して
    # route_recorder / replay_runner へ同じ値を渡す）。
    map_session_id = f'sess_{int(time.time() * 1000)}'
    use_map_frame = ParameterValue(
        PythonExpression(
            ["'", operator, "'.lower() in ('true', '1', 'yes')"]),
        value_type=bool)
    operator_nodes = [
        # jog_gate: 今の sim には無く、これが無いと WebUI のスティックで
        # 機体が動かない（/cmd_vel_manual_raw → /cmd_vel_manual）。
        Node(
            package='th_safety',
            executable='jog_gate',
            name='jog_gate',
            parameters=[os.path.join(GENERATED_DIR, 'jog_gate.yaml')],
            output='screen',
            condition=operator_sim_condition,
        ),
        # route_recorder / replay_runner: 教示・再生（今まで sim で試せなかった）。
        Node(
            package='th_planning',
            executable='route_recorder.py',
            name='route_recorder',
            parameters=[{'use_map_frame': use_map_frame,
                         'map_session_id': map_session_id},
                        os.path.join(GENERATED_DIR, 'route_recorder.yaml')],
            output='screen',
            condition=operator_sim_condition,
        ),
        Node(
            package='th_planning',
            executable='replay_runner.py',
            name='replay_runner',
            parameters=[{'use_map_frame': use_map_frame,
                         'map_session_id': map_session_id},
                        os.path.join(GENERATED_DIR, 'replay_runner.yaml')],
            output='screen',
            condition=operator_sim_condition,
        ),
        # map_downsampler: WebUI の地図（/route/map_view）。
        Node(
            package='th_planning',
            executable='map_downsampler.py',
            name='map_downsampler',
            parameters=[os.path.join(GENERATED_DIR, 'map_downsampler.yaml')],
            output='screen',
            condition=operator_sim_condition,
        ),
        # onsite_map_downsampler: 試験場内用の地図（/onsite/map_view）。
        Node(
            package='th_planning',
            executable='map_downsampler.py',
            name='onsite_map_downsampler',
            parameters=[os.path.join(GENERATED_DIR, 'onsite_map_downsampler.yaml'),
                        {'factor': 1, 'output_topic': '/onsite/map_view'}],
            output='screen',
            condition=operator_sim_condition,
        ),
    ]

    return LaunchDescription(
        declared_args + [
            guard_action,
            sim_time_action,
            LogInfo(msg=['[th_bringup] sim=', sim, ' slam=', slam,
                         ' scenario=', LaunchConfiguration('scenario')]),

            # パラメータ生成 (WP-PARAM-02)。ノードを1つも起動する前に
            # 同期生成する (G-1)。scenario_action / common_nodes より前に置く。
            params_generation_action,

            # シナリオ依存アクション
            # (Gazebo/スポーン/中継/人物移動/障害物/SLAM/Localization/追従プランナ)
            scenario_action,

            # URDF / robot_state_publisher
            *common_nodes,

            # safety_monitor（実機設定。sim 用は _scenario_setup の sim 分岐内）
            safety_real_node,

            # スタブ試験員ソース
            person_stub,

            # 実機ノード
            lidar_node,
            esp32_bridge,
            ekf_node,
            leg_detection,
            person_tracker_bridge,

            # Nav2
            nav2_sim,
            nav2_real,

            # RViz2
            rviz_node,

            # operator:=true のときだけのノード群（既定では起動しない）
            *operator_nodes,
        ]
    )