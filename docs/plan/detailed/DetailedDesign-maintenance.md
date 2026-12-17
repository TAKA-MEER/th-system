# 始業点検・校正・故障診断の実装

[DetailedDesign.md](DetailedDesign.md) の詳細。**「気づく」ための始業点検と、「直す」ための校正。**

```
始業点検（気づく） ──ズレを検知──> 校正（直す） ──> 始業点検（直ったか見る）
        ▲                                                              │
        └──────────────────────────────────────────────────────────────┘
```

**現状はどちらも独立した CLI スクリプト**（`th_calibration/` の 4 本）で、
手順書はコードのコメントにしかなく、実測値はターミナルへの手入力、
適用は補正値をコピーして別コマンドを叩く形になっている。
**これを一つの体験にまとめる**のがこのファイルの目的。

---

## 0. パッケージ構成

```
th_maintenance/
├── th_maintenance/calib_core.py       補正値の計算（純粋）
├── th_maintenance/check_core.py       点検の合否判定（純粋）
├── th_maintenance/calib_store.py      履歴 3 世代の永続化（純粋）
├── scripts/opcheck_runner.py          始業点検
└── scripts/calib_runner.py            校正ウィザード
```

**`th_calibration/` の 4 本は廃止する。**計算部分だけを `calib_core.py` へ純粋関数として抜き出す
（[DetailedDesign-reuse.md](DetailedDesign-reuse.md)）。

---

## 1. 共通の安全規則

| 規則 | 始業点検 | 校正 |
| --- | --- | --- |
| **開始できるモード** | `IDLE` / `MANUAL` のみ | **同じ制限を課す**（`Z-1` / `F-15`） |
| 非常停止・フォルト | 即座に反映され停止 | 同左 |
| 機体が動く項目 | **モーター・エンコーダ確認のみ** | **直進・旋回の 2 つ**（自律で動く） |
| 動かし方 | **押している間だけ動き、離せば止まる** | **自律で動く。**常に見える位置に中断ボタン |
| 中断後 | いつでもやり直せる | **補正値を確定せずに終われる** |
| 非常停止・フォルトで止まった後 | やり直す | **やり直す。途中再開はしない**（`K-r5` / `T-CAL-08`） |

**校正のほうが危険である。**始業点検は人がボタンを押している間だけ動くが、校正は自律で走る・回る。
原典は始業点検にだけモード制限を書いていたが、**書き漏れとみなして校正にも課す。**

モード制限は `mode_entry.yaml` で表現する（`IDLE` / `MANUAL` からのみ `OPCHECK` / `CALIB` へ）。
**ノード側でも `/system/state` を見て二重に確認する**（現行 `config_manager` の流儀。UI の見た目だけに頼らない）。

### 1.1 ジョグ介入は不可

`OPCHECK` / `CALIB` は `C-01` の除外（[DetailedDesign-state.md](DetailedDesign-state.md) §4.1）。
**手順そのものが動きを規定している**ので、途中で手動が割り込むと測定が壊れる。

### 1.2 速度

`v_check`（始業点検）／ `v_calib`（校正）。ゾーンは `NA` なので `v_max` は適用されない。
**これが `DetailedDesign-names.md` §4 でゾーンを 3 値にした理由である。**
真偽値のままだと `NA` が場外に潰れ、点検・校正に `v_max` が乗る。

---

## 2. 始業点検（`OPCHECK`）

### 2.1 4 項目

| # | `item` | 何を確認するか | 機体が動くか | NG の行き先 |
| --- | --- | --- | --- | --- |
| 1 | `ESTOP` | 物理非常停止ボタンの状態をシステムが把握しているか | 動かない | **故障診断** |
| 2 | `MOTOR` | 低速で指令どおり動くこと、エンコーダが回転を検出できること | **動く** | **故障診断** |
| 3 | `IMU` | データが届くこと、校正状態 | 動かない | **IMU 校正** |
| 4 | `LIDAR` | スキャンが正しい範囲・周期で届くこと、死角マスクが実機と合っていること | 動かない | **LiDAR 死角マスク校正** |

