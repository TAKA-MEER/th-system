# 走行方式の実装

[DetailedDesign.md](DetailedDesign.md) の詳細。**保管場所⇔試験場の 7 方式。**

**`LINE`（ライン誘導走行）と `LEASH`（電子リード走行）は §6・§7 でインターフェースと
受け入れ条件だけを確定させ、内部設計は後回しにする**（ユーザー決定）。
遷移表・名前辞書・画面は他方式と同じ粒度で確定済みなので、後から内部を埋めれば繋がる。

---

## 0. 挙動ノードの共通形

**すべての挙動ノードはこの形に従う。**例外を作らない。

```python
class BehaviorNode(Node):
    MY_MODE = "FOLLOW"          # 担当するモード
    ACTIVE_STATES = {"RUN"}     # このときだけ速度指令を出す

    # sub: /system/state (transient_local)
    # pub: /cmd_vel_behavior (Twist), /system/event (StateEvent)
    def on_tick(self):          # update_rate_hz
        if st.mode != self.MY_MODE or st.state not in self.ACTIVE_STATES:
            self._release()      # publish を止める。ゼロを撃たずに黙る
            return
        out = self.core.update(...)     # 純粋コアを呼ぶだけ
        self.pub_cmd.publish(out.twist)
```

### 0.0 `follow_runner` の担当範囲（**ここが唯一の定義**）

`follow_runner` は 3 モードで使い回す。**他の節でこの値を書き直さない。**

```python
MY_MODE       = {"FOLLOW", "TEACH_FOLLOW", "PREP"}
ACTIVE_STATES = {"CONFIRM", "CONFIRM_PAUSE", "RUN", "REC", "MAPPING"}
```

| モード | 走る状態 | 走り出す条件 |
| --- | --- | --- |
| `FOLLOW` | `CONFIRM`（旋回のみ）／ `RUN` | `SELECT` → `ui.confirm` → `ui.run` で対象が確定している |
| `TEACH_FOLLOW` | `CONFIRM`・`CONFIRM_PAUSE`（旋回のみ）／ `REC` | 対象が選ばれている（`T-TEACH-01F`・`-03`）**かつ `/route/status` が届いていて `points ≥ 1`**（§3.8） |
| **`PREP`** | **`MAPPING`** | **`PREP` に `CONFIRM` は無い**ので、代わりに**ノード側でゲートする**（下記） |

**`PREP/MAPPING` で走り出す条件**（`CONFIRM` の代わり）:

```
target_selected かつ confidence ≥ follow_start_min_confidence が
follow_start_hold_ms 継続してから、はじめて速度指令を出す
```

`Spec-modes.md` §9 は `PREP` の人物追跡を「登録時のみ要」としているが、
**連れ回し（手順 5）でも追従はする。**対象確定のゲートが無いまま追従を始めると、
別人や椅子の脚を追って地図を汚す。**状態遷移は増やさず、ノード側の条件で塞ぐ。**

### 0.1 4 つの規約

| # | 規約 | なぜ |
| --- | --- | --- |
| **B1** | **ROS2 非依存の純粋コア＋薄いノード。**アルゴリズムは `*_core.py` に置き、ノードは配線だけ | `follow_planner_core.py`（422 行・28 テスト）の流儀。pytest が ROS2 なしで回る |
| **B2** | **`ACTIVE_STATES` 以外では publish を止める。**ゼロ Twist を撃たない | 止めるのは `twist_mux` のタイムアウト（0.5 s）と `obstacle_limiter` の役目。ゼロを撃つと `manual_joy` との競合で挙動が読めなくなる |
| **B3** | **状態遷移を自分で決めない。**`evt.*` を `/system/event` へ出すだけ | 遷移の正本は `transitions.yaml`（[DetailedDesign-state.md](DetailedDesign-state.md)） |
| **B4** | **数値リテラルを書かない。**すべて `registry.yaml` 由来 | [DetailedDesign-params.md](DetailedDesign-params.md) |

### 0.2 障害物判定は挙動ノード側にも置く

[DetailedDesign-safety.md](DetailedDesign-safety.md) §3.1 の二層構造の上側。

| 層 | 判定距離 | 追従対象の除外 |
| --- | --- | --- |
| **挙動ノード**（ここ） | `obstacle_stop_distance_m` | **する**（自分が追っている人を障害物と読まない） |
| `obstacle_limiter` | `obstacle_floor_distance_m`（より小さい） | しない |

流用元は `mapless_follow_core.py:119-157` の `is_path_blocked()`。
**人物除外（`person_exclude_*`）を含めてそのまま使う。**

### 0.3 「停止」「保存」「終了」

`Spec-transit.md` §0.1 の 3 語は、**トリガ 3 つに 1:1 で対応する**。

| 語 | トリガ | 挙動ノードから見ると |
| --- | --- | --- |
| 停止 | `ui.stop` | 状態が `PAUSE` になる → `ACTIVE_STATES` から外れる → publish を止める |
| 保存 | `ui.save` | `effect: finalize_route` などが `th_route` に届く |
| 終了 | `ui.finish` | モードが `IDLE` になる → 同上 |

**挙動ノードは 3 語を知らない。**状態だけを見る。

### 0.4 前提条件の確認（`CL-T-2` / `Spec-transit.md` §0.6）

メインメニュー（S-01）で走行方式ボタンを非活性にする判定。
**`th_state` が `mode_entry_allowed` ガードで行い、UI は結果を表示するだけ。**

| 前提 | 判定 | `reject_reason_key` |
| --- | --- | --- |
| 教示済み経路があるか | `th_route` の `/route/list` が空でない | `no_route_recorded` |
| 人物追跡が動いているか | `tracker_enabled == true` | `tracker_disabled` |
| リードデバイスが繋がっているか | `evt.leash_present` を受けている | `device_not_connected` |
| カメラが繋がっているか | `/camera/status` が生きている | `device_not_connected` |
| **いま保管場所にいるか**（教示 2 種） | **人の責任。**判定しない | — |
| 区画線があるか | **人の責任。**判定しない | — |

