# 試験場内の実装

[DetailedDesign.md](DetailedDesign.md) の詳細。**`PREP` / `PANEL_NAV` / `AT_PANEL` / `SUMMON` / `HOME_NAV`。**

先方の要望「お立会試験で配電盤上部を安全に確認したい」「前日準備が大変」に
**直接あたるのがこの区間**である。ここでは**速度は評価軸にならない**（1 回の移動は数 m）。
効くのは**盤前に何 cm・何度で着けるか**と、**1 盤あたり何操作かかるか**（盤の数だけ掛かる）。

---

## 0. パッケージ構成

```
th_onsite/
├── th_onsite/two_point_core.py      2 点指示の幾何（純粋）
├── th_onsite/wait_clear_core.py     退避待ちゲート（純粋）
├── th_onsite/align_core.py          超信地旋回（純粋）
├── th_onsite/pin_store.py           ピンの永続化（純粋）
├── th_onsite/plane_core.py          LiDAR 平面認識（純粋・§3.6／§8.3。O-a1 が決まるまで保留）
├── scripts/pin_registrar.py         PREP の登録
├── scripts/venue_navigator.py       PANEL_NAV / SUMMON / HOME_NAV を 1 ノードで
└── scripts/wait_clear_gate.py       退避待ち
```

**`venue_navigator` を 3 モードで 1 ノードにする理由**: 3 つは行き先の決め方が違うだけで、
`NAV` → `BLOCKED` → `ALIGN` → `ARRIVED` の走らせ方が完全に同じ。
別ノードにすると `FollowPath` の扱い（§3）が 3 か所に散る。

---

## 1. Nav2 の使い方（**最重要**）

### 1.1 `NavigateToPose` ではなく `FollowPath` を使う

**これを書かないと `NavigateToPose` が使われ、「停止」のたびに経路が変わる。**

| 要求 | 出典 |
| --- | --- |
| `PAUSE` → `NAV` は「**同じ経路の続きから。再検索はしない**」 | `Spec-modes.md` §3.1.2（`T-PNAV-03`） |
| 「**最初に決めたルートが通れるようになるのを待つ。自動でルートを変えない**」 | `Spec-onsite.md` §6 |
| 「走行開始時に決定した経路を逸脱しない」 | `Spec-transit.md` §0.3 |

| 案 | 評価 |
| --- | --- |
| `NavigateToPose` のゴールを cancel して再送 | **× 再プランが走る。**上の 3 つすべてに違反 |
| `controller_server` を lifecycle で deactivate / activate | △ 復帰が重く、costmap も落ちる |
| **走行開始時に `/plan` を保存し、`FollowPath` アクションで走らせる** | **◎** |

### 1.2 手順

```
1. ui.goto / evt.clear_ok で行き先が確定
2. planner_server の ComputePathToPose を 1 回だけ呼ぶ → nav_msgs/Path を得る
3. Path を保持し、controller_server の FollowPath アクションへ送る  → NAV
4. ui.stop → FollowPath を cancel。Path と進捗インデックスは保持    → PAUSE
5. ui.run  → 保持した Path の残りを FollowPath へ再送               → NAV
6. evt.blocked → cancel。Path は保持したまま待つ                    → BLOCKED
7. evt.unblocked → 残りを再送                                        → NAV
8. ui.reroute → ここで初めて ComputePathToPose をやり直す            → NAV
```

**`replan` という effect が呼ばれたときだけ再計算する。**それ以外では Path を触らない。

### 1.3 塞がれた／通れるようになったの判定

| 事象 | 判定 |
| --- | --- |
| `evt.blocked` | 保持した Path 上の前方 `blocked_lookahead_m` 以内に、グローバルコストマップで通行不能なセルがある状態が `blocked_hold_ms` 続いた |
| `evt.unblocked` | 同じ条件が解消した状態が `unblocked_hold_ms` 続いた |

**タイムアウトしない**（`F-11`）。`BLOCKED` は待ち続ける。
`BLOCKED` からも `ui.stop` で `PAUSE` へ抜けられる（待たされている間に手で動かしたい場合）。

### 1.3.1 経路の機体形状検査（`Spec-onsite.md` §6.1.1・2026-10-22）

`NavfnPlanner` は機体を点（内接円相当）として経路を引くので、0.55 m 角の機体が通れない
隙間にも経路を引く。`venue_navigator` が**経路を引き直すたび**（`_compute_result_done`。開始・
`ui.reroute`・塞がれた後の再探索のすべてがここを通る）、`FollowPath` を送る前に検査する。
純関数は `venue_nav_core.path_footprint_collision`（ROS 非依存。試験は `test_venue_nav_core.py`）。
当たれば経路を捨て（`_path = None`）、`evt.blocked`（reason `footprint_collision`・当たった点の
x/y/値）で `BLOCKED` へ。以降は既存の再探索（毎周期 `_recheck_compute`）が引き直しのたびに
同じ検査をする。経路を引き直さない再送（保持経路の再開・`_resend_cached`）は検査しない
（引いた時点で検査済み。送る前の確認は従来どおり `path_ahead_clear`）。PAUSE 中に届いた
経路は、通れなければ保持せず捨てる（再開で計画し直して検査する）。

| 項目 | 決め方 | 理由 |
| --- | --- | --- |
| 機体の形 | 半幅 0.275 m の正方形。`nav2_params.yaml` の global_costmap の `footprint` と同じ（試験で照合） | 計画と同じ寸法で見る |
| 当たりの値 | 経路計画の地図（`/global_costmap/costmap`）の **致死（100）だけ**。内接（99）は当たりにしない | 内接は「中心が壁から 0.275 m 以内」の印。四角形そのものを置く検査で含めると内接円ぶん二重に太る |
| セルの扱い | 各セルを解像度ぶんの正方形とみなし、機体の正方形と**重なれば**当たり（辺が触れるだけは除く） | セル中心だけで見ると壁の厚みの半セル（0.025 m）甘くなり、壁面の間隔 0.50 m の隙間が通ってしまう（計画の内接判定がセル中心基準でこれを許す） |
| 未知（-1） | 当たりにしない | 計画が `allow_unknown: true`。会場地図の外周の未知で通れる通路を拒否しない |
| 地図の外 | 経路の点（機体中心）が地図の外なら当たり。四角形が地図の端にはみ出す部分は見ない | 確認できないものは通さない |
| 向き | 各点の進行方向 = 弧長で前後 0.10 m の点を結ぶ向き | 経路は 8 近傍で階段状。隣の点との向きだと斜めの通路で揺れて誤って拒否する |
| 出発点と終点 | その場で回るので、進行方向の向きで当たっても、16 方向（22.5 度刻み）のうち**当たらない向きが 1 つでもあれば通す** | 実機の位置は物理的にそこに居る。地図の幽霊マークで詰まないように |
| 行き先の最終姿勢 | 終点で行き先（ピン・呼び寄せ点）の向き `yaw` に四角形を置いて**必ず**確かめる（向きを変えて逃げない） | 向き合わせ後の姿勢で壁に当たるピンは、そこに止まれない |
| 間引き | 経路の弧長 0.15 m ごと＋終点（解像度 0.05 m の全点ではない） | 機体幅 0.55 m に対して十分重なる。9 m の経路で約 4 ms（ホスト実測。試験は 250 ms 未満を縛る） |
| 障害物マップが無い／座標系違い | 検査せず通す（警告 1 回） | 無いなら Nav2 の経路計画も動いていない。前進は障害物リミッタが止める |
| ログ | `経路の機体形状検査: 点 N (x, y) 向き D 度に 0.55 m 角を置くと通れない区画（(cx, cy) 値 V）に当たる → 走らず BLOCKED` | |