**選んだ瞬間にモニターが立ち上がる**（`T-OPC-01` の `effect: start_monitor`）。
別ツールの起動やトピック名の暗記を要らなくする。

### 2.2 項目 1: 物理非常停止ボタン

**`DEBT-1`（`ESTOP_BENCH_TEST_BYPASS`）の解除を証明する項目でもある**
（[DetailedDesign-safety.md](DetailedDesign-safety.md) §11.1）。

| 順 | 画面の案内 | 判定 |
| --- | --- | --- |
| 1 | 「非常停止ボタンを**押してください**」 | 押下を検出したら自動で OK |
| 2 | 「押されていることが画面に出ています。実物と一致していますか」 | 人が目視で答える（`/opcheck/answer`） |
| 3 | 「ボタンを**解除してください**」 | 解除を検出したら自動で OK |
| 4 | 「解除されたことが画面に出ています。一致していますか」 | 人が目視で答える |

**押す・離すの両方を試す。**片方だけでは配線の断線・短絡を区別できない。

**判定の確定は「両方を見てから」**（`opcheck_runner._update_estop_verdict`）。
押下だけ・未押下の中間状態では `evt.check_result` を出さず、解除を待つ。
押した瞬間に `NG(stuck_release)` で確定してはいけない（SG-B4）。
最終形は OK（両方検出・目視の「いいえ」無し）・`no_data`（3 秒途絶）・
`answer_mismatch`（「いいえ」回答あり）のいずれか。
**押したまま 30 秒（`_ESTOP_RELEASE_TIMEOUT_MS`）離さないと `NG(stuck_release)`**
で確定する。spec に時間の規定は無いため値は実装側の決定（1b-8 の報告参照）。
押下が一度も来ない側は時間で NG にしない（中断で抜ける）。

**この項目の実行中だけ、物理ボタン押下で `CARRY` に遷移させない**（`T-OPC-05`）。
押下のたびに手押しモードへ落ちると確認そのものが実行できない。この間も駆動は物理的に切れている。

**バイパスが有効だと構造的に通らない**（押下が `estopActive = false` に潰されるため 1 で止まる）。
よって「**項目 1 が OK ＝バイパス無効の証明**」として使える。

### 2.3 項目 2: モーター・エンコーダ

| 順 | 内容 |
| --- | --- |
| 1 | **前進・後退・右超信地旋回・左超信地旋回**の 4 方向ボタン。**押している間だけ `v_check` で動く** |
| 2 | 目視で動くことを確認しつつ、画面で**指令と実測の追従をリアルタイムに見る** |
| 3 | 離すと自動停止 |
| 4 | **符号・追従**が合っているかを自動で OK/NG |

左右輪それぞれ「指令 −0.10 m/s ／ 実測 −0.09 m/s ／ ✓」の形で並べる。
データ源は `/esp32/wheel_cmd_speed`（指令）と `/esp32/wheel_feedback`（実測）。
**既存の `WheelSpeedView.jsx` の時系列グラフをそのまま流用できる。**

**4 方向すべてで合ってはじめて OK**（brief-a13・SG-A13。`Spec-checks.md` §2.4 #2）。
`opcheck_runner` は方向別にサンプルを集計し、1 方向の解放ごとにその方向だけ判定する。
NG の方向があればその場で NG 確定（理由は `DIR:reason` 形で方向を含む）。
未実施の方向が残る間は `evt.check_result` を出さず、途中経過（済み方向）を
`CheckStatus.detail` の先頭 `done=...` に載せる（msg 不変）。
サンプル無しで `_MOTOR_TOO_BRIEF_MS`（500 ms）未満の押下は未実施扱い、
それ以上は `NG no_samples`（ESP32 側の死）。

`check_core.py`:

```python
def judge_motor(cmd_l, meas_l, cmd_r, meas_r, p) -> CheckVerdict:
    """符号の一致と追従率。Spec-checks.md §2.4-2"""
    for c, m, side in ((cmd_l, meas_l, "L"), (cmd_r, meas_r, "R")):
        if abs(c) < p.motor_deadband_mps:
            continue
        if c * m <= 0:
            return NG(f"sign_mismatch_{side}")          # 左右入れ替え／極性逆
        if abs(m) < abs(c) * p.motor_follow_min_ratio:
            return NG(f"no_follow_{side}")              # 片輪だけ追従しない
    return OK()
```