**教示 2 種は復路では選べない**（`F-25`）。
判定できないので、S-01 に「保管場所から開始してください」を常時出す。

---

## 1. 追従走行（`FOLLOW`）

### 1.1 流用元は `mapless_follow_core.py` である

> **注意**: 名前から `follow_planner_core.py` を使いたくなるが**違う**。
> `FollowPlannerCore.update()` は **Nav2 のゴール（`kind="nav_goal"`）を返す**実装で、
> 「専用の速度トピックへ出す」という本設計と噛み合わない。
> さらに `PREPARE` / `EVADING`（近接退避）は `Spec-transit.md` §1.2
> 「対象に近づいたとき: **停止する**」と食い違うので**捨てる**。

| 流用するもの | 出どころ |
| --- | --- |
| `to_absolute` / `to_relative` / `update_trail` / `get_trail_goal` / `pure_pursuit_control` | `follow_planner_core.py`（幾何のみ。`mapless_follow_core.py` が既に import している） |
| `next_mapless_state` / `should_stop_for_lost` / `is_path_blocked` / `mapless_target_speed` / `rate_limit` | `mapless_follow_core.py` |
| **捨てるもの** | `FollowPlannerCore` 全体（`PREPARE` / `EVADING` / `find_nearest_open_direction` / `compute_evade_goal`） |

**Nav2 を使わない理由**: `Spec-transit.md` §7 は追従走行の「事前に必要なもの: **なし**」と定めている。
場外 200 m でグローバルコストマップ（＝事前地図）を前提にはできない。

### 1.2 ノード

`th_planning/scripts/follow_runner.py`（コア: `th_planning/th_planning/follow_core.py`）。
**`th_transit` は作らない**（2026-12-15。`replay_runner`・`route_recorder` も `th_planning` にあり、流用元も同じパッケージ）。
`FOLLOW` は `WP-TRANSIT-03`、`TEACH_FOLLOW` は `WP-TRANSIT-04`（§3.8）。`PREP` は §0.0 のまま後続で足す。

| 項目 | 内容 |
| --- | --- |
| sub | `/system/state` / `/person/targets` / `/scan_filtered` / `/odometry/filtered`（途絶時は `/odom`。`odom_source.py`） |
| pub | `/cmd_vel_behavior` / `/system/event` / **`/follow/trail`・`/follow/path`**（2026-12-18。§1.4.2） / **`/follow/hold`**（D147・D148。§1.4.2） |
| 走る状態 | `CONFIRM`（旋回のみ）／ `RUN`。ほかの状態では 0 まで減速してから黙る（`replay_runner` と同じ） |
| レート | 20 Hz |

### 1.3 状態別の出力

| 状態 | 出力 |
| --- | --- |
| `SELECT` | 何も出さない |
| **`CONFIRM`** | **角速度のみ。**対象方向へ超信地旋回して向き続ける。`linear.x = 0`（`Spec-transit.md` §1.1 手順 3〜4「移動はしない」） |
| `RUN` | 軌跡追従。`pure_pursuit_control` で (v, ω) |
| `PAUSE` | 何も出さない |

### 1.4 追従アルゴリズム（2026-12-15 改定）

**`get_trail_goal()` は使わない。**「対象から一定距離だけ遡った点」を狙うので、対象との距離が
その値より開くと角をショートカットする（spec §1 に反する）。**機体側の進み具合から**目標点を取る。

**2026-12-18 改定**（spec Spec-transit §0.3・§1.2）: 停止・減速の距離を機体の前面基準にし（4・6）、
人の位置の時刻を観測時刻に直し（1。§1.4.1）、進む方向の扇の判定を「帯の中で避ける」に置き換えた（5。§1.4.3）。

```
1. 選択中の候補の位置を、検出の時刻（header.stamp ＝ LiDAR の観測時刻。§1.4.1）の odom 姿勢で絶対座標へ直す
2. 軌跡（odom 座標）に足す。RUN に入った時点で軌跡を「機体位置 → 対象位置」から始め直す
   （CONFIRM で左右に動いた分はなぞらない）。PAUSE の間は足し続ける
3. 機体が通り過ぎた点まで添字を進め、そこから先読み距離だけ先の点を目標にする
4. 残り = min(対象との直線距離, 軌跡に沿った残り)（中心どうし）
   停止距離 d_stop = body_half_length_m + follow_stop_from_front_m（1.275 m）
   減速開始 d_slow = body_half_length_m + follow_slow_from_front_m（1.775 m）
     残り < d_stop                          → 停止（退避しない）
     残り ≥ d_stop + follow_resume_band_m   → 再開。近づいて止まったあとは軌跡を始め直す
     残り < d_stop + 帯 で、進もうとしても 1 秒動けない → 近づいて止まったとみなす
       （obstacle_limiter は対象の脚も障害物として数え、停止距離の少し手前で先に止める。
         みなさないと帯が効かず、人が少し動くだけで動き出す。2026-12-15 に sim で確認）
5. 帯の中で避ける（§1.4.3）。通れる道が無ければ停止
6. 速度 = min(巡航速度, √(2・a・(残り − d_stop)))×max(0, cos(方位差))
   a = 巡航速度² / (2・(d_slow − d_stop))。d_slow でちょうど巡航から減速が始まる
   （巡航 0.45・差 0.5 m なら a ≈ 0.20 m/s²。follow_decel_mps2 は廃止）
```

`d_stop` は registry の導出値 `follow_stop_distance_m`（制動距離＋`person_margin_m`）を**下限**として使う。
`d_stop < follow_stop_distance_m` なら registry の検査で落とす（A2c）。`person_margin_m`・`clear_distance_m` は変えない
（退避待ちは追従と別。spec の「追従専用」）。

### 1.4.1 人の位置の時刻（2026-12-18）