既知の限界: 開始前のコストマップ消去（幽霊マーク一掃）の直後は、まだ消去前の地図が届いている
ことがあり、幽霊マークで誤って `BLOCKED` になりうる。次の再探索（約 2 秒後）で新しい地図に
なれば通る。WebUI は理由によらず状態の帯に「経路が塞がれています」を出す（理由の出し分けはしない）。
試験専用に node パラメータ `path_footprint_check`（既定 true）で検査を切れる。実機では触らない。

### 1.4 速度と障害物

| 項目 | 担当 |
| --- | --- |
| 速度上限 `v_slow` | **`obstacle_limiter`**（ゾーン `IN`）。Nav2 の `max_vel_x` は上限として置くが権威ではない |
| 障害物で停止 | `obstacle_limiter`（`source_class = AUTO`）＋ Nav2 のローカルコストマップ |
| **自動回避しない** | Nav2 の局所回避を切る。`FollowPath` のコントローラを純粋な経路追従に寄せる |

---

## 2. 2 点指示（`Spec-onsite.md` §3.1 ／ `U-3`）

### 2.1 幾何（`two_point_core.py`）

```python
def two_point_pose(p1: tuple[float, float], p2: tuple[float, float]) -> Pose2D:
    """① が立ってほしい位置（＝ゴール）、② は向きを与えるためだけの点。
    ①→② のベクトルが盤の法線方向になる。Spec-onsite.md §3.1 / U-3"""
    yaw = math.atan2(p2[1] - p1[1], p2[0] - p1[0])
    return Pose2D(x=p1[0], y=p1[1], theta=yaw)   # ← ① がゴール
```

> **原典との差異に注意**: `NewDesign-onsite.md` は「②が立ってほしい位置」と書いているが、
> **`U-3` で①がゴールに上書きされている。**間違えると盤の 1 m 手前で止まる。

| 項目 | 仕様 |
| --- | --- |
| 押すもの | **同じボタンを、異なる 2 か所で押す**（`DF-D-2` の解決） |
| 座標の出どころ | **押した瞬間の追従対象の位置**（`/person/targets` の選択中） |
| 点間距離 | `two_point_spacing_m`（推奨 1 m）。**実測して `RegisterPin` の応答に返す** |
| 精度 | `two_point_angle_error_deg(spacing, sigma)`（[DetailedDesign-params.md](DetailedDesign-params.md) §3.2） |
| 用途 | **待機場所登録（`F-08`）・盤登録・呼び寄せ（`F-09`）・ライン誘導の初期姿勢**。4 つとも同じ部品 |
| 保存の有無 | 登録は保存する。**呼び寄せは保存しない。**それだけが違う |

### 2.2 受付条件（`CL-M-10` / `C-05`）

| 条件 | 挙動 |
| --- | --- |
| 追従対象を確実に認識している | 登録できる |
| **ロスト中、またはロスト直後** | **拒否。猶予は無い**（走行時の `tracker_lost_grace_ms` は効かない） |
| 信頼度が `register_min_confidence` 未満 | 拒否 |
| 候補が 2 人以上で対象未選択 | **登録ボタンを非活性**にする |

**誤った座標が地図に永続化されると当日まで気づけない**ので、走行より厳しくする。
拒否は `evt.register_rejected` ＋ `reject_reason_key`。**対象選択の操作に被らない位置**に W-3 を出す。

### 2.3 点間距離が短すぎるとき

`two_point_spacing_m` を大きく下回ると角度誤差が発散する。
**実測距離が `two_point_min_spacing_m` 未満なら②を拒否し、「もう少し離れて押してください」を出す。**

---

### 2.4 画面: 人を地図の上に出す・①のあとの仮のピン（D155・D156）

S-20「人の位置で」と S-21 の呼び寄せで同じ部品を使う（`th_ws/web_ui/src/`）。

| 部品 | 役割 |
| --- | --- |
| `parts/personPlace.js`・`ros/usePeopleOnMap.js` | 候補を、測ったときの機体の位置で地図に置く。押した人の**いまの番号と位置**を決め直す |
| `parts/personView.js`・`ros/useApproachView.js` | 始めに一度だけ約 3 m に寄せ、終わったら元の見え方に戻す。見えている範囲の外の人の三角の場所 |
| `parts/twoPointPin.js`・`ros/useTwoPointPin.js` | ①の前・返事待ち・②の前・壁の警告の状態。向きと長さの計算は `two_point_core.py` と同じ |
| `ros/usePersonPlacing.js` | 上の 3 つと機体への指示、帯の文をつなぐ。返事が 5 秒来なければ①から押し直せる |
| `parts/selectionCheck.js`・`ros/useSelectionWatch.js` | 送ったあと、機体が押した人を選んだかを見る（レーダーと共用。[DetailedDesign-webui.md](DetailedDesign-webui.md) の「人を押して選ぶ」） |
| `parts/mapPeople.js`・`parts/MapPeople.jsx`・`parts/PersonMark.jsx` | 印の置き場所と描画。印の形はレーダー（`RadarSelect.jsx`）と共用。大きさと押せる範囲（半径 30）は画面の px |
| `parts/OnsiteMap.jsx`（`people`・`aimPin`） | 人の印を、ピン・機体・仮のピンより先に押させる。離すまでに動いたら地図の移動として扱い、選ばない |

* **番号と一緒に、押した人の機体基準の位置を送る**（`ui.select_target {index, x, y}`。x・y は `/person/targets` の候補の座標そのまま。機体は位置で選ぶ）。並びは知らせのたびに変わるので、描いたときの値を送らず、押した時点の最新の知らせで決め直す。近くに 2 人いて決められないとき・知らせが古いときは送らず、押し直しを頼む。
* 仮のピンの位置は `/onsite/two_point` の返事の `x`・`y`（`has_point`）を使い、画面で推測しない。`has_point` が無ければ①からやり直す。
* `REGISTER` の間は機体が選び直しを受けないので送らない（「やめる」で選び直す）。`SUMMON` / `POINT` では選び直せて、①からやり直しになる。
* 壁の警告の間は仮のピンを残し、3 択が片付いたら消す。

## 3. `PREP`（前日の地図作成と登録）

### 3.1 手順と状態の対応

