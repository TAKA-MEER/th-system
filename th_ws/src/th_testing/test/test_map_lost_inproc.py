"""
test_map_lost_inproc.py — 地図を失っている間の pin_registrar の断りと、
replay_runner の位置探し中の選び直し（SM-3.1.2-103・-167）。

本物のノードのクラスを同じプロセスで作り、コールバックを直接呼ぶ。起動した
ノードへの呼び出しでは作れない順序（判断待ちが残ったまま失った印が立つ・
読み直している間の選び直し）を作るため。通しは test_map_lost_node が見る。

rclpy と th_system_msgs が要る（ホストでは走らない）。
"""
import json
import os
import shutil
import sys
import tempfile

import pytest
import rclpy

from ament_index_python.packages import get_package_prefix
from th_system_msgs.msg import (MapSessionStatus, PersonStatus, StateEffect,
                                SystemState)
from th_system_msgs.srv import EditPin, RegisterPin, ResolvePin, TwoPointPress

_DIR = tempfile.mkdtemp(prefix='map_lost_inproc_')

for _pkg in ('th_onsite', 'th_planning'):
    sys.path.insert(0, os.path.join(get_package_prefix(_pkg), 'lib', _pkg))

import pin_registrar      # noqa: E402
import replay_runner      # noqa: E402


@pytest.fixture(scope='module', autouse=True)
def _ros():
    rclpy.init(args=['--ros-args', '-p', f'venue_dir:={_DIR}',
                     '-p', f'routes_dir:={_DIR}', '-p', 'use_map_frame:=true',
                     '-p', 'map_session_id:=s1'])
    yield
    rclpy.shutdown()
    shutil.rmtree(_DIR, ignore_errors=True)


# ── pin_registrar ──────────────────────────────────────────
@pytest.fixture
def reg(monkeypatch):
    pins = os.path.join(_DIR, 'pins.yaml')
    if os.path.exists(pins):
        os.remove(pins)
    node = pin_registrar.PinRegistrar()
    node.events = []
    monkeypatch.setattr(
        node, '_emit_event',
        lambda name, arg='{}': node.events.append((name, json.loads(arg))))
    monkeypatch.setattr(node, '_map_pose', lambda: (0.0, 0.0, 0.0))
    yield node
    node.destroy_node()


def _lost(node, value=True, slot='VENUE'):
    msg = MapSessionStatus()
    msg.slot, msg.mode, msg.instance_id = slot, 'MAPPING', 'g1'
    msg.venue_map_lost = value
    node._on_map_session_status(msg)


def _state(node, state):
    msg = SystemState()
    msg.mode, msg.state = 'PREP', state
    node._on_state(msg)


def _effect(node, name, **args):
    msg = StateEffect()
    msg.name, msg.args_json = name, json.dumps(args)
    node._on_effect(msg)


def _register(node, method, **kw):
    req = RegisterPin.Request()
    req.kind, req.method = kw.pop('kind', 'PANEL'), method
    for k, v in kw.items():
        setattr(req, k, v)
    return node._on_register_pin(req, RegisterPin.Response())


def _edit(node, pin_id, **kw):
    req = EditPin.Request()
    req.id = pin_id
    for k, v in kw.items():
        setattr(req, k, v)
    return node._on_edit_pin(req, EditPin.Response())


def _press(node, index, purpose='PANEL'):
    req = TwoPointPress.Request()
    req.purpose, req.index = purpose, index
    person = PersonStatus()
    person.position.x, person.confidence = float(index), 0.9
    node._on_person(person)
    return node._on_two_point(req, TwoPointPress.Response())


def _resolve(node, action):
    req = ResolvePin.Request()
    req.action = action
    return node._on_resolve_pin(req, ResolvePin.Response())


def _files(node):
    with open(node._pins_path, 'rb') as f:
        return f.read()


def _two_pins(node):
    assert _register(node, 'ROBOT_POSE', kind='HOME').success
    assert _register(node, 'ROBOT_POSE').success
    return [p['id'] for p in node._pins]


@pytest.mark.parametrize('slot', ['VENUE', 'ROUTE', ''])
def test_lost_is_read_whatever_the_slot(reg, slot):
    _lost(reg, slot=slot)
    assert not _register(reg, 'ROBOT_POSE').success
    assert reg._pins == []


def test_every_registration_is_refused_and_nothing_changes(reg):
    home, panel = _two_pins(reg)
    before, mem = _files(reg), json.dumps(reg._pins)
    _lost(reg)
    for method in ('ROBOT_POSE', 'MAP_TAP', 'TWO_POINT', 'PLANE'):
        res = _register(reg, method, tap1_x=1.0, tap2_x=2.0)
        assert not res.success, method
        assert res.message == pin_registrar.VENUE_LOST_MESSAGE, method
    assert not reg._accepting
    res = _edit(reg, panel, update_pose=True, x=3.0, y=3.0)
    assert not res.success and res.message == pin_registrar.VENUE_LOST_MESSAGE
    res = _press(reg, 1)
    assert not res.accepted and res.reject_reason_key == 'venue_mapping_lost'
    assert _files(reg) == before and json.dumps(reg._pins) == mem


def test_rename_order_delete_still_work(reg):
    home, panel = _two_pins(reg)
    assert _register(reg, 'ROBOT_POSE').success
    other = reg._pins[-1]['id']
    _lost(reg)
    assert _edit(reg, panel, new_name='盤A').success
    assert _edit(reg, panel, move=1).success
    assert [p['id'] for p in reg._pins][1:] == [other, panel]
    assert _edit(reg, panel, is_delete=True).success
    assert [p['id'] for p in reg._pins] == [home, other]
    assert '盤A'.encode() not in _files(reg)