| 段 | 直すこと |
| --- | --- |
| `multiple_sensor_person_tracker` | 候補一覧（`PersonCandidates`）と `FollowingPosition` の `header.stamp` を、処理した時刻（`now()`）ではなく**DR-SPAAM の検出の stamp（＝スキャンの stamp）**にする。DR-SPAAM が stamp を持たない（0）ときは使ったスキャンの stamp。自己運動補償の odom 姿勢も最新ではなくその stamp の TF で引く（取れなければ最新に落とす） |
| `person_tracker_bridge` | `/person/targets` の stamp は上の stamp をそのまま渡す（今どおり） |
| `follow_runner` | 今どおり stamp の時刻の姿勢で補間する。**stamp が odom の履歴より新しいか 3 秒より古いときは警告を出す**（時刻のずれ・chrony の不調を実機で気づけるように。点は今どおり端の姿勢で置く） |

候補の位置は base_link 基準のまま（laser→base_link は固定なので時刻に依らない）。

### 1.4.2 経路の発行（2026-12-18）

| トピック | 型 | フレーム | 中身 | 周期 |
| --- | --- | --- | --- | --- |
| `/follow/trail` | `nav_msgs/Path` | `odom` | 人の通った軌跡のうち、機体の添字から先（解析・rosbag 用） | 5 Hz。RUN・PAUSE・CONFIRM の間だけ。軌跡を捨てたら空の Path を 1 回 |
| `/follow/path` | `nav_msgs/Path` | `base_link` | **機体がたどる経路**（帯の中でずらしたときはずらした道）を、いまの姿勢で機体基準に直したもの。レーダーの描画用 | 同上 |

QoS は reliable・depth 1。画面は `/follow/path` だけを描く（odom 姿勢との合成を画面でしない）。

**止まった理由と止めている物の点**（D147・D148。走り方・止まり方は変えない）:

| トピック | 型 | 中身 | 周期 |
| --- | --- | --- | --- |
| `/follow/hold` | `FollowHold` | `reason` は `""`／`obstacle`（`obstacle_hold` を含む）／`person_close`。`no_scan`・`no_pose`・`no_target`・記録待ち（`record_waiting`）は `""`。`points` は `obstacle` のときだけ、いまの横ずれの道に当たった点（`base_link`。対象の脚は除く。近い順に 64 点まで）。塞がりが解けて待つ間は空 | `CONFIRM`／`RUN` の役の間 5 Hz。理由が変わったら待たずに出す。役から外れたら（`PAUSE`・モード変更など）`""` を 1 回出して黙る |

点は、全候補が塞がれたと決めた周期に、同じ判定（`_path_blocked`）をいまの横ずれでもう一度だけ呼んで集める。
塞がれていない周期の計算は変わらない。QoS は reliable・depth 1（latched にしない）。画面は受信が途絶えたら理由を捨てる。

### 1.4.3 帯の中で避ける（2026-12-18。spec Spec-transit §0.3）

```
帯の半幅の余裕 m = follow_band_margin_m（0.1）     → 中心の横ずれ d ∈ [−m, +m]
空ける距離 c    = follow_avoid_clearance_m（0.05）
判定する長さ L  = obstacle_stop_distance_m（v_max 軸。いまの扇の判定距離と同じ）

毎周期、機体の射影位置から軌跡に沿って L の区間について:
  候補 d を 0, 現在の d, それ以外を |d| の小さい順（follow_band_step_m 刻み）で試す
  道 = 区間の各点を、その点の進む向きの左へ d だけずらした点列
  道の上に follow_band_step_m おきに機体の形（body_length_m × body_width_m の長方形。
  向きは道の接線）を置き、各長方形を c だけ外へ広げた中に LiDAR の点が 1 つでもあれば不可
  （追従対象の脚＝対象の位置から person_exclude_tolerance_m 以内の点は数えない。点は obstacle_min_points
   以上で「あり」とする規則を残す）
  最初に可になった d を採る。どれも不可 → 停止（reason "obstacle"）。塞がり解消後の unblocked_hold_ms は今どおり
採った d は先読み目標にも掛ける（目標点も左へ d ずらす）。d=0 が可になれば 0 へ戻す
```

- **帯の外へは出ない**（|d| ≤ m を超える候補を作らない）。遠回り・引き返し・別の道の探索はしない。
- その場旋回のときの角の掃く範囲（半径 0.39 m）は今回は見ない（2026-12-18 の依頼外。spec に無い）。
- 下流の `obstacle_limiter`（真正面 ±0.5 rad・床距離）は今どおり。帯の中で避けても、リミッタが止めるならそれが勝つ。
- 教示（追従）の記録は route_recorder が機体の姿勢で取るので、ずらした分も記録に残る（spec のとおり）。教示再生（`replay_runner`）は対象外。

**フェイルセーフ**: TF が未確立、または `/scan_filtered` を一度も受信していない場合は**停止する**
（`mapless_follow_core.py:128-133` と同じ。他に障害物安全層が無かった名残ではなく、二重化として維持）。

### 1.5 ロストの扱い

| 経過 | 挙動 |
| --- | --- |
| `< tracker_lost_grace_ms` | **停止しない。**最後の位置へ向かって軌跡追従を続ける |
| `≥ tracker_lost_grace_ms` | 停止し、`evt.target_lost` を出す → `SELECT` へ（選択解除・案内 W-3） |

**猶予の判定は `person_tracker_bridge` の 1 か所で行う**（`is_lost` は猶予を過ぎてから立つ。現在の既定 1500 ms。
検出が約 2 Hz で、歩行中に一瞬抜けるため。spec の暫定 500 ms との差は実測 `R-85` で詰める）。`follow_runner` は
`is_lost` で直ちに止まる。検出データそのものが途絶したときは `follow_runner` が止めて `evt.target_lost` を出す。
保険として、confirm / run / pause の間に `is_lost=True` が `follow_target_stale_ms` を超えて続き、その状態に留まっていれば
`follow_runner` が `evt.target_lost` を 1 回だけ出す（bridge の evt を取りこぼしても選び直しへ移れるようにする）。

**捜索旋回（`person_predictor` の `SEARCHING`）は作らない。**
`Spec-transit.md` §1.2 は「選択を解除して停止し、案内ウィンドウを出す」であり、
自分で探し回るとは書いていない。`/cmd_vel_retreat` を廃止したのと同じ理由。