**速度指令の出し方**: `/cmd_vel_behavior` へ publish する（priority 20・`obstacle_limiter` を通る）。
> **`/cmd_vel_manual` を使ってはいけない。**現行 `linear_calib.py` はそちらを使っているが、
> 新設計では `/cmd_vel_manual` は **`jog_gate` の出力**であり、
> `jog_gate` は `OPCHECK` / `CALIB` 中は**通さない**（[safety](DetailedDesign-safety.md) §3.4.1）。
> 同じトピックに 2 つの publisher が乗り、モーター確認が構造的に動かない。
>
> **`calib_runner` の自律走行（`LINEAR` / `ROTATION`）も同じく `/cmd_vel_behavior`。**
> priority 20 でも非常停止とフォルトロックは確実に効く（ロックは 254/255）。

### 2.4 項目 3: IMU

| 順 | 内容 |
| --- | --- |
| 1 | 開くと IMU データの生死とジャイロ値がすぐ表示される |
| 2 | **静止状態でバイアスが小さいことを自動確認** |
| 3 | 校正状態（sys / gyro / accel / mag）をリアルタイム表示 |
| 4 | 未校正・劣化していれば **IMU 校正へ誘導** |

**「校正済みで今は正常」なのか「劣化していて校正が必要」なのかを画面が判断し、
後者のときだけ人に校正を促す。**毎回同じ案内をなぞらせない。

```python
def judge_imu(calib_status: int, gyro_bias_rad_s: float, alive: bool, p) -> CheckVerdict:
    sys_, gyro, accel, mag = unpack_calib(calib_status)   # 2 bit ずつ
    if not alive: return NG("no_data")
    if abs(gyro_bias_rad_s) > p.imu_bias_max_rad_s: return NG("bias_too_large")
    if min(sys_, gyro, accel, mag) < 3: return WARN("needs_calibration")
    return OK()
```

> **要注意**: `/esp32/imu_data` の `angular_velocity` は **rad/s** でなければならない。
> ファームが 2026-08-06 の dps→rad/s 修正前だと **57.3 倍**になる。
> `esp32_bridge` の `|wz| > 10 rad/s` 警告はこの検出のためにある。**始業点検でも同じ判定を入れる。**

### 2.5 項目 4: LiDAR

| 順 | 内容 |
| --- | --- |
| 1 | 生のスキャンをその場にライブ表示 |
| 2 | 死活・受信周期・全周の有効性を自動確認 |
| 3 | **死角マスクを重ねて表示**し、実機のアルミパイプの位置とズレていないか目視 |
| 4 | ズレを自動検知したら **LiDAR 死角校正へ直接誘導** |
| 5 | 既知距離の障害物との比較も、**カーソルを合わせるだけで数値が読み取れる** |

**ズレの自動検知**: 静止状態で `/scan` を平均し、**恒常的に近距離を返す角度帯**を推定して
`blind_angle_ranges` と比べる。差が `calib_blind_tolerance_deg` を超えたら NG。
角度は laser_link 基準・反時計回り正（registry の `blind_angle_ranges` と同じ）。
写り込みとみなす距離は `opcheck_blind_near_m`（既定 0.45 m。機体の外接円のすぐ外まで。2026-12-17 #30）。
`/scan` の添字 × 刻みで推定した帯は `angle_min` 起点の実角度へ直してから比べる
（`angle_min=-π` の実機では 180° ずれる。添字 0 で割れた帯は継ぎ目で 1 本に戻す）。