| `Spec-onsite.md` §2 の手順 | 状態 | 実装 |
| --- | --- | --- |
| 1 試験準備画面を開く | `IDLE` → `PREP` / `MAPPING` | `map_session.open(VENUE, MAPPING)` |
| 2 地図作成を開始 | `MAPPING` | slam_toolbox マッピングモード |
| 3 待機場所に立って登録 | `REGISTER` | `RegisterPin(kind=HOME)` |
| 4 待機場所ピンが立つ | `MAPPING` | **この姿勢を地図の初期位置とする** |
| 5 追従で連れ回しながら地図を生成 | `MAPPING` | **`follow_runner` が `PREP` でも動く**（§3.2） |
| 6〜7 各盤の前で登録 → ピンが立つ | `REGISTER` → `MAPPING` | `RegisterPin(kind=PANEL)` |
| 8 ピンをタップして名前を設定 | `MAPPING` | `EditPin` |
| 9 1 ボタンで待機場所に戻す | `RETURN` | §3.4 |
| 10 地図を修正（人の映り込みを消す） | `EDIT` | §3.5 |
| 11 「保存」で地図を確定 | `SAVED` | `map_session.save()` |
| 12 「終了」 | → `IDLE` | |

**手順どおりの順番でなくてもよい**（`Spec-onsite.md` §2 の追記）。
`EDIT` には手順 9 を経由せず入れるし、`SAVED` のあとも「走行」で `MAPPING` に戻れる（`F-32`）。

### 3.1.1 保存した会場地図の情報（D159。`/map_session/venue_map`）

`slam_control` が `VenueMapInfo` を出す（transient_local。変わったときだけ）。

| 項目 | 出どころ |
| --- | --- |
| `exists` | `venue/map.posegraph` と `.data` がある。破棄・「新しい試験日」では会場地図のファイルは消えないので `true` のまま |
| `saved_at` | 保存に成功したとき書く `map.saved_at`。無い古い地図は 0。保存に失敗したら変えない |
| `instance_id` / `pin_count` | 保存した地図の `map.instance_id` と、`/onsite/pins` の `map_instance_id` が同じときのピンの件数（違えば 0） |
| `picture` | 保存に成功したあと SaveMap で `map.pgm`／`.yaml` を書き直し、400 px の PNG にする。書き出しに失敗したら古い画像も消して画像なし（会場地図の保存は成功のまま） |
| `view_rotation_deg` | `map.view_rotation_deg`（D118） |

### 3.2 連れ回しは追従走行そのもの

**`follow_runner` が `PREP/MAPPING` でも動く。**担当範囲は
[transit](DetailedDesign-transit.md) §0.0 が唯一の定義。専用の追従ロジックを作らない。

**対象確定のゲートは同 §0.0 のノード側条件で行う**（`PREP` に `CONFIRM` 状態が無いため）。

| 違い | |
| --- | --- |
| 速度上限 | `v_slow`（ゾーン `IN`。`obstacle_limiter` が適用） |
| 自動ブレーキ | 既定 ON |
| 「確認」 | 無い（`PREP` に `CONFIRM` 状態は無い） |

### 3.3 ピンのランタイム登録（**現行に無い機能**）

> 現行は `th_bringup/config/panels.yaml` を `panel_navigator` が**起動時に 1 度読むだけ**で、
> 追加・編集・削除・再登録の手段が無い。`panels.yaml` は廃止する。

| サービス | 動作 |
| --- | --- |
| `/onsite/two_point` | ①②の押下を受ける。②で `evt.two_point_done` |
| `/onsite/register_pin` | 2 点指示の結果からピンを作り、`pins.yaml` へ書いて `/onsite/pins` を publish |
| `/onsite/edit_pin` | 名前変更・削除・再登録（位置と向きの上書き。下記）・順番の変更 |

**登録し直し（`update_pose`）の壁の判定（D152。`Spec-onsite.md` §3.5・§3.7）。**新規の地図タップ登録と同じ関数を使う
（壁の上 `cell_occupied` は拒否、種別のしきい値より近ければ `PinWarning` を出して 3 択）。判断待ちの間はピンを変えず、
`resolve_pin` の `place`／`retreat` で**その id のピン**を書き換える（`new_name` もそのとき反映）。改名・削除・順番の変更は判定しない。

判断待ちを取り下げる場面（別のピンを変えたり作ったりしないため）: そのピンの削除・全削除、別の登録や登録し直しの開始、
`/system/state` のモードの変化、`/map_session/status` の会場地図の世代の変化。判断待ちの間に改名したら、後の名前が残る。
新しい登録（いまの姿勢・地図タップ）の判断待ちも、同じ条件で取り下げる（前の地図の座標で登録しないため）。
2 点指示の判断待ちは FSM が `REGISTER` で待っているので、条件が違う。
`PREP/REGISTER` を出たら取り下げる（非常停止・手押しの間は「はい」で戻るので残し、この間の 3 択は失敗を返す）。
会場地図の世代が変わったら取り下げ、`evt.register_rejected`（`map_changed`）で FSM も `REGISTER` から出す
（非常停止・手押しの間は、`REGISTER` に戻ってから出す）。
判断待ちが無くても、登録で①を記録した後に世代が変わったら、①を捨てて同じように打ち切る（①を押す前は打ち切らない）。
2 点指示の判断待ちがある間の登録し直しは拒否する（FSM が `REGISTER` で待っているため、上書きしない）。

`pin_store.py` は `PinList` ⇄ `pins.yaml` の相互変換だけを持つ純粋モジュール。
書き込みは `yaml_writer.py`（コメント保持。既存流用）を使う。

| 制約 | |
| --- | --- |
| `kind=HOME` | **1 つだけ。**2 つ目は既存を置き換える（確認ウィンドウ W-4 で二段階） |
| `kind=PANEL` | 何個でも。`id` は `panel_01` から自動採番 |
| 座標系 | **`map` フレーム。**登録時に `map→base_link` ではなく、**追従対象の位置を `map` へ変換して使う** |

#### 3.3.1 地図に仮のピンを置く登録（方式 C・`Spec-onsite.md` §3.7・D152〜D154。画面側）

| 部品（`th_ws/web_ui/src/`） | 役割 |
| --- | --- |
| `parts/placePin.js` | 計算だけ（React なし）。仮のピンの状態（`placePinReduce`）・壁の近さ・一番近い壁の向き・画面と地図の座標・機体へ送る 2 点 |
| `parts/placeHandle.js` | 指でつまむ所の大きさ（画面の px）と、回す丸の置き場所。丸が枠の外や地図の上のボタンの下に入るときは、ピンのまわりを回した所に出す |
| `parts/usePlacePin.js` | 状態を持つ。`revert` はつまむ前に戻す（2 本目の指が触れてピンチになったとき） |
| `parts/OnsiteMap.jsx`（`place`） | 指の動きを「置く・つまむ・動かす・地図の移動・拡大」に分ける。`PlacePinMark.jsx` で描く |
| `ros/usePinRegistrarParams.js` | 壁の判定のしきい値を `pin_registrar` から読む。画面に固定値を持たない |
| `screens/S20Prep.jsx` | 帯の文とボタン・登録・3 択・途中でやめる条件 |