### 1.6 対象選択

| 契機 | 実装 |
| --- | --- |
| 試験員がレーダー・地図の候補をタップ | `ui.select_target {index, x, y}` → `effect: set_target` → `person_tracker_bridge` が、受け取った時点の候補のうち押した位置の人（`match_tol_m` 以内に 1 人だけ）をコア（§1.6.1）の対象にする。決められない・候補が `follow_target_stale_ms` より古いときは呼ばない（[Spec-modes.md](../spec/Spec-modes.md) §9.1） |
| 候補が 1 人だけの状態が `auto_select_hold_s` 続く | `person_tracker_bridge` が計測し `evt.auto_selected` |

**`require_explicit_target_selection: true` は維持する**（`leg_tracker_param.yaml`）。
机・椅子の脚へ乗り移る誤追跡（2026-07-11 実機で確認）の再発防止。

### 1.6.1 対象の引き継ぎ（2026-12-26。spec Spec-transit §1.2「別の物に乗り移らない」）

12/17・12/23 の実機のログで、対象までの距離が 2 m/s を超えて飛んだ回数が 24 回あり、うち 14 回は検出が抜けた直後だった。
`multiple_sensor_person_tracker` は、直前の位置から半径 1.10 m（抜けている間は毎秒 0.5 m ずつ広がる）で一番近い候補を
対象にするだけで、ほかの候補を覚えていないため。**対象の決定を `person_tracker_bridge` に移し、vendored の追跡器は候補の供給元としてだけ使う。**

| 段 | すること |
| --- | --- |
| 純コア `th_perception/scripts/target_tracker_core.py` | 候補すべてを odom 座標で追い、1 候補を 1 つの跡にだけ割り当てる。対象も跡の 1 つ。決められないときは対象を「見えていない」にする |
| `person_tracker_bridge` | 候補が届くたびに、その stamp の `odom` ← 候補の frame の TF で odom に直してコアへ渡す。TF が無い周期は対象を「見えていない」とする。対象の番号・見失いはコアの結果で決める（`FollowingPosition`・`stop_following` は使わない） |
| 猶予 | 今どおり `tracker_lost_grace_ms`。過ぎたら `is_lost` と `evt.target_lost`（追従では状態機械が `clear_selection` で対象を外し、選び直すまで対象にしない） |
| 忘れる | 最後に見えてから 5 秒でコアの対象を外す（`clear_selection` の無い試験準備などで、離れたあとに来た別の人を同じ人とみなさない） |

### 1.7 KPI

ロスト回数/100 m ／ ロスト→復帰時間 ／ **誤追従（別人・別物）回数** ／ 追従距離のばらつき。
`params_digest` を必ず記録に埋める（[DetailedDesign-params.md](DetailedDesign-params.md) §5.1）。

---

## 2. 手動走行（`MANUAL`）

### 2.1 挙動ノードを作らない

**WebUI が `/cmd_vel_manual_raw` へ publish し、`jog_gate` が `/cmd_vel_manual` へ通す。**
`th_transit` に `MANUAL` 用のノードは無い。

| 責務 | 担当 |
| --- | --- |
| 速度指令 | WebUI（`/cmd_vel_manual_raw`、10 Hz）→ `jog_gate` → `/cmd_vel_manual` |
| モード・状態によるゲート | **`jog_gate`**（[safety](DetailedDesign-safety.md) §3.4.1）。通さないときは**沈黙する** |
| 速度上限 | **`obstacle_limiter`**（ブラウザ側のスケーリングは利便性であって権威ではない） |
| 障害物（警告のみ／自動ブレーキ） | `obstacle_limiter`（`source_class = MANUAL`） |
| 状態（`RUN` ⇄ `PAUSE`） | `th_state`（`T-MANUAL-01/02`） |

> **現行の危うい事実**: 速度プリセットのスケーリングは `App.jsx:136 stickToCmd` で行われており、
> **上限がブラウザにしか無い。**新設計では上限の権威をリミッタへ移す。

### 2.2 スティックは走行操作であってジョグ介入ではない

`F-31`。`MANUAL` / `TEACH_MANUAL` は `C-01`（ジョグで `PAUSE` に落ちる）の**除外**。
触れると `PAUSE → RUN` に入る。

`ui.jog.hold` は**リースなので送り続ける**（`F-29`）。
途絶で `sys.jog_lease_expired` → `PAUSE`。**手を離す操作が届かなくても止まる。**

### 2.3 復帰

異常解決後は**「確認」1 択 → `PAUSE`**（`attributes.yaml` の `resume: ack_only`）。
手動操作は人が改めて始めるものなので、自動再開の対象にしない。

---

## 3. 教示（`TEACH_FOLLOW` / `TEACH_MANUAL`）

### 3.1 走行部分は追従走行・手動走行と完全に同じ

`U-5` / `Spec-transit.md` §0.5。**教示は「走らせ方」を変えない。**

| モード | 走行を担当するもの | 記録を担当するもの |
| --- | --- | --- |
| `TEACH_FOLLOW` | `follow_runner`（`MY_MODE` に `TEACH_FOLLOW` も含める） | `route_recorder` |
| `TEACH_MANUAL` | WebUI の `/cmd_vel_manual` | `route_recorder` |

**担当範囲は §0.0 が唯一の定義。**ここで書き直さない。

### 3.2 `route_recorder`（`th_route`）

| 項目 | 内容 |
| --- | --- |
| sub | `/system/state` / `/odometry/filtered` / `/map` / `/esp32/imu_data` |
| pub | `/route/status` / `/system/event` |
| 記録する状態 | `REC`。教示（手動）は `REC` を抜けてから止まりきるまでも（下の表）。それ以外の `PAUSE` 中は記録しない |
| 記録するもの | §3.3 |

**教示（手動）の始まりと終わり**（`SM-3.1.2-012`・`-015`・`-165`。D162。教示（追従）には働かない）