**LiDAR を確かめるときの案内（2026-12-17 #30）**: S-30 の LiDAR は、選んだときの手順と確かめている間に
「機体から 1 m 以上離れてください」を出す（始める前から終わるまで）。写り込みで NG（`blind_mismatch`）のときの理由は
「人や物が近いと NG になります。1 m 以上離れて、もう一度確かめてください。離れても NG なら校正してください」とし、
「校正へ」の誘導は残す。S-00 の自動判定でも同じ理由のときは同じ案内を出す。
校正（`calib_runner`）は 2 つの距離を使い分ける。**消える点を数える側**（`count_masked`）と、**消えたことを確かめる側**（`unmasked_inside`）は、
マスクと同じ `blind_max_range_m`（既定 0.7 m）。**写り込む帯を推定する側**（`persistent_near_ranges`・`estimate_blind_sectors`。選んだ範囲の外に帯が残っていないかの判定）は
従来どおり 0.6 m（`BLIND_NEAR_M`。柱の縁の偽の点まで拾うため）。

**`DEBT-2`（幅ゼロのマスク）はここで必ず NG になる。**
推定された角度帯（4 か所・幅あり）と設定（幅ゼロ）が食い違うため。

### 2.6 故障診断（S-31・`C-r6` / `Z-2` / `F-16`）

**非常停止ボタンとモーター・エンコーダの NG は校正では直らない。**
IMU と LiDAR には校正への導線があるが、この 2 つには受け皿が無かった。

| NG の内容 | 出すチェック手順 |
| --- | --- |
| 非常停止ボタンの状態が届かない | GPIO 配線・プルアップ・ボタン自体の導通 |
| 押しても状態が変わらない | 同上。**＋ `ESTOP_BENCH_TEST_BYPASS` が有効でないか**（`DEBT-1`） |
| 指令を出しても実測が 0 | モーター配線・ドライバ・電源 |
| 指令と実測の**符号が逆** | 左右の入れ替わり、エンコーダ極性 |
| 片輪だけ追従しない | その側の配線・エンコーダ |

**この画面は診断結果を示すだけで、修理そのものは人が行う。**
チェック手順は `th_maintenance/config/repair_hints.yaml` に持つ（コードに埋めない）。

### 2.7 いつやるか（`C-r5`）

| タイミング | 範囲 |
| --- | --- |
| 導入時 | **4 項目すべてを人が実施** |
| 毎回の起動時 | **自動で判定できる項目だけ自動実行**（データ受信・値の範囲・死角マスクのズレ・物理ボタンの状態） |
| 走行を伴う確認 | **自動実行しない。**人が始業点検画面から明示的に始める |

自動実行の結果は S-00（接続確認）に総合ステータスとして出す。
**NG でも運用には入れる（警告のみ）。**必須通信系統の不通だけは別扱い（`C-r4`）。

---

## 3. 校正（`CALIB`）

### 3.1 4 項目

| # | `item` | 何を補正するか | 適用 |
| --- | --- | --- | --- |
| 1 | `LINEAR` | 車輪半径（走行距離の誤差） | **§4（`O-d10` の解決）** |
| 2 | `ROTATION` | 実効車輪間距離（旋回角度の誤差） | 即時反映・永続化 |
| 3 | `IMU` | センサ内部オフセット | §5 |
| 4 | `BLIND` | LiDAR 死角マスクの角度範囲 | 即時反映・永続化 |

### 3.2 ウィザードの骨格

```
Step 1 案内 ──> Step 2 実行・実測 ──> Step 3 確認（プレビュー）──> Step 4 検証
   │                 │                      │                        │
   └─────────────────┴──────────────────────┴────────────────────────┘
                    どのステップからでも [ 中断 ]（補正値を確定せず終了）
```

**この骨格が完全に当てはまるのは `LINEAR` と `ROTATION` だけ**（`K-r4`）。

| 項目 | 骨格との差 | UI |
| --- | --- | --- |
| `LINEAR` / `ROTATION` | 完全に当てはまる | 4 ステップのウィザード |
| `IMU` | **実測値の入力もプレビューも無い。**センサ自身が校正する | **進捗バーのみ** |
| `BLIND` | 実測値の入力の代わりに**画面上でなぞって範囲を指定** | ライブスキャン上のドラッグ選択 |

### 3.3 項目ごとの流れ