* 新しい登録は `/onsite/register_pin`（`method="MAP_TAP"`）に 2 点を送る。① はピンの位置、② は向きの先 3 m の点（向きを伝えるためだけの点で、保存されない）。
  登録し直しは `/onsite/edit_pin`（`update_pose=true`）に位置と向きを送る。
* 画面の壁の判定は知らせるためのもの。登録してよいかは `pin_registrar` が決める。壁に近いときの 3 択（`/onsite/pin_warning` → `/onsite/resolve_pin`）は、新しい登録と登録し直しで同じ。
* 仮のピンは、成功の返事か 3 択の決定（登録・離して登録）でだけ消える。断られた・返事が無い（5 秒）・3 択で「やめる」のときは残し、直して押し直せる。
  機体が判断待ちを取り下げたとき（3 択を選んでいないのに `active=false`）は、仮のピンも消す。
* 壁の警告が出たら、吹き出しと断りの文を閉じて帯の 3 択だけにする。警告（トピック）と断りの返事（サービス）はどちらが先に届いてもよい。
  「離して登録」がまだ近くて聞き直されたときは、機体の基準が離した位置へ移るので、仮のピンもそこへ動かす。
  登録できない状態（`PREP` 以外・`RETURN`・`REGISTER`・地図の開き直し・登録し直すピンの削除）と「順番を決める」では消す。

### 3.4 手順 9「1 ボタンで待機場所へ」

**保存前の、作りかけの地図で自己位置推定して戻る**（`Spec-onsite.md` §2.1）。想定どおり。

| 項目 | 実装 |
| --- | --- |
| 行き先 | 待機場所ピン（手順 3 で既に地図上にある） |
| 走らせ方 | **`venue_navigator` と同じ `FollowPath`**（§1） |
| 地図 | マッピングモードのまま。`map→odom` は生きている |
| 到着 | `evt.arrived` → `EDIT` |

### 3.5 地図の修正（`CL-M-3`）

| 項目 | 仕様 |
| --- | --- |
| 誰が | **試験員**（WebUI の操作者）。2 人目の補助を要しない（目標 G3） |
| 何を | 地図上で範囲を選び、**人の映り込みを消す** |
| 元に戻す | できる（`EraseMapRegion(undo=true)`） |
| 実装 | 占有格子の該当セルを `-1`（未知）にする。**`0`（空き）にしない** — 通れると誤認させないため |
| いつ | 保存前 |

**人の映り込みが実際に問題になるかは未検証**（`O-c2`）。
「作業者が写り込んで特殊なツールで整形が必要」は伝聞であり、この構成で再現するか未確認。
**人物マスク実装の要否はこのテストで決まる**（最も安いテスト。`Spec-params.md` §8 の③）。

→ **`WP-MEAS-02`（「人が歩いている部屋で地図を作ってみる」）が段階 0 にある。**
実装ではなく測定の作業パケットで、この結果が `WP-ONSITE-04` の範囲を決める
（[wp0](DetailedDesign-wp0.md) `WP-MEAS-02`）。

### 3.7 前日の地図を当日そのまま使うか（`O-d5` / `CL-M-7`）

**`Spec-open.md` は「実証実験の会場条件が分からないと決められない」として未確定のまま残している。**
決められないのは**方針**であって、**実装の形**は決められる。決めないと
「当日ずれていたときに何もできない」か「毎日作り直すしかない」の二択になる。

#### 3.7.1 何が問題か

| | |
| --- | --- |
| 前提 | 前日に `PREP` で地図とピンを作り、当日はその地図で `PANEL_NAV` / `SUMMON` / `HOME_NAV` を回す |
| 崩れる条件 | **当日、物の配置が変わっている**（納品物が搬入された・パレットが動いた・仕切りが増えた） |
| 何が起きるか | ① 自己位置推定が合わない ② Nav2 の costmap が実際と食い違い、**通れる経路を通れないと判断する／通れない経路へ突っ込む** ③ **ピンの座標は地図座標なので、地図がずれるとピンもずれる** |

**③ が最も重い。**①②は走れば分かるが、③は**盤の前に着いたつもりで別の場所に着く。**

#### 3.7.2 決めること — 「作り直す／そのまま使う」の二択にしない

**3 段の使い分けにする。**どれを採るかは当日その場で試験員が選ぶ（事前に決め打たない）。

| 段 | いつ | やること | 実装 |
| --- | --- | --- | --- |
| **A. そのまま使う** | 配置がほぼ同じ | 既存の `venue` 地図を `LOCALIZING` で開く。ピンはそのまま | 既存（`map_session` の `VENUE` スロット） |
| **B. 書き足す** | 一部だけ変わった | `A` に加えて **`map_update` フラグを ON にして走る。**差分は保存できる | **`REPLAY` の `map_update` と同じ仕組みを `PANEL_NAV` 系にも効かせる**（§3.7.3） |
| **C. 作り直す** | 大きく変わった／自己位置が合わない | `PREP` をやり直す。**ピンは 2 点指示で取り直す** | 既存 |

**B を用意するのが今回の決定である。**A と C は既にある。

#### 3.7.3 B の実装（`map_update` を試験場内モードへ広げる）

| 項目 | 仕様 |
| --- | --- |
| フラグ | 既存の **`map_update`**（[names](DetailedDesign-names.md) §3.1）をそのまま使う。新設しない |
| 有効なモード | **`PANEL_NAV` / `SUMMON` / `HOME_NAV` / `AT_PANEL`** を追加（現行は `REPLAY` のみ） |
| 置き場所 | **S-21 の「地図」タブ**にトグルを 1 つ。既定 **OFF** |
| 保存 | `map_session` の `dirty` が立ち、S-21 に「地図に未保存の変更があります」。保存は **`ui.save`**（`SystemState.unsaved` に `venue_map` が入る）。**遷移行は `T-PNAV-09` / `T-SUM-14` / `T-HNAV-08` / `T-ATP-07`**（§3.7.3.1） |
| **ピンの扱い** | **ピンは動かさない。**地図だけを更新する。**ピンがずれていると感じたら C（取り直し）へ行く**のが唯一の正しい経路 |

#### 3.7.3.0 地図更新 OFF の間の凍結（`map_freezer`。Spec-onsite §4.0.2）

slam_toolbox（`map_and_localization_slam_toolbox_node`）は localization にしても直近のスキャンを
一時的にグラフへ足して `/map` を配信し続ける。購読者は付け替えず、出力だけを逃がす。

```txt
slam_toolbox ─(/map を /map_live へ remap)→ map_freezer ─→ /map ─→ map_downsampler / onsite_map_downsampler /
                                              ▲   ▲                pin_registrar / global_costmap(static) / WebUI
        /system/state (mode・prev_mode・map_update)  /map_session/freeze_anchor（slam_control）
```