| 項目 | 内容 |
| --- | --- |
| 用意 | `start_record`（`prep_seq` つき）で地図の作り直しを待って記録を開き、`evt.record_ready` を出す（倒すまで 2 Hz で出し直す）。待つ間は `points=0`。待つ間に破棄されたら開かない |
| 始点 | 最初の `resume_record` の時点の姿勢（それまでに手で押した分は入れない） |
| 止まりきるまで | `TEACH_MANUAL` の `REC` から `PAUSE`・`SAVING`・`FINISH` へ抜けたら点を足し続ける。`/odom` の速度（車輪の実測）が `teach_stop_linear_mps`・`teach_stop_angular_rps` 未満のまま `teach_stop_settle_ms` 続くか、`teach_stop_tail_max_ms` で終える。`REC` に戻ればそのまま記録を続ける。非常停止・手押しへ抜けた分は足さない（今までどおり） |
| 終端 | 区間の終わりに、最後の点から `sample_min_dist_m` の半分以上離れていれば止まった所を足す |
| 保存 | 区間が終わってから書き出す（倒したまま「保存」でも、止まるまでの分が入る） |
| 経過時間 | `REC` の間だけ（止まりきるまでの区間は数えない） |

### 3.3 記録される 3 つ

| 種類 | 情報源 | 保存形式 |
| --- | --- | --- |
| 地図 | LiDAR（slam_toolbox） | `map.pgm` / `map.yaml` / `map.posegraph` |
| 経路 | **EKF 出力 `/odometry/filtered`** | `path.csv`（`t, x, y, yaw`。`route_sample_interval_m` ごと） |
| 走行開始時の向き | IMU 融合後のヨー（`REC` に最初に入った瞬間） | `route.yaml` の `start_yaw` |

**生のエンコーダ odom ではなく EKF 出力を使う。**
`ekf_filter_node` がジャイロの `vyaw` を融合しており、クローラのスリップによるヨードリフトが抑えられている。

### 3.4 保存（`ui.save` → `finalize_route`）

```
routes/<route_id>/
├── current/     ← 今回の記録
└── previous/    ← 直前の版（1 世代）
```

| 規則 | 内容 |
| --- | --- |
| 既存経路の再設定 | **上書きしない。**`current` を `previous` へ移し、新しい記録を `current` にする（`F-04`） |
| 世代 | **新版＋旧版 1 世代のみ。**`previous` が既にあれば捨てる |
| 保存の瞬間 | **ここで初めて終点が確定する**（`F-03`） |
| メタ | `RouteInfo`（長さ・点数・`start_yaw`・記録日時・**`params_digest`**） |
| エクスポート／インポート | `/route/export` `/route/import`。ディレクトリを tar で固めるだけ |

### 3.5 保存後も記録を続けられる（`F-32`）

`T-TEACH-05`（`SAVED` → `REC`）。続けて「保存」すると**さらに新版**になる
（`current` → `previous`、新しいものが `current`）。**旧版は 1 世代しか残らない**ので、
2 回続けて保存すると最初の版は消える。**UI に「旧版は 1 世代のみ」と出す。**

`TEACH_FOLLOW` は「走行」ボタン、`TEACH_MANUAL` は**スティック操作**で `REC` に戻る（`F-38`）。
S-13 の操作カードに「走行」は無い。

### 3.5.1 経路の一覧・地図の絵（`route_recorder`。D157）

| 口 | 中身 |
| --- | --- |
| `/route/catalog` | `RouteInfo.preview_x/y`＝形の絵（最大 40 点）。`has_picture`＝地図の画像の有無（配るたびに見る）。JSON は**変わったファイルだけ**読み直す（更新時刻・大きさ・inode） |
| `/route/preview`（サービス） | 選んだ 1 件の経路（最大 400 点）と地図の絵（`<id>.pgm`/`.yaml` から最大 600 px の PNG。`map_picture_core`）。ファイルを読むだけ。地図が無い・`map` フレームでない経路は `png` が空。専用の callback group で動かし、記録を止めない |

### 3.5.2 削除と元に戻す（D158。`route_trash_core`）

| 項目 | 内容 |
| --- | --- |
| 削除（`/route/delete`） | `<id>` の `.json .pgm .yaml .posegraph .data` を `routes_dir/.trash/<番号>/` へ移す。**`.prev`・`.wip` は動かさない。**番号は大きいほど新しい。途中で失敗したら戻す。`success` は「一覧から消えた」 |
| 台帳 | フォルダの中の `_manifest.trash`（id・ファイル名・`moving`／`done`／`restoring`／`purging`） |
| 戻す（`/route/restore`） | いちばん新しく消した 1 件。`id` が違えば断る。同じ名前のファイルが 1 つでもあれば上書きせず断る。使用中（記録中など）も断る |
| 戻せるもの（`/route/trash`） | `done` のものを新しい順に（`RouteList`・transient_local） |
| 完全に消す | 教示再生の間（`mode == REPLAY`、または `ESTOP`・`CARRY` で `prev_mode == REPLAY`）にいたあと、そこから出た状態を見た時点 |
| 起動時 | `done`・`purging` は消し切る。`moving`・`restoring`（途中で落ちた）は一覧へ戻す |
| 触らない物 | 台帳の無い・読めないフォルダ、シンボリックリンク、台帳に無いファイル |

### 3.6 対象の取り違え防止（`DF-D-6`）

`TEACH_FOLLOW` は「向く」を通らなくても記録を始められるが、**対象が選ばれるまで記録を始めない**
（`T-TEACH-01F` の条件）。S-12 は入口のカードと一緒にレーダーで対象を出す。

### 3.7 記録の連続性が切れたら

`evt.record_broken` → `IDLE`（`T-TEACH-06`）。
**未保存の記録は破棄せず、保存可否を問う**（`Spec-modes.md` §5・§6.1 の例外）。

切れたと判定する条件:

| 条件 | 理由 |
| --- | --- |
| `/odometry/filtered` が `route_gap_timeout_ms` 以上途絶 | 経路に穴があく |
| slam_toolbox が死んだ（`LOCALIZATION_LOST`） | 地図と経路の対応が取れない |
| odom が不連続（`route_jump_m` を超える飛び） | 位置推定が破綻した |