| # | 流れ |
| --- | --- |
| **`LINEAR`** | 指定距離を `v_calib` で自律走行 → 実際に進んだ距離を画面へ入力 → 補正後の値をプレビュー → 適用 → **検証走行で再確認** |
| **`ROTATION`** | 指定角度を自律旋回 → 実際の回転角を（分度器で測って）入力 → プレビュー → 適用 → **検証旋回で再確認** |
| **`IMU`** | 案内に従って機体を**8 の字**に動かす → sys/gyro/accel/mag を見ながら全て「完全」になるまで続ける → **自動で完了** |
| **`BLIND`** | 生スキャンをライブ表示 → 死角として写り込んでいる角度帯を**なぞって選択** → プレビューで正しくかかることを確認 → 適用 |

### 3.4 計算（`calib_core.py`・純粋関数）

```python
def corrected_wheel_radius(nominal_r: float, commanded_m: float, measured_m: float) -> float:
    """走った距離が短ければ半径が過大に見積もられている。"""
    return nominal_r * (measured_m / commanded_m)

def corrected_wheel_base(current_base: float, commanded_deg: float, measured_deg: float) -> float:
    """回りすぎたら車輪間距離が過大。"""
    return current_base * (commanded_deg / measured_deg)

def sanity(value: float, lo: float, hi: float) -> bool:
    """ゼロ割れ・桁違いを弾く。Step 3 のプレビュー前に必ず通す。"""
    return math.isfinite(value) and lo <= value <= hi
```

**旋回の式は 2026-10-01 に訂正した**（旧版は `measured / commanded` で逆数だった。実装 `calib_core.py` が正）。
旋回は**オドメトリ角が指令角に達したら止める**ので、オドメトリ角 ＝ 弧長差 ／ `wheel_base`（パラメータ）、
実際の角 ＝ 弧長差 ／ 実際の車輪間距離。よって `measured / commanded ＝ wheel_base / 実際の値` となり、
正しい補正は `wheel_base × commanded / measured`。回りすぎた（measured > commanded）なら `wheel_base` は**過大**。
直進の式（`measured / commanded`）は、オドメトリ距離が指令に達したら止める同じ方式で導いて正しい。
**実機の旋回校正で、検証走行の誤差が小さくなる向きか確かめること。**

**`sanity()` を通らない値は Step 3 → Step 4 へ進めない**（`T-CAL-04` のガード `preview_sane` は S3→S4 にある。
Step 3 には入れて、補正前後のプレビューと理由を見せる。2026-10-01 に実装に合わせて訂正）。

**順序**: `wheel_radius` と `wheel_base` は互いに影響するので、**必ず直進 → 旋回の順**で行う。
UI は `ROTATION` の行に「先に直進校正を実施してください」を出し、
直進の校正日時が旋回より古ければ警告する。

### 3.5 検証と許容範囲（`F-13` / `K-r1` / `K-r2`）

```
Step 4 の検証で測った誤差 ≦ 許容範囲  → 完了・永続化
Step 4 の検証で測った誤差 >  許容範囲  → 適用前に戻し、やり直しを促す（T-CAL-06）
```

| 項目 | 許容範囲 | 分類 |
| --- | --- | --- |
| `LINEAR` | `calib_linear_tolerance_ratio`（指定距離に対する相対誤差） | **(c) 未確定** |
| `ROTATION` | `calib_rotation_tolerance_deg`（絶対誤差） | **(c) 未確定** |
| `IMU` | sys/gyro/accel/mag が全て 3 | 定義済み |
| `BLIND` | `calib_blind_tolerance_deg` | **(c) 未確定** |

**許容範囲は目標 G2（カメラ昇降が要求する許容差）から逆算できる**ので、
`O-a1` が決まると連鎖して決まる。それまでは `status: placeholder`。

#### 要再校正の判定

**いつ再校正するか・誤差がどれだけ悪化したら再校正するかは、使用者が決める**
（2026-10-09。`Spec-checks.md` §3.7）。システムは閾値も間隔も規定せず、
自動で「要再校正」とは判定しない。判断の材料と手段だけを用意する。