def test_found_again_accepts(reg):
    _lost(reg)
    _lost(reg, False)
    assert _register(reg, 'ROBOT_POSE').success


def test_place_pin_effect_writes_nothing_while_lost(reg):
    _two_pins(reg)
    before = _files(reg)
    _lost(reg)
    reg._p1, reg._yaw, reg._kind = (5.0, 5.0), 0.0, 'PANEL'
    _effect(reg, 'place_pin')
    assert _files(reg) == before and len(reg._pins) == 2


def test_register_in_progress_is_given_up_once(reg):
    _state(reg, 'REGISTER')
    _effect(reg, 'begin_two_point', kind='PANEL')
    assert _press(reg, 1).accepted
    _lost(reg)
    assert reg.events == [('evt.register_rejected',
                           {'reason': 'venue_mapping_lost'})]
    assert reg._p1 is None and not reg._accepting
    _lost(reg)
    _lost(reg)
    assert len(reg.events) == 1, '同じ値が届くたびにやめ直した'


def test_register_before_the_first_point_is_given_up(reg):
    """①を押す前は世代の変化では打ち切られない。失った印で打ち切る。"""
    _state(reg, 'REGISTER')
    _effect(reg, 'begin_two_point', kind='PANEL')
    _lost(reg)
    assert reg.events == [('evt.register_rejected',
                           {'reason': 'venue_mapping_lost'})]
    assert not reg._accepting


def test_begin_after_the_loss_is_given_up(reg):
    _lost(reg)
    _state(reg, 'REGISTER')
    reg.events.clear()
    reg._reject_owed = False
    _effect(reg, 'begin_two_point', kind='PANEL')
    assert reg.events == [('evt.register_rejected',
                           {'reason': 'venue_mapping_lost'})]
    assert not reg._accepting


def test_summon_is_not_a_registration(reg):
    _lost(reg)
    _effect(reg, 'begin_two_point', kind='SUMMON')
    assert reg.events == []
    assert _press(reg, 1, 'SUMMON').accepted


def _held(reg):
    """登録し直しの判断待ちを、壁の近くの地図の代わりに直接置く。"""
    _, panel = _two_pins(reg)
    reg._hold_pin_warning('PANEL', 1.0, 1.0, 0.0, 0.1, 'reregister',
                          pin_id=panel, new_name='')
    return panel


@pytest.mark.parametrize('action', ['place', 'retreat'])
def test_resolve_pin_writes_nothing_while_lost(reg, action):
    _held(reg)
    before = _files(reg)
    reg._venue_map_lost = True   # 印が立つのと同時に届いた返事
    res = _resolve(reg, action)
    assert not res.success and res.message == pin_registrar.VENUE_LOST_MESSAGE
    assert _files(reg) == before


def test_resolve_pin_cancel_still_works_while_lost(reg):
    _held(reg)
    reg._venue_map_lost = True
    assert _resolve(reg, 'cancel').success
    assert reg._pending_warn is None


def test_pending_warning_is_dropped_on_loss(reg):
    _lost(reg, False)   # 世代は先に届いている（失った印だけが変わる）
    _held(reg)
    _lost(reg)
    assert reg._pending_warn is None


# ── replay_runner: 位置を探している間の選び直し ────────────
def _write_route(route_id):
    points = [[0.1 * i, 0.0, 0.0] for i in range(20)]
    with open(os.path.join(_DIR, route_id + '.json'), 'w') as f:
        json.dump({'id': route_id, 'name': route_id, 'generation': 1,
                   'length_m': 1.9, 'point_count': len(points),
                   'start_yaw': 0.0, 'recorded_at_ms': 0, 'frame_id': 'map',
                   'map_session_id': 's1', 'points': points}, f)


@pytest.fixture
def runner(monkeypatch):
    _write_route('a')
    _write_route('b')
    node = replay_runner.ReplayRunner()
    node.events = []
    monkeypatch.setattr(node, '_emit_event',
                        lambda name, arg='{}': node.events.append(name))
    yield node
    node.destroy_node()


def _load(node, route_id):
    _effect(node, 'load_route', route_id=route_id)


@pytest.mark.parametrize('first,second', [
    (None, 'no map'), ('no map', None)])
def test_reselect_during_reload_drops_the_old_result(
        runner, monkeypatch, first, second):
    """pgm の無い経路の読み直し中に選び直す。前の結果は使わない。"""
    calls = []

    def reload_map(route_id, init_pose=None):
        calls.append(route_id)
        if route_id == 'a':
            _load(runner, 'b')
            runner.after_b = (runner._localize_pending,
                              runner._localize_quality, list(runner.events))
            return first
        return second

    monkeypatch.setattr(runner, '_reload_map', reload_map)
    _load(runner, 'a')
    assert calls == ['a', 'b']
    assert runner._route_id == 'b'
    assert (runner._localize_pending, runner._localize_quality,
            list(runner.events)) == runner.after_b


@pytest.mark.parametrize('route_id', ['nothing', 'a'])
def test_new_load_route_cancels_the_running_search(runner, route_id):
    """読めない経路を選んでも、前の経路の探索・TF 待ちは残さない。"""
    runner._set_localizing(True)
    runner._localize_pending = True
    gen = runner._search_gen
    runner._search_result = (gen, 'initial', 'a', None, [], None)
    if route_id == 'a':
        os.remove(os.path.join(_DIR, 'a.json'))
    _load(runner, route_id)
    assert runner._search_gen > gen
    assert runner._search_result is None
    assert not runner._localize_pending and not runner._localizing