### 3.8 `follow_runner` の教示での動き（`WP-TRANSIT-04`・2026-12-15）

状態を役割へ写し、純コア（`follow_core`）には `FOLLOW` と同じ `CONFIRM`／`RUN` を渡す。

| `TEACH_FOLLOW` の状態 | 役割 | 出力 | 軌跡 |
| --- | --- | --- | --- |
| `CONFIRM` | 確認 | 角速度のみ | 使わない |
| `REC` | 走行 | 軌跡追従。**記録の確認が取れない間は 0** | 記録が無いところから入ったら「機体→対象」で始める。途中からなら続きから |
| `PAUSE` | 一時停止 | 出さない | 対象の点を足し続ける |
| `CONFIRM_PAUSE` | 確認 | 角速度のみ | `PAUSE` と同じく足し続け、捨てない |
| ほか（`ROUTE_SEL`・`FINISH`・`SAVING*`・`SAVED`） | — | 出さない | `FINISH` は保つ（「やめる」で `PAUSE` へ戻る）。ほかは捨てる |

- **記録の確認**: `/route/status` が `follow_record_stale_ms` 以内に届き、`points ≥ 1` のときだけ `REC` で走る。
  `REC` に入るたびに取り直す（前の記録の点数では走り出さない）。
- **選び直し**: 対象の選択が変わった（`/system/effect` の `set_target`／`clear_selection`）ら軌跡を捨て、次の `REC` は
  「機体→対象」で始め直す。前の人の跡と新しい人の位置をつないでたどらない。
  途絶の待ち時間（`follow_target_stale_ms`）もこの時点から数え直す。`PAUSE` に入った時刻のまま数えると、選び直した人の
  検出が届く前に途絶とみなし、その選択を外してしまう。
- **見失い**: `REC`・`PAUSE`・`CONFIRM`・`CONFIRM_PAUSE` で `evt.target_lost`（出す条件は §1.5 と同じ）。
  **走る状態（`REC`・`CONFIRM`・`CONFIRM_PAUSE`）に入り直すたびに判定し直す**。見失ったまま `REC` に入れられても
  止まったまま「記録中」に見え続けないようにするため（`FOLLOW` は `PAUSE` でも `SELECT` へ出るので起きない）。

---

## 4. 教示再生走行（`REPLAY`）

### 4.1 Nav2 を使わない

**明示する。**書かないと Nav2 に手が伸びる。

| 根拠 | |
| --- | --- |
| `Spec-transit.md` §4.2 | 「障害物は**停止する。自動回避はしない**」 |
| 同 §0.3 | 「走行開始時に決定した経路を逸脱しない」 |

Nav2 のコントローラは局所回避を行う設計なので、この 2 つと噛み合わない。
記録経路の追従は **`pure_pursuit_control()`**（`follow_planner_core.py:220-245`）で足りる。

### 4.2 ノード

`th_route/scripts/replay_runner.py`（コア: `th_route/th_route/replay_core.py`）

| 項目 | 内容 |
| --- | --- |
| sub | `/system/state` / `/scan_filtered` / TF `map→base_link` / `/map_session/status` |
| pub | `/cmd_vel_behavior` / `/system/event` / `/route/status` |
| `ACTIVE_STATES` | `{"RUN"}` |

`/map_session/status.route_map_lost` が真の間は、`RUN` でも速度を出さない（SM-3.1.2-166。再開の拒否は `state_manager`。[onsite](DetailedDesign-onsite.md) §3.7.3.0b）。

### 4.3 状態ごとの中身

| 状態 | 中身 |
| --- | --- |
| `ROUTE_SEL` | 経路と順／逆を選ぶ。**角度の指定は不要** |
| `LOCALIZE` | `map_session` を `LOCALIZING` で開く → 初期姿勢推定。確度が低ければ**探索範囲を広げる** → `ui.localize_global` で完全グローバル |
| `READY` | 地図・経路・現在位置を表示。試験員が確かめる |
| `RUN` | ① `start_yaw` まで**超信地旋回** → ② 経路を Pure Pursuit で追従 |
| `PAUSE` | 停止。**経路上の進捗インデックスを保持**（続きから再開） |
| `SAVED` | 地図の書き足しを確定（`map_update` が ON のときだけ） |

### 4.4 向き（始点へ／終点へ）

**独立した方式ではなくこの画面の選択肢**（`C-03`）。実装は「始点へ」なら `path.csv` を逆順に読み、
各点の向きを + π する。
**向きは機体のいる側から選ぶ**（D130。Spec-transit §4.3）: 経路を開くと両端のまわりを別々に探し、
合った端から決める（`replay_direction_core.py`）。人が変えるのは `set_replay_direction`（位置は探し直さない）、
端の取り違えを直すのは `relocalize_direction`（[DetailedDesign-state.md](DetailedDesign-state.md) `T-REPLAY-15`・`-16`）。
着いたら反対向きを選んでおき、「再生」まで動かない。
**KPI では順・逆を分けて計測する。**

### 4.5 終端に達したとき（`F-36`）

`evt.arrived` → **`PAUSE` ＋案内 W-3**。自動で「終了」はしない。
`Spec-transit.md` §0.2 の「自動停止はライン誘導走行のみ」とは矛盾しない
（**辿るべき経路データが尽きただけ**で、到着を判定したわけではない）。

**終端の判定は「最後の点に近い」かつ「残りの道のり（進んだ添字から最後の点まで）が短い」**（2026-12-19 #83）。
最後の点の近さだけで見ると、始点と終点が近い経路では始点で終端になる。
**経路が後ろへ折り返す所**（進む先の点がすべて機体の後ろにある）では、並進 0 でその場で回り、
向きが揃ってから追従に戻る（Spec-transit §4.2「折り返し」）。

### 4.6 地図の更新（`F-05`）

| 項目 | 内容 |
| --- | --- |
| 対象 | **自己位置推定に使う地図への書き足し**（経路そのものではない） |
| 既定 | OFF。ON の間だけ slam_toolbox をマッピングモードにする |
| 保存 | 既定では保存しない。`ui.save` か「終了」時に問う |
| 途中保存 | **できる。**保存後も「走行」で経路の続きから再開できる（`F-32` ／ `T-REPLAY-08`→`ui.run`） |