| 用意するもの | 内容 |
| --- | --- |
| 前回校正の日時 | S-40 に表示する |
| 検証誤差の履歴 | 校正時の検証と始業点検で測った誤差を、世代ごとに並べて見られるようにする（§3.6） |
| 校正を始める手段 | 使用者が任意のときに S-40 から実行できる |

### 3.6 履歴とロールバック（`K-r3` / `F-14`）

```
/root/th_data/calib/
├── current.yaml        いま適用されている補正値
└── history/
    └── <ITEM>/         項目ごとに分ける（LINEAR / ROTATION / IMU）
        ├── 001.yaml    新しい順に 3 世代
        ├── 002.yaml
        └── 003.yaml
```

| 項目 | 内容 |
| --- | --- |
| 世代 | **3 世代**（原典の要求は「1 つ前に戻せる」だが余裕を持たせる） |
| 内容 | 補正値・校正日時・検証結果・誰が実施したか・**`params_digest`** |
| ロールバック | `/calib/rollback(item, generation)`。**項目ごとに戻せる**（全部まとめてではない） |
| 適用 | `current.yaml` を書き換え、該当ノードのランタイムパラメータへ即時反映 |

**校正して悪化したときに戻す手段がないと、安心して校正できない。**

履歴を**項目ごと**に持つのは、全項目共通の連番だと IMU を 3 回やるだけで直進の履歴が押し出されるため（2026-10-01、実装に合わせて訂正）。

### 3.7 実装で決めたこと（2026-10-01・WP-MAINT-02／WP-MAINT-03）

設計書に無く、実装（`th_maintenance/scripts/calib_runner.py`）で決めた点。挙動の正本は spec、ここは実装の取り決め。

| 項目 | 決めたこと |
| --- | --- |
| 起動と再走行 | 通常の起動は `run_measurement` effect。`/calib/start` は**再走行専用**（検証 NG で S2 に戻ったあと・走行失敗後。phase が `RETRY_WAIT` かつ FSM が S2 のときだけ受理）。二重起動は phase で拒否 |
| 実測値の入力 | `/calib/submit`（FSM を経由しない。`ui.*` の引数に浮動小数を載せて転送する経路が無いため）。phase で「プレビュー」か「検証」かを判別 |
| 適用・確定 | 適用は FSM（`ui.calib_next` → `apply_and_verify`）。`/calib/apply` は状態を進めない冪等な確認。**確定は検証合格（`VERIFIED`）のときだけ** |
| 止める手段 | 中断・フォルト・CALIB 離脱・物理／UI 非常停止・`/system/state` 途絶（2 s）・**`/odom` 途絶（0.5 s）**・走行タイムアウト。止めたら適用済みの補正を適用前へ戻す |
| 許容範囲が未確定の間 | 検証は必ず NG（`tolerance_undefined`）。`calib_*_tolerance_*` が `placeholder` のため |
| `/calib/status.result` | `IDLE` / `GUIDE` / `RUNNING` / `WAIT_MEASURED` / `PREVIEW_OK` / `PREVIEW_INSANE` / `APPLYING` / `VERIFY_RUNNING` / `WAIT_VERIFY` / `OK` / `NG` / `RETRY_WAIT` / `COMMITTED` / `ABORTED` / `ROLLED_BACK`。**`PREVIEW_INSANE` は次の入力か項目の離脱まで周期配信でも出し続ける**。`state_manager` は `PREVIEW_OK` だけを読む |
| FSM への受け渡し | `state_manager` が `calib_item`（`ui.calib_item` の受理でラッチ）と `calib_preview_sane`（`PREVIEW_OK`・項目一致・S3 の間だけ）を持つ（`check_item` と同じ作法） |
| 指定距離・角度 | `calib_linear_distance_m`=1.0 / `calib_rotation_deg`=180 / `calib_run_timeout_s`=60 はノード局所の既定値（`names.md` §7 に未登録） |

---

## 4. 直進校正のギャップ（`O-d10` の解決）

### 4.1 問題