| 項目 | 内容 |
| --- | --- |
| ノード | `th_config_manager/scripts/map_freezer.py`（判定と写しの状態機械は `map_freezer_core.py`＝ROS 非依存）。`bringup.launch.py` で slam_toolbox と**同じ条件**（`map_yaml==''` かつ `enable_route_slam` または `stage>=3`）で起動。respawn あり |
| パラメータ | `republish_period_s`（既定 5.0。凍結中に写しを再配信する周期。0 で再配信しない）。launch の直書き（registry に載せる値ではない） |
| 通す（凍結しない） | 地図を開いていない（`unloaded`）／地図更新 ON／有効モード（ESTOP・CARRY は `prev_mode`）が `PREP`・`TEACH_FOLLOW`・`TEACH_MANUAL` |
| 凍結する | 地図を開いて localization にしている（`opened` または `saved` のあと）かつ地図更新 OFF かつ上に当たらない |
| 写しが無いのに凍結が要る | 生の地図を通し、警告ログ（`PASS_NO_COPY`）。止めるより現状どおり通す方を選んだ |
| 写しを取る契機 | `opening`〜`opened` の間に届いた最後の `/map_live`（無ければ `opened` のあと最初の 1 枚）。`opening` で直前の地図を捨てるので、開く前の PREP の地図は掴まない。`saving` 時点の最新の `/map_live` を `saved` で写しにする（保存せず OFF に戻すと写しは変わらない）。`unloaded` で写しを捨てる |
| slam_toolbox だけが再起動 | `slam_control` が `unloaded` を出す（`_handle_estimator_replaced`。§3.7.3.0b）。契機なしに届いた `/map_live` では写しを上書きしない |
| 関連トピック | `/map_live`・`/map`・`/map_session/freeze_anchor`（[names](DetailedDesign-names.md) §6.4）。`/map_metadata`・`dynamic_map` は remap の対象外で、機体内に購読者は無い |
| 試験 | `test_map_freezer_core.py`（ホスト）・`test_map_freezer_node.py`・`test_map_freeze_anchor_node.py`（ROS2 要） |

#### 3.7.3.0b slam_toolbox が作り直されたときの扱い（`slam_control`）

`Spec-onsite.md` §4.0.3（地図を開き直すまで自律移動しない）のための扱い。起き直りが速いとサービスの途切れは見えないので、気づくのはプロセスの見張り（[safety](DetailedDesign-safety.md) §5.3.1）。

| 項目 | 内容 |
| --- | --- |
| 気づく時点 | 見張りが落ちを数えた時点。地図の破棄は kill した時点。見張りが一度もプロセスを見ていないときだけ、サービスの消失→再出現 |
| すぐすること | `instance_id` を新しくする・会場地図を未読込にする・`dirty` を下ろす・経路地図の書き足し保存先を消す（開き直すまで `commit_map_patch` は「開いている地図が無い」で拒否）・`freeze_anchor` に `unloaded`・`/map_session/status` を出す |
| モードの再適用 | 後継のプロセスが居てサービスが使えるようになってから。応答が無ければ呼び直す。`estimator_restarting` も後継が居るまで下ろさない |
| 回数 | 1 回の作り直しで 1 回。あとから見えたサービスの途切れでは扱い直さない |
| 計画的な読み直し・作り直し | ここは通らない。成功したら持ち越した再適用は捨てる（読み直しがモードを入れている） |
| 読み直しの最中の落ち | 読み直し（会場・経路・「続きから再開」）を失敗にする。開いたことにせず、書き足しの保存先にもしない |
| 試験 | `test_estimator_crash_node.py`（ROS2 要） |

**地図を失った印**（SM-3.1.2-166・-167）。持ち主は `slam_control`。`/map_session/status` の `route_map_lost`・`venue_map_lost` に載せ、`state_manager`・`replay_runner`・画面は同じ値を読む。受信前は「失っていない」、途絶の判定はしない（`venue_unloaded` と同じ）。`slam_control` 自身が起動し直すと消える。

| 印 | 立つ | 下りる |
| --- | --- | --- |
| `route_map_lost` | 経路地図を開いている（書き足し保存先がある）間の計画しない作り直し。経路地図の読み直し中の落ち | 経路地図の読み直しの成功。地図の破棄では変えない |
| `venue_map_lost` | 会場地図の作成中（画面から開始・「続きから再開」のあと。保存しても作成中）の計画しない作り直し | 「続きから再開」の成功・会場地図を開き直す・地図の破棄（「新しい試験日」を含む）・ピンが 1 つも無いときの地図作成の開始 |

| 受け手 | 立っている間 |
| --- | --- |
| `slam_control` | 会場地図を保存しない（書く直前に落ちを数え直す。画面・effect・サービスのどの経路でも）。effect の拒否では `evt.venue_map_save_failed` を出さない（帯と二重になる） |
| `state_manager` | `REPLAY` の `ui.run`・`ui.resume_yes`・`ui.localize_global`・`ui.replay_direction` は `replay_map_lost`（`T-RML-*`）。`PREP` の `ui.save`・`ui.return_home`・`ui.resume_yes` は `venue_mapping_lost`（`T-VML-*`） |
| `replay_runner` | 走行中でも速度を出さない（経路の座標が地図のとき） |
| 画面 | S-14 は理由と「経路を選び直す」の明滅、S-20 は帯と理由。S-20 に入った時点で立っていれば入口のカードから始める |

試験: `test_map_lost_node.py`・`test_replay_direction_node.py`（ROS2 要）、`e2e/map-lost.spec.js`。

#### 3.7.3.1 追加が必要な遷移行（**4 行。無いと段 B が成立しない**）

**`map_update` を ON にしても、書き足した地図を確定する遷移が無かった。**
`REPLAY` にしか `ui.save` の行が無く（`T-REPLAY-08`）、試験場内 4 モードは `SAVED` 状態も持たない。
**このままだと S-21 でトグルを ON にして走っても `ui.save` が `not_allowed` で必ず拒否され、
終了時に W-4 で「破棄」しか選べない**——段 B が消えて A と C の二択に戻る。

| id | mode | state | event | guard | to_mode | to_state | effects | `spec_ref` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **`T-PNAV-09`** | `PANEL_NAV` | `PAUSE` | `ui.save` | `map_update` | `=` | `=` | `commit_map_patch` | `SM-3.1.2-099` |
| **`T-SUM-14`** | `SUMMON` | `PAUSE` | `ui.save` | `map_update` | `=` | `=` | `commit_map_patch` | `SM-3.1.2-101` |
| **`T-HNAV-08`** | `HOME_NAV` | `PAUSE` | `ui.save` | `map_update` | `=` | `=` | `commit_map_patch` | `SM-3.1.2-102` |
| **`T-ATP-07`** | `AT_PANEL` | `IDLE_P` | `ui.save` | `map_update` | `=` | `=` | `commit_map_patch` | `SM-3.1.2-100` |

**`SAVED` 状態を作らない。**`REPLAY` の `T-REPLAY-08` は `SAVED` へ移るが、
試験場内モードは**走行の続きが前提**なので状態を変えずに effect だけ撃つ
（`SAVED` を作ると `T-*-09` 相当の復帰行が 4 本増え、`AT_PANEL` では出口が塞がる）。

**あわせて `attributes.yaml` の `has_record` を 4 モードとも「`map_update` が ON のときだけ true」にする**
（[state](DetailedDesign-state.md) §8.2 の ※ を `REPLAY` 限定から広げる）。