### 4.7 未解決（`CL-T-4` / `O-c4`）

**走行中のドリフト補正手段が無い。**`LOCALIZE` は開始時の位置合わせであって走行中の補正ではない。
ホイールオドメトリ＋ジャイロの EKF で 200 m を再生すると流れる。

| 対処 | 内容 |
| --- | --- |
| 実装 | **しない**（この段階では）。1 経路の長さの上限を実測で決める |
| 計測 | `replay_drift_m_per_100m`（`class: c`）。終点位置誤差を順・逆それぞれで測る |
| 表示 | `RUN` 中、経路からの横方向偏差を画面に出す。試験員が発散に気づけるように |

**地図があるなら scan matching で補正できるのでは、という案は保留する。**
`map_session` が `LOCALIZING` で `map→odom` を出し続けているので技術的には可能だが、
「走行開始時に決定した経路を逸脱しない」との関係を先に詰める必要がある
（[DetailedDesign-open.md](DetailedDesign-open.md) へ申し送り）。

**全域ローカライズ・経路途中からの復帰（台帳 W-01）の設計は
[DetailedDesign-transit-localize.md](DetailedDesign-transit-localize.md) に分けた。**
根拠は [DetailedDesign-transit-localize-options.md](DetailedDesign-transit-localize-options.md)。

---

## 5. 地図セッション（`REPLAY` / `PREP` 共通）

**`th_route/scripts/map_session.py`。**現行 `th_config_manager/scripts/slam_control.py`（489 行）を土台にする。

### 5.1 既存の流儀をそのまま使う

| 既存の判断 | 評価 |
| --- | --- |
| 「地図作成停止」＝ `set_localization_mode(true)`。**自己位置推定は続く** | **正しい。**`pause_new_measurements` は `map→odom` を凍結させる実害があり 2026-08-07 に廃止済み |
| respawn によるクラッシュ復帰＋モード再適用 | **正しい。**そのまま維持 |
| `deserialize_map` は localization モード中に黙って何もせず success を返す | **既知の落とし穴。**§5.3 で回避する |

`PREP` の `MAPPING` ⇄ `EDIT` ⇄ `RETURN` は、この toggle をそのまま状態機械にぶら下げるだけで成立する
（手順 9 の `RETURN` が「作りかけの地図で自己位置推定して戻る」＝ localization モードそのもの）。
`PREP` は `PAUSE` を持たない（2026-09-10 WS-9AA。`Spec-modes.md` §3.0-②）。

### 5.2 スロットを 2 つ持つ

**同時には 1 つしか開けない。**2 つの地図は同じ `map` フレームに同時に存在できない。

| スロット | 実体 | 使うモード |
| --- | --- | --- |
| `VENUE` | `/root/th_data/venue/` | `PREP` / `PANEL_NAV` / `AT_PANEL` / `SUMMON` / `HOME_NAV` |
| `ROUTE` | `/root/th_data/routes/<id>/current/` | `TEACH_*` / `REPLAY` |

**同時には要らない。**この 2 群は排他的モードであり、間に必ず `IDLE` が入る（`Spec-modes.md` §4.2）。

> **現行の制約**: `slam_control.py:358-360` の `_map_basename()` が `~/th_maps/th_map` に
> **ハードコードされている。**地図は 1 枚しか持てない。**引数化は必須。**

### 5.3 切替は `deserialize` ではなく再起動で行う

```
/map_session/open(slot, session_id, mode)
  → slam_toolbox に SIGTERM → respawn で起動 → 指定のスロットを読む
```

`_cb_discard_map`（`slam_control.py:397-433`）の仕組みがそのまま使える。

| 理由 | |
| --- | --- |
| `deserialize_map` は localization モード中に**黙って何もしない**（2026-08-07 に実害） |
| **空に近いグラフの読み込みで SIGSEGV**（`slam_control.py:46-50`） |
| 数秒かかるが、`REPLAY/LOCALIZE` も `PREP/MAPPING` も待ち状態を持つので運用上吸収できる |

### 5.4 自己位置喪失をフォルトにする（`DEBT-5`）

`map→odom` の更新途絶と slam_toolbox プロセスの死を検出し、
**重大フォルト `LOCALIZATION_LOST`** として `/safety/fault` に出す
（[DetailedDesign-safety.md](DetailedDesign-safety.md) §5.3）。
現行はログと String を出すだけで、**凍結しても機体は走り続ける。**

---

## 6. ライン誘導走行（`LINE`）— **内部設計は後回し**

### 6.1 いま確定させること

| 項目 | 確定 |
| --- | --- |
| ノード | `th_transit/scripts/line_runner.py`（コア `line_core.py`） |
| sub | `/system/state` / `/camera/line` / `/scan_filtered` / `/linemap` |
| pub | `/cmd_vel_behavior` / `/system/event` / `/line/status` |
| `ACTIVE_STATES` | `{"RUN"}` |
| 出す `evt` | `evt.setup_done` / `evt.arrived` / `evt.line_lost` |
| 遷移 | `T-LINE-01`〜`06`（[DetailedDesign-state.md](DetailedDesign-state.md) §4.2）。**確定済み** |
| 画面 | S-15。**確定済み**（[DetailedDesign-webui.md](DetailedDesign-webui.md)） |
| データ | `/root/th_data/linemap/`（ノードとエッジ） |
| 初期姿勢の指定 | **盤登録の 2 点指示と同じ幾何。共通部品を使う**（`T-r18`） |
| 終点判定 | **7 方式で唯一の自動停止**（`F-02`） |
| 障害物 | 停止（自律系） |

### 6.2 後回しにするもの

| 項目 | 状態 |
| --- | --- |
| カメラの選定（前方 1 台） | **未確定**（`Spec.md` §6.1 #8「要検討（詳細設計）」）。§6.3 |
| 区画線・分岐の認識アルゴリズム | 未着手 |
| ラインマップの編集画面 | **設計しない**（`O-d1`。原典が明示的に後回しを宣言） |
| ノード／エッジ探索 | 未着手 |