**車輪半径は ESP32 ファームウェアのコンパイル時定数**（`config.h` の `WHEEL_RADIUS_M`）であり、
適用に**書き換えと再書き込み**が要る。他の 3 項目と同様に即時反映・再起動不要であるべきで、
`Spec-checks.md` §3.6 が「是正すべきギャップ」と宣言している。**方法は詳細設計で決める、とされていた。**

### 4.2 決定: **PC 側のスケール係数で解決する。ファームは触らない**

ESP32 は速度をこう計算している。

```
distPerCount = 2πR_fw / CPR
velL = counts × distPerCount / dt        ← R_fw はファームの公称値
```

真の半径を `R_true` とすると、ESP32 が報告する速度は `v_report = v_true × (R_fw / R_true)`。
PID は自分の報告値が指令に一致するよう駆動するので、`v_true = v_cmd × (R_true / R_fw)`。

**`k = R_true / R_fw` を `esp32_bridge` の両方向にかければ閉じる。**

| 方向 | 変換 |
| --- | --- |
| 指令（PC → ESP32） | `v_send = v_desired / k` |
| 実測（ESP32 → PC） | `v_actual = v_report × k` |

| 項目 | 内容 |
| --- | --- |
| パラメータ名 | **`wheel_radius_scale`**（`= k`）。`esp32_bridge` のランタイムパラメータ |
| 保存先 | `/root/th_data/calib/current.yaml` |
| 適用 | **即時反映・再起動不要・再書き込み不要** |
| `config.h` の `WHEEL_RADIUS_M` | **公称値として固定する。**校正で触らない |
| 検算 | `wheel_radius_m = WHEEL_RADIUS_M × wheel_radius_scale` を `registry.yaml` に `derived` として持ち、表示はこちらを使う |

### 4.3 安全上の制約

`k` が 1 から大きく外れると、PC 側の速度上限（`obstacle_limiter` が `v_desired` に対してかける）と
ESP32 内部の制限（`v_send` に対して効く）がずれる。

| アサーション | 内容 |
| --- | --- |
| **A10** | `\|wheel_radius_scale − 1\| ≤ wheel_radius_scale_max_dev`（既定 0.1）。超えたら**起動を拒否** |
| 意味 | 10% を超えるずれは校正ではなく**機械的な異常**（車輪の摩耗・別部品の混入）。数値で押し切らせない |

超えた場合は S-31（故障診断）へ誘導し、`config.h` の公称値そのものを見直す手順を出す。

### 4.4 なぜ NVS 方式にしないか

ESP32 の不揮発領域（Preferences/NVS）に半径を持たせ、新フレームで書き込む案もある。

| | スケール係数（採用） | NVS 書き込み |
| --- | --- | --- |
| ファーム変更 | **不要** | 必要（プロトコル追加） |
| 再書き込み | **不要** | 初回のみ必要 |
| 真値の所在 | PC（`calib/current.yaml`） | ESP32（機体に紐づく） |
| 機体を入れ替えたとき | **PC 側の値が付いてきてしまう** | 機体に付いてくる（正しい） |
| 実装量 | 小 | 中 |

**機体が 1 台のうちはスケール係数で足りる。**複数台になったら NVS へ移す。
その判断のために `calib/current.yaml` に `robot_id` を持たせておく
（起動時に ESP32 の MAC と突き合わせ、違っていたら警告する）。

> **2026-08-16 反映済み**: `Spec-checks.md` §3.6 の「未確定（`O-d10`）」をこの決定で埋め、
> `Spec-open.md` §5.3 の `O-d10` を **F-40** として §3（決めたこと）へ移した
> （[DetailedDesign-open.md](DetailedDesign-open.md) §3 A-11）。

---

## 5. IMU 校正の永続化

`Spec-checks.md` §3.1 は「完了状態を保存し、次回起動時に自動復元」と定める。
BNO055 のオフセットは**センサ内部のレジスタ**にあるので、PC 側に保存しても復元できない。

**ESP32 のファームで完結させる。**

| 順 | 動作 |
| --- | --- |
| 1 | `Imu::init()` で NVS からオフセットを読み、あれば `setSensorOffsets()` で書き戻す |
| 2 | 校正状態が sys/gyro/accel/mag すべて 3 になったら `getSensorOffsets()` で読み、NVS へ保存 |
| 3 | `IMU_DATA (0x04)` の `calib_status` で PC に伝えるのは現行のまま |

