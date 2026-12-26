#!/usr/bin/env python3
"""地図の下に敷くカメラの色（/depth_map/picture）を、動いている sim で確かめる。約 60 秒。

設計: docs/plan/detailed/DetailedDesign-depthcamera.md §9。起動と準備は map_check.py と同じ。
床に赤い紙（厚さ 0。LiDAR にも深度にも出ない）を置き、絵の赤い所が真の位置と合うかを見る。
  1. 地図作成: 走ってその場で 1 周 → 赤い紙・床・低い箱が正しい所に出る。天板の下は床の色のまま
  2. 保存 → 破棄で絵が空になる → 開くと戻る
  3. 送る頻度と大きさ
絵は /tmp/color_1.png（地図作成）・/tmp/color_2.png（開いた後）に残す。
"""
import struct
import sys
import time
import zlib

import numpy as np
import rclpy
from gazebo_msgs.srv import SpawnEntity
from geometry_msgs.msg import Pose
from map_check import LATCHED, MapCheck
from sim_check import boxes
from std_srvs.srv import Trigger
from th_system_msgs.msg import MapPicture
from th_system_msgs.srv import OpenMapSession

SHEET = (-1.9, -3.1, 1.0, .6)    # 赤い紙の中心 x・y と大きさ（world）
SDF = """<sdf version="1.6"><model name="red_sheet"><static>true</static><link name="l"><visual name="v">
<pose>0 0 0.004 0 0 0</pose><geometry><box><size>{2} {3} 0.004</size></box></geometry>
<material><ambient>1 0 0 1</ambient><diffuse>1 0 0 1</diffuse><specular>0 0 0 1</specular></material>
</visual></link></model></sdf>""".format(*SHEET)


def unpack(m):
    """RGBA の PNG（フィルターなし）→ (H, W, 4)。"""
    png, pos, body = bytes(m.png), 8, b''
    while pos < len(png):
        n, kind = struct.unpack('>I4s', png[pos:pos + 8])
        body += png[pos + 8:pos + 8 + n] if kind == b'IDAT' else b''
        pos += 12 + n
    return np.frombuffer(zlib.decompress(body), np.uint8).reshape(m.height, -1)[:, 1:].reshape(m.height, m.width, 4)


class ColorCheck(MapCheck):
    def __init__(self):
        super().__init__()
        self.pics = []
        self.n.create_subscription(
            MapPicture, '/depth_map/picture', lambda m: self.pics.append((time.monotonic(), m)), LATCHED)

    def cells(self):
        """色のあるマスの中心（地図の座標）と色。"""
        m = self.pics[-1][1]
        a = unpack(m)
        r, c = np.nonzero(a[..., 3])
        xy = np.stack([m.origin_x + (c + .5) * m.resolution, m.origin_y + (m.height - r - .5) * m.resolution], 1)
        return xy, a[r, c, :3].astype(int)

    def look_color(self, text, path):
        self.spin(4.)
        m = self.pics[-1][1]
        if not len(m.png):
            self.say(False, f'{text}: 絵が空')
            return
        open(path, 'wb').write(bytes(m.png))
        xy, c = self.cells()
        red = (c[:, 0] > c[:, 1] + 60) & (c[:, 0] > c[:, 2] + 60)
        d = np.abs(xy - SHEET[:2]) - np.array(SHEET[2:]) / 2      # 紙の縁からの距離（内側が負）
        out, deep = d.max(1), (d.max(1) < -.10)
        near = np.abs(xy - SHEET[:2]).max(1) < 1.5
        stray = int((red & near & (out > .10)).sum())
        self.say(red[deep].mean() > .97 and deep.sum() > 50 and stray == 0,
                 f'{text}: 赤い紙の内側 {deep.sum()} マスの {red[deep].mean()*100:.0f}% が赤・'
                 f'縁から 10 cm より外の赤 {stray}・はみ出しの最大 {out[red & near].max()*100:.0f} cm')
        lo, hi = map(np.array, boxes()['flat_board'])
        flat = c[np.all((xy > lo[:2] + .08) & (xy < hi[:2] - .08), axis=1)]
        self.say(len(flat) > 60 and np.all(flat[:, 2] < flat[:, 0] - 60), f'  高さ 5 cm の黄色い板の上面: {len(flat)} マス')
        lo, hi = map(np.array, boxes()['table'])
        under = np.all((xy > lo[:2] + .15) & (xy < hi[:2] - .15), axis=1)
        self.say(len(xy) > 3000, f'  色のあるマス {len(xy)}・天板の下 {under.sum()} マス・'
                 f'絵 {m.width}x{m.height}・{len(m.png)/1024:.0f} KB')


def main():
    c = ColorCheck()
    c.spin(2.)
    at = Pose()
    at.position.x, at.position.y = SHEET[:2]
    c.call(SpawnEntity, '/spawn_entity', SpawnEntity.Request(name='red_sheet', xml=SDF, initial_pose=at))
    c.spin(1.)
    c.drive(.4, 0., 2.)
    c.turn(2 * np.pi)
    c.look_color('地図作成', '/tmp/color_1.png')
    t = np.diff([a for a, _ in c.pics[1:]])     # 1 枚目は、つないだときに届く前の絵
    c.say(len(t) > 2 and t.min() > 2.8, f'送る間隔 {t.min():.1f}〜{t.max():.1f} 秒（{len(c.pics)} 枚）')
    r = c.call(OpenMapSession, '/map_session/open',
               OpenMapSession.Request(slot='VENUE', session_id='venue', mode='save'))
    c.spin(2.)
    n = c.st['colored']
    c.call(Trigger, '/slam_control/discard_map', Trigger.Request())
    c.spin(2.)
    c.say(r and r.success and n and not len(c.pics[-1][1].png) and c.st['colored'] == 0, f'破棄: 色 {n} → {c.st["colored"]}')
    _, R, p = c.poses[-1]
    r = c.call(OpenMapSession, '/map_session/open', OpenMapSession.Request(
        slot='VENUE', session_id='venue', mode='reload', has_initial_pose=True,
        initial_x=float(p[0]), initial_y=float(p[1]), initial_yaw=float(np.arctan2(R[1, 0], R[0, 0]))))
    c.spin(1.5)
    c.say(r and r.success and c.st['colored'] >= n * .95, f'開く: 色 {c.st["colored"]}')
    c.look_color('開いた後', '/tmp/color_2.png')
    rclpy.shutdown()
    print('合格' if c.ok else '不合格')
    return 0 if c.ok else 1


if __name__ == '__main__':
    sys.exit(main())