### 6.3 カメラの選定だけは先に要る

`LINE` の実装は後回しだが、**機材の手配はリードタイムがある。**

| 決めること | 制約 |
| --- | --- |
| 接続先 | **RaspberryPi4 は LiDAR と USB 帯域を共有する**（`Spec.md` §6.1 の注記）。カメラを USB で足すと `/scan` の帯域を食う |
| 候補 | ① Pi の CSI ポート（USB 帯域を食わない）／ ② PC 側に USB 接続（機体に PC を載せないので不可）／ ③ ESP32-CAM（独立） |
| **推奨** | **① CSI。**USB 帯域の競合を避けられる唯一の選択肢 |
| 検証 | LiDAR を回しながら同時に取得して `/scan` の受信間隔が悪化しないことを実測する |

**これは `WP-LINE-00`（機材選定）として段階に載せる。**実装本体より前に置く。

### 6.4 受け入れ条件（内部設計が入ったとき）

1. `T-LINE-01`〜`06` の全遷移に pytest がある
2. 線をロストしたら**停止し、案内 W-3 を出す。自動で探し回らない**（`T-r13`）
3. 目的地ノード到達で自動停止し、**「終了」はしない**
4. 初期姿勢の指定が S-20 の 2 点指示と**同じ部品**で行われている
5. 故障注入: 走行中にカメラを切る → 停止する

---

## 7. 電子リード走行（`LEASH`）— **内部設計は後回し**

### 7.1 いま確定させること

| 項目 | 確定 |
| --- | --- |
| ノード | `th_transit/scripts/leash_runner.py`（コア `leash_core.py`） |
| デバイス | **RaspberryPi4 に USB 接続する Arduino。**LiDAR と**ポートと帯域を共有する** |
| sub | `/system/state` / `/leash/raw`（張力の有無と向き） / `/scan_filtered` |
| pub | `/cmd_vel_behavior` / `/system/event` / `/leash/status` |
| `ACTIVE_STATES` | `{"RUN"}` — **`HOLD` では出さない**（張力なし＝停止） |
| 出す `evt` | `evt.leash_present` / `evt.leash_absent` / `evt.leash_taut` / `evt.leash_slack` |
| 遷移 | `T-LEASH-01`〜`07`。**確定済み** |
| 速度 | **一定（`v_leash`）。**張力の大きさでは変えない。加減速はゆっくり |
| 向き | リードの向きに追従 |
| 軌跡 | **なぞらない**（追従走行の「ショートカットしない」規定は電子リードには無い） |

### 7.2 `HOLD` と `PAUSE` を絶対に混ぜない（`F-27`）

| 状態 | 張力がかかったら |
| --- | --- |
| `HOLD` | **自動で `RUN` に戻る**（引かれている＝進みたい、の表明） |
| `PAUSE` | **発進しない。**再開は「走行開始」の押下による |

**混ぜると「停止」を押してリードを置いた瞬間に発進する。**目標 G1 の「意図しない挙動」そのもの。
画面には別々の文言を出す（`HOLD`＝「リードが張られていません」／ `PAUSE`＝「一時停止中（走行開始で再開）」）。

**意図して離したか落としたかは区別しない。**どちらも止まる。

### 7.3 後回しにするもの

リードデバイスの回路・ファームウェア・プロトコル・張力と向きの検出方式。

### 7.4 受け入れ条件（内部設計が入ったとき）

1. `T-LEASH-01`〜`07` の全遷移に pytest がある
2. **`PAUSE` 中に張力をかけても発進しない**（故障注入で確認）
3. デバイス未接続なら S-16 の「走行開始」が非活性になる
4. リードを離してから停止までの時間が `leash_stop_latency_ms` 以内
5. **LiDAR の受信間隔がリードデバイス接続前後で悪化しない**（USB 帯域の競合）

---

## 8. 方式の比較と KPI

`Spec-transit.md` §7 のとおり。**率ではなく回数で書く**（`C-08`）。

| 段階 | 場所 | n | 目的 |
| --- | --- | --- | --- |
| 社内試験（PoC 期） | 社内 | 1 方式あたり **10〜30** | **方式の比較と取捨選択はここでしかできない** |
| 実証実験（MVP） | 先方の教育用施設 | 1 方式あたり **1〜2** | 選び抜いた方式のデータ取得 |

**KPI 採番は UI 採番とずれる**（KPI では逆再生を分けて数えるので 8 になる。`C-03`）。
記録には**方式名を書き、番号を使わない。**

### 8.1 記録に必ず埋めるもの

`params_digest` ／ 方式名 ／ 順/逆 ／ 距離 ／ 介入回数 ／ 日時 ／ 実施者。
**`params_digest` が無いと、暫定値で取ったデータかどうかが後から分からない。**

---

## 9. 逆引き

| 仕様書 | ここでの反映 |
| --- | --- |
| `Spec-transit.md` §0.1（3 語） / `F-01` / `U-6` | §0.3 |
| §0.2（到着判定） / `F-02` / `F-36` | §4.5 |
| §0.3（障害物） / `C-11` / `U-2` | §0.2 |
| §0.4（手動 UI 常設） / `U-4` / `F-29` / `F-31` | §2.2 |
| §0.5（教示は＋タブ） / `U-5` | §3.1 |
| §0.6（前提条件） / `CL-T-2` / `F-25` | §0.4 |
| §1（追従走行） / `F-07` | §1 |
| §2（手動走行） | §2 |
| §3（教示） / `F-03` / `F-04` / `F-32` / `F-38` / `DF-D-6` | §3 |
| §4（教示再生） / `F-05` / `C-03` / `C-10` / `CL-T-4` | §4 |
| §5（ライン誘導） / `O-d1` / `T-r13` / `T-r18` | §6 |
| §6（電子リード） / `C-06` / `F-27` | §7 |
| §7（比較と KPI） / `C-08` | §8 |
| `Spec.md` §6.1 #8（カメラ要検討） | §6.3 |