> **正本へ反映済み**（2026-08-17。申し送り A-13）。`Spec-open.md` **F-41** ／
> `Spec-modes.md` §3.0-③・`SM-3.1.2-099`〜`-102` ／ `Spec-onsite.md` §4.0.1 ／
> `Spec-webui.md` §3.11 ／ `Spec-transit.md` §0.1。
> **正本の 4 行が先にあり、上の 4 行はその実装である**（§11 のテスト 2r も通る）。

**`commit_map_patch` の保存先は「最後に開いた地図」**（`slam_control` の `map_patch_target`）:

| 最後に開いた／保存した地図 | 書き先 | 旧版 | 補足 |
| --- | --- | --- | --- |
| 会場地図（`/map_session/open` の `VENUE` reload 成功） | `venue/map` | 残さない（1 枚のみ。Spec-params §6） | localization のまま serialize。`instance_id` は変えず `.instance_id` に今の世代を書き直す（ピンの `map_instance_id` と一致し続ける）。`saving`/`saved`/`save_failed` を `freeze_anchor` に出す |
| 経路地図（`ROUTE` の save／reload 成功） | その経路地図 | 1 世代残す | 従来どおり |
| どちらも無い／両方立っている | 書かない（拒否） | — | 取り違えて上書きするより拒否 |

`VENUE` の reload 成功で経路の保存先（`_open_route_base`）を消し、`ROUTE` の save／reload で `_venue_loaded` を下ろす。

> **「地図を書き足したのだからピンも自動で補正する」をやってはいけない。**
> 補正の根拠が無い（どのピンがどれだけずれたかは推定できない）。
> **座標を勝手に動かすと、盤の前に着いたつもりで別の場所に着く**——③ をむしろ悪化させる。

#### 3.7.4 A か C かを試験員が判断できるようにする

**「地図が合っているか」を人が目で見て分かる形で出す。**判定を自動化しない
（合っている／いないの閾値を決める根拠がまだ無い ＝ `O-d5` が未確定である理由そのもの）。

| 表示 | 内容 | 出どころ |
| --- | --- | --- |
| **スキャンの重ね描き** | 地図の上に**現在の `/scan_filtered` を重ねて描く。**ずれていれば見た目で分かる | S-21 の地図タブ。`MapCanvas` |
| 自己位置の確度 | slam_toolbox の推定確度 | `/map_session/status` |
| **待機場所ピンとの実測ずれ** | 待機場所に居るはずの位置で `/onsite/declare_home` を押すと `offset_m` / `offset_deg` が返る | 既存（§4.1） |

**§4.1 の「待機場所にいることの宣言」が、そのまま地図ずれの測定器になる。**
新しい仕組みを作らない。**`offset_m` が大きければ C（作り直し）を勧める案内を出す。**

#### 3.7.5 申し送り

| 項目 | 扱い |
| --- | --- |
| **どの段を既定にするか** | **`O-d5` のまま。**会場条件が分かるまで決めない。実装は 3 段すべてを持つので、決まったら既定値を変えるだけ |
| `offset_m` の「大きい」の閾値 | **(c)。**`home_declare_tolerance_m` を流用するか別値にするかは実測後（[params](DetailedDesign-params.md) §6.2） |
| 作業パケット | **`WP-ONSITE-04` に含める**（`PREP` の地図修正と同じ `map_session` を触るため）。B の UI は `WP-UI-07`（S-21） |

### 3.6 平面認識による 1 ボタン登録（方式 B）

| 順 | 動作 |
| --- | --- |
| 1 | 「登録」を押す。**押した時点の立ち位置を暫定ゴールとして記録**（`F-12`） |
| 2 | 試験員がその場を退く → **退避待ちゲート**（§5）を使う |
| 3 | 暫定ゴールまで移動する |
| 4 | 盤面の平面を認識して向きを決める → `evt.plane_done` |
| 5 | ピンが立つ |

**手順 1 が要る理由**（`O-r6`）: その時点で盤の位置はまだ登録されていないので、
機体は「配電盤前」がどこか知らない。

**遮蔽の問題**（`CL-M-2`）: 登録の瞬間、試験員はロボットと盤の間に立っており盤面が隠れる。
手順 2 の退避で解消するが、**退避完了の判定は §5 と同じ仕組みを使う**。

平面検出は LiDAR の 2D スキャンから直線を当てる（RANSAC）。
`th_onsite/plane_core.py` に純粋関数として置く。**方式 A（2 点指示）が本命で、これは付随機能。**

---

## 4. 当日（`PANEL_NAV` / `AT_PANEL` / `SUMMON` / `HOME_NAV`）

### 4.1 待機場所にいることの宣言（`CL-D-2`）

**試験画面を開いた直後は `IDLE` のまま**（`Spec-modes.md` §4.2）。この間に宣言と照合を行う。

| 順 | 実装 |
| --- | --- |
| 1 | `map_session.open(VENUE, LOCALIZING)` |
| 2 | 試験員が「いま待機場所にいる」を押す → `/onsite/declare_home` |
| 3 | 待機場所ピンの姿勢を初期姿勢として与える |
| 4 | LiDAR で照合し、**推定結果とピンのずれ**を返す |
| 5 | `home_declare_tolerance_m` / `_deg` を超えていれば警告ウィンドウ → 「置き直す」か「このまま宣言する」 |

`force=true` で 5 を押し切れる。**押し切ったことを記録に残す**（後で誤差の原因を追える）。

### 4.2 (a) ピンを選ぶ

`ui.goto{kind: PANEL, pin_id}` → `PANEL_NAV` / `NAV`。
行き先は**登録済みピンの姿勢**（位置＋向き）。

選んだ行き先は `venue_navigator` が `/onsite/panel_goal` でも出す（F-67・Spec-onsite §4.1。読むだけの外部表示が経路から推し量らなくて済むように）。

| トピック | 型 | QoS | いつ出すか | 空の意味 |
| --- | --- | --- | --- | --- |
| `/onsite/panel_goal` | `th_system_msgs/PanelArrival` | reliable・transient_local・depth 1 | 起動時に1回（行き先なし）。以降は「いま外へ出すべき行き先」（純関数 `published_panel_goal`。`PANEL_NAV` かつ保留ゴールありのときだけピン ID と行き先の位置・向き）が変わったときだけ（判定は `select_pin` 成功後と `/system/state` のモード更新後） | `panel_id=''`・pose ゼロ（orientation は w=1）・`frame_id='map'` が「行き先なし」（`PANEL_NAV` でない／保留ゴールが無い） |

### 4.3 (b) その場で呼ぶ

`ui.goto{kind: SUMMON}` → `SUMMON` / `POINT` → 2 点指示 → `WAIT_CLEAR` → `NAV`。
**(a) と同じ幾何で、保存しないだけ**（`F-09`）。

### 4.4 次の行き先

(a) のあとも (b) のあとも**同じ 3 つ**を選べる（待機場所／次の配電盤／その場で呼ぶ）。
原典は書き分けが違っていたが**統一した**（`O-r7`）。

`working == true` の間はすべて拒否（`T-ATP-05` のガード `goto_allowed` が偽になる。`reject_reason_key = "working_in_progress"`）。