**プロトコル変更は不要。**ファーム内で閉じる。
`calib_runner` は `/esp32/imu_calib_status` を監視して 3/3/3/3 を待つだけ
（現行 `imu_calib_check.py` がやっていることと同じ）。

---

## 6. 2 つの画面の対応関係（`Z-2`）

**始業点検の 4 項目と校正の 4 項目は 1 対 1 で対応していない。**

| 始業点検 | 対応する校正 | 備考 |
| --- | --- | --- |
| 1 `ESTOP` | **なし** | → **故障診断** |
| 2 `MOTOR` | **なし** | 直進・旋回は「校正」であって「故障の検知」ではない → **故障診断** |
| 3 `IMU` | 3 `IMU` | 1 対 1 |
| 4 `LIDAR` | 4 `BLIND` | 1 対 1 |
| （対応なし） | 1 `LINEAR` | 走行距離の精度は始業点検では測れない |
| （対応なし） | 2 `ROTATION` | 同上 |

**この非対称が故障診断画面を新設する理由**である。行き止まりを作らない。

---

## 7. 受け入れ条件

| # | 検証 | 手段 |
| --- | --- | --- |
| 1 | `IDLE` / `MANUAL` 以外から `OPCHECK` / `CALIB` に入れない | `test_state_core.py` |
| 2 | ノード側でも `/system/state` を見て拒否する（UI をバイパスしても入れない） | 統合テスト（サービスを直接叩く） |
| 3 | 校正中の非常停止・フォルトで**補正値が確定しない** | `T-CAL-08` ＋ `test_calib_store.py` |
| 4 | `sanity()` を通らない値で Step 3 へ進めない | `test_calib_core.py` |
| 5 | 検証で許容範囲を超えたら**適用前に戻る** | `test_calib_core.py`（`T-CAL-06`） |
| 6 | ロールバックで 1 つ前の値に戻る | `test_calib_store.py` |
| 7 | **`wheel_radius_scale` が両方向に一貫してかかる**（指令と実測） | `test_esp32_scale.py`。往復で元に戻ることを確認 |
| 8 | **A10**（`\|k−1\| > 0.1` で起動拒否） | `test_assertions.py` |
| 9 | 幅ゼロの `blind_angle_ranges` で項目 4 が NG になる | `test_check_core.py` — **`DEBT-2` の検出** |
| 10 | バイパス有効で項目 1 が通らない | 実機（`DEBT-1` の解除判定） |
| 11 | IMU オフセットが再起動後に復元される | 実機 |

```bash
python3 -m pytest src/th_testing/test/test_calib_core.py \
                  src/th_testing/test/test_check_core.py \
                  src/th_testing/test/test_calib_store.py -v
```

---

## 8. 逆引き

| 仕様書 | ここでの反映 |
| --- | --- |
| `Spec-checks.md` §1（共通の安全規則） / `Z-1` / `F-15` | §1 |
| §2.1（4 項目） / `C-09` / `N-14` / `C-r1` | §2.1 |
| §2.4-1（非常停止） / `C-r3` | §2.2 |
| §2.4-2（モーター） | §2.3 |
| §2.4-3（IMU） | §2.4 |
| §2.4-4（LiDAR） | §2.5 |
| §2.5（故障診断） / `C-r6` / `Z-2` / `F-16` | §2.6・§6 |
| §2.6（いつやるか） / `C-r5` / `C-r4` | §2.7 |
| §3.1〜3.4（校正 4 項目） / `K-r4` | §3 |
| §3.5（死角マスクの編集・削除） / `K-r6` | §3.3 |
| **§3.6（直進校正のギャップ） / `K-r7` / `O-d10`** | **§4（解決）** |
| §3.7（許容範囲） / `F-13` / `K-r1` / `K-r2` | §3.5 |
| §3.8（履歴の保存） / `K-r3` / `F-14` | §3.6 |
| §4（2 画面の対応） / `Z-2` | §6 |