---

## 5. 退避待ちゲート（`F-10` / `CL-D-6`）

**試験員が退く前に機体が発進してはいけない。**

`th_onsite/wait_clear_core.py`（純粋）:

```python
def evaluate(target_xy, goal_xy, satisfied_since_ms, now_ms, p) -> ClearVerdict:
    d = dist(target_xy, goal_xy)
    if d >= p.clear_distance_m:
        if satisfied_since_ms and now_ms - satisfied_since_ms >= p.clear_hold_ms:
            return ClearVerdict.OK
        return ClearVerdict.WAITING
    return ClearVerdict.NOT_CLEAR      # 保持時刻はリセットされる
```

| 項目 | 仕様 |
| --- | --- |
| 条件 | 対象がゴールから `clear_distance_m` 以上離れ、`clear_hold_ms` 継続 |
| 満たされない間 | **発進しない。**画面に「退いてください」＋現在の距離を出す（`/onsite/wait_clear`） |
| 追跡が切れたら | 発進しない → `evt.target_lost` → `POINT` へ |
| **タイムアウト** | `clear_timeout_ms` 超過で `evt.clear_timeout` → `POINT` へ（**中止してやり直す**） |
| 適用先 | 呼び寄せ (b) ／ 平面認識 1 ボタン登録（§3.6 手順 2〜3） |
| **ジョグ介入** | **不可**（`F-28` の除外）。手動 UI を非活性にし「退避待ちの中止」を代わりに出す |

**タイムアウトする理由**（`F-11`）: 人は戻ってこられる。永久に発進しない状態を作らない。

### 5.1 退避方向のサニティチェック（任意・`C-02` の①の残し方）

退避待ちで退避方向は自動的に観測できる。
**観測した退避がほぼ放射方向だった場合に限り**、2 点指示で得た向きと突き合わせる。
食い違ったら試験員に再指示を促す。

**単独の根拠にはしない。**試験員は盤とロボットの間から**横に退く**のが自然で、
退避ベクトルは法線に対しておよそ 90° ずれるため。**実装は任意。**

---

## 6. `ALIGN`（到着後の向き合わせ）

`th_onsite/align_core.py`（純粋）:

```python
def align_command(current_yaw, target_yaw, p) -> tuple[float, float]:
    err = wrap_to_pi(target_yaw - current_yaw)
    if abs(err) <= p.align_tolerance_rad:
        return (0.0, 0.0)                      # 完了 → evt.align_done
    w_min = min(p.turn_in_place_w_min_rps, p.align_w_max)   # 下限 > 上限なら上限まで
    magnitude = min(p.align_w_max, max(w_min, abs(p.align_kp * err)))
    return (0.0, copysign(magnitude, err))     # 超信地旋回。並進しない
```

| 項目 | 仕様 |
| --- | --- |
| 動き | **超信地旋回のみ。**`linear.x = 0` |
| 目標 | (a) 登録済みピンの向き ／ (b) 2 点指示で与えた向き |
| 完了 | `evt.align_done` → `AT_PANEL` / `IDLE_P` |
| 速度 | **回すときは `turn_in_place_w_min_rps`（0.40 rad/s）以上。**上限は `align_w_max_rps`。比例制御のまま指令を細らせるとモーターの不感帯（0.25〜0.30）で回らない（Spec-onsite §6.2.1。2026-11-10）。`obstacle_limiter` の **L3** の上限（`w_align_max` 0.45）はこの下限より上に保つ（Spec-safety §2.2） |

---

## 7. `AT_PANEL`（配電盤前）

### 7.1 範囲外

| 項目 | 扱い |
| --- | --- |
| ピッチ・ヨー・高さ（カメラ昇降） | **別担当。**扱わない（`O-d2`） |
| 盤前での低速並進 | **含めない**（`O-d3`） |

### 7.2 作業中ボタン（暫定インターフェース）

| `working` | 挙動 |
| --- | --- |
| ON | 待機場所・別の配電盤・呼び寄せの**いずれを選んでも拒否**。画面に理由を出す |
| OFF | 通常どおり次の行き先を選べる |

**未確定**（`O-a6`）: 誰がいつ押すか、OFF ＝作業完了とみなしてよいか、
正式なインターフェース（到着通知／昇降完了／撮影完了／中断通知）。

**将来の置き換えに備えて、`working` を立てる経路を 2 本用意しておく。**

| 経路 | 実装 |
| --- | --- |
| いま | `ui.working{on}` |
| 将来 | `/lift/status` を購読して自動で立てる。**トピック名だけ予約しておく** |

### 7.3 到着ずれのリカバリ（`O-d3`）

低速並進を含めないので、外れたときに詰め直す手段が無い。当面は 3 つ。

| 案 | 実装 |
| --- | --- |
| **1. ジョグ介入で手で詰める** | `T-ATP-03`。速度は **`v_jog_panel`**（`F-24`）。`v_reverse` 相当まで落とす |
| 2. 呼び寄せ (b) でやり直す | `ui.goto{kind: SUMMON}` |
| 3. 到着後の LiDAR 盤面正対 | §8。**作るかどうかは `O-a1` 次第** |

`v_jog_panel` は `AT_PANEL` のジョグ中**だけ**適用する。
`obstacle_limiter` が `/system/state` の `mode == AT_PANEL && jog_active` で選ぶ
（[DetailedDesign-safety.md](DetailedDesign-safety.md) §3.2 — 上限の選択にだけ状態を使う、の唯一の例）。

---

## 8. 到着精度と盤面正対（`F-22` / `O-a1`）

### 8.1 誤差は 2 つの合成である

```
① 2 点指示が与える「目標の向き」自体の誤差 = two_point_angle_error_deg(L, σ)
② Nav2 がその目標にどれだけ着けるか        = nav_tolerance_deg

盤前で出る向き誤差 ≒ √(①² + ②²)      … 独立なら二乗和平方根
                     最悪の重なりなら ① + ②
```

**②だけを敷居にすると「足りる」と誤判定する帯域ができる**（`F-22`）。
`derive.py` の `combined_heading_error()` が両方を返す。

### 8.2 正対を作るかは要求許容差で決まる

```
camera_lift_tolerance_deg  >  合成誤差  →  2 点指示だけで足りる。正対は作らない
camera_lift_tolerance_deg  <  合成誤差  →  到着後に別ループで詰める正対が必要
```

`camera_lift_tolerance_deg` は **(a) 未取得**（`O-a1`）なので、現時点では決まらない。

**先に「どこまで緩められるか」を交渉する**（`Spec-params.md` §8 の②）。
聞くより交渉が先、という順序をここでも守る。

### 8.3 作る場合の設計（保留）

到着後、LiDAR で正面の直線を当てて法線を求め、`ALIGN` と同じ超信地旋回で詰める。
`th_onsite/plane_core.py` を §3.6 と共用できる。
**`O-a1` が決まるまで着手しない。**

---

## 9. 受け入れ条件

| # | 検証 | 手段 |
| --- | --- | --- |
| 1 | `two_point_pose()` で**①がゴール**になっている（`U-3`） | `test_two_point_core.py`。**②をゴールにしたら失敗するテストを書く** |
| 2 | ロスト中・低信頼度で登録が拒否される（猶予なし） | `test_pin_registrar.py` |
| 3 | `PAUSE` → `ui.run` で**再プランが走らない** | `FollowPath` の goal id が同一であることを確認する統合テスト |
| 4 | `BLOCKED` がタイムアウトしない | 10 分待っても `BLOCKED` のままであること |
| 5 | **退避待ちで発進しない → タイムアウトで中止** | Gazebo 故障注入 §10-7 |
| 6 | `WAIT_CLEAR` 中は手動 UI が非活性 | UI テスト＋`th_state` が `ui.jog.hold` を拒否 |
| 7 | `working == true` で行き先が拒否される | `test_state_core.py`（`T-ATP-05` のガード `goto_allowed`） |
| 8 | ピンの追加・改名・削除・再登録が再起動後も残る | `test_pin_store.py` ＋ 実機 |
| 9 | 地図修正で消したセルが**未知（-1）**になる | `test_map_erase.py` |
| 10 | 待機場所の宣言でずれが検出される | Gazebo（ピンから 1 m ずらして置く） |

```bash
python3 -m pytest src/th_testing/test/test_two_point_core.py \
                  src/th_testing/test/test_wait_clear_core.py \
                  src/th_testing/test/test_align_core.py -v
ros2 launch th_bringup gazebo.launch.py scenario:=panel_shuttle
```

---

### 9.1 sim で試験場内の流れを通す（Gazebo・WebUI なし）

機体が無いときに観客向け表示（dg-system）などを確かめるため、Gazebo の sim で
前日（PREP）から当日（`PANEL_NAV` → `AT_PANEL` → `HOME_NAV` → `AT_HOME`）までを
通常の状態機械で通せるようにする。開発モードは使わない。代役は
`th_ws/scripts/onsite_sim_flow.py`（`measure_sim_fake.py` と同じ作り）で、WebUI が
使う口だけを使う（新しいサービスや近道は作らない）。

- **起動引数 `venue_dir`**（`gazebo.launch.py`。既定 `/root/th_data/sim/venue`）:
  sim のときだけ `pin_registrar` の `venue_dir` と `slam_control` の
  `venue_map_dir` に渡す。実機の `bringup.launch.py` は変えず
  `/root/th_data/venue` のまま。sim:=false では `slam_control` も実機の置き場に戻る。
- **データの置き場**: sim の会場地図・ピンはホストの `th_ws/data/sim/venue/`
  （`.gitignore` 済み。実機の `th_ws/data/venue/` と分けるため、sim が実機の
  会場データを上書きしない）。
- **sim で起動するノード**: `pin_registrar`（bringup 13d と同じ生成 yaml）・
  `wait_clear_gate`（同 13f）を `sim:=true` のときに足した。あわせて sim の
  `slam_toolbox` を bringup 16. と同じ `map_and_localization_slam_toolbox_node`
  に揃え `respawn=True` を付けた（stock の `async_slam_toolbox_node` には
  `set_localization_mode` が無く `slam_control` の地図作成の開始/停止と
  会場地図の読み直しが sim では通らず、respawn が無いと SIGTERM の後に
  プロセスが死んだまま戻らないため。実機確認済み）。
- **代役の手順**（`onsite_sim_flow.py`。画面の在席は `/ui/active_screen` を 2 Hz）:
  1. 前日: `ui.enter_mode{PREP}` → `/slam_control/set_mapping` で地図作成を開始し、
     `/onsite/reset_pins` で前回のピンを掃除する。待機場所ピンは現在の機体姿勢で
     `/onsite/register_pin`（`ROBOT_POSE`）、配電盤ピンは前方 `--panel-dist`
     （既定 2.0 m）を地図タップ登録（`MAP_TAP`＝方式 C）する。壁近接の警告が
     出たら `/onsite/resolve_pin` の `place` を選ぶ（WebUI の 3 択と同じ）。
     `ui.save` で保存（`SAVED`）→ `ui.finish` で IDLE。
  2. 当日: `ui.enter_mode{AT_HOME}` → `/map_session/open`（VENUE・reload）で
     会場地図を開き「読み込み済み」（LOCALIZING）にする。`/onsite/select_pin` で
     配電盤ピンを選び `ui.goto{PANEL}` → `AT_PANEL`、`ui.goto{HOME}` → `AT_HOME`。
  3. `--skip-prep` で前日を飛ばし、前回保存した sim の会場データで当日だけ流せる。
- **固定する試験**: `test_gazebo_measure_launch.py` が launch の記述から
  `pin_registrar`・`wait_clear_gate`・`venue_dir` の既定と両ノードへの配線・
  bringup 側が実機の置き場のまま・sim の `slam_toolbox` が
  `map_and_localization` ノードで respawn すること（`set_localization_mode` の受け手）を縛る。

---

## 10. KPI（`Spec-onsite.md` §8）

| 指標 | 見方 |
| --- | --- |
| 平面検出の成功率 | 方式 B について |
| 法線誤差 [deg] | **2 点指示との差分**を取れば絶対基準がなくても相対評価できる |
| **押下回数** | 1 盤あたり試験員が画面を何回触るか。**盤の数だけ掛かるので効く** |
| 盤が壁と面一のときの挙動 | 段差がない場合に破綻しないか |
| 地図作成＋盤登録の所要時間と手修正回数 | 目標 G3。**ベースラインが未取得**（`O-a3`） |

---

## 11. 逆引き

| 仕様書 | ここでの反映 |
| --- | --- |
| `Spec-onsite.md` §0（骨子） | §4 |
| §1（扱うデータ） / `CL-M-9` | §3.3・[DetailedDesign-params.md](DetailedDesign-params.md) §10 |
| §2（前日の手順） / `U-7` / `F-32` | §3 |
| §2.1（作りかけの地図で戻る） / `O-r8` | §3.4 |
| §2.2（地図の修正） / `CL-M-3` / `O-c2` | §3.5 |
| §2.3（ピンの編集） / `CL-M-6` | §3.3 |
| §3.1（2 点指示） / `U-3` / `DF-D-2` / `F-08` / `F-09` | §2 |
| §3.2（平面認識） / `F-12` / `O-r6` / `CL-M-2` | §3.6 |
| §3.3（盤面正対） / `F-22` / `O-a1` / `O-c3` | §8 |
| §3.4（採らない方式） / `C-02` | §5.1 |
| §3.5（受付条件） / `CL-M-10` / `C-05` | §2.2 |
| §4.0（待機場所の宣言） / `CL-D-2` | §4.1 |
| §4.1〜4.3（当日の 2 つの行き方） / `C-12` / `O-r7` / `DF-D-4` | §4 |
| §5（退避待ちゲート） / `F-10` / `F-11` / `F-28` | §5 |
| §6（Nav2 方針） | §1 |
| §7（配電盤前） / `O-a6` / `O-d3` / `F-24` | §7 |
| §8（KPI） | §10 |
