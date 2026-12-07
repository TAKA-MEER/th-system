# EXCEPTION-LEDGER — 特例運用で省略・バイパスした事項の台帳

**発効 2026-09-01（ユーザー指示）。2026-09-20 に特例運用は終了し、本書は `main` 上で消化する
借金リストとして継続する。**（この節は VISION.md §2.5 から移設した。VISION.md は廃止）

実現可能性デモのため、実装・試験・安全システムの一部を期間限定で省略・バイパスした。
**ここに記録の無い省略・バイパスをしてはいけない。**

## 特例運用とは何だったか（2026-09-01 〜 2026-09-20）

期限までに現行の実装計画では実現可能性（動くデモ）を示せない見込みのため、
**期間限定の特例**を発動した。対象を 2 フェーズに分けた。

- **フェーズ 1 — 手動教示と教示再生（`REPLAY`）の一気通貫**（2026-09-01〜）。
  最小ループ ＝ 記録開始 → 手動運転 → 保存 → 一覧から選択 → 初期姿勢合わせ → 順再生。
  逆再生・地図書き足し・先導同行の作法・KPI 計測は対象外。
- **フェーズ 2 — 試験場内動作の実現可能性**（2026-09-07〜）。「保管場所⇔試験場の移動」だけでなく
  **試験場内で行う動作も実現可能**であることを示す必要が出た（2026-09-07 ユーザー指示）。
  前日の地図作成・登録（**方式 A ＝ 2 点指示のみ**）、当日の盤前移動・呼び寄せ・待機場所への復帰。

### 特例で許可したこと

| バイパス可 | 内容 | フェーズ 2（試験場内動作）での扱い |
| --- | --- | --- |
| 障害物リミッタの LiDAR 減速・停止 | 素通し可 | **バイパスしない**（活かす） |
| 安全監視のフォルトタイムアウト | 判定を緩める／無効化してよい | 緩めない（`W-06` の `runaway` 除外のみ全域で継続） |
| モード FSM の遷移ガード | 最小ループに必要な遷移だけ通す暫定実装でよい | 同左（場内動作に必要な経路のみ） |
| params `registry.yaml` の未確定値による起動停止 | 仮値で起動してよい | 同左 |
| 変異・統合・実機の試験項目 | 省略してよい（記録は必須） | 同左 |

### 特例でも無効化しなかったこと（解除不可）

- **G1（人・物への接触 0 件、意図しない挙動 0 件）** — 特例の上位。バイパスの結果 G1 を脅かすなら止める
  （[Spec.md](spec/Spec.md) §3）
- **物理非常停止ボタン** と **ESP32 ウォッチドッグ（600 ms）** — 開発モードでも無効化しない
  （[Spec-safety.md](spec/Spec-safety.md) §10）
- **モードの切替はすべて明示操作**（[Spec.md](spec/Spec.md) §5 SD-8）
- **操作系は WebUI のみ**（同 SD-1）

### 2026-09-20 — 特例運用の終了と `main` マージ

**ユーザー決定。**デモのための実装は完成として通常の開発に戻り、作業ブランチ
`feat/demo-teach-replay` を `main` にマージした。

- 「台帳を全件クローズするまでマージしない」という門は**撤回した**。理由: 台帳の未クローズ項目は
  実測待ち（`O-a2` 等）・他部署との結合設計待ち（昇降・撮影）を含み、クローズが外部要因で止まる。
  その間デモ実装を `main` の外に置き続けると、通常開発のほうが古い土台の上で進む。
- **`main` は「特例のバイパスが残った状態」である。**`W-06`（`DRIVE_RUNAWAY` の無効化）が最たるもの（W-06 は 2026-09-22 にクローズ）。
  **未クローズ項目の一覧は本書が唯一の正。**
- 「完成形（`spec/`）は変更しない」条項も**撤回した（案 A）**。デモコードを正規実装のベースラインとし、
  **`spec/` のほうを実装に追いつかせる**。実機フィードバック 15 件の `spec/` への流し込みは
  2026-09-20 に完了した。

- **フェーズ 1**（手動教示・教示再生の一気通貫）: `W-01`〜`W-07`、`W-19`（逆再生。番号は後から採番）。
- **フェーズ 2**（試験場内動作。2026-09-07 スコープ拡大。上の「特例運用とは何だったか」）:
  `W-08`〜。**安全のソフト層はバイパスしない**（`obstacle_limiter` を活かす・`safety_monitor` を
  緩めない・実物の人物トラッカーを起動）。フェーズ 2 の WAIVER は**仕様どおりの機能の省略**が中心で、
  安全チェーンのバイパスは含めない。

## 運用ルール

- 省略・バイパスを 1 件行うごとに、下表へ 1 行追加する。
- コードには grep 可能なタグを残す — Python `# WAIVER(demo): <ID>`、C++ `// WAIVER(demo): <ID>`、
  JS/JSX `// WAIVER(demo): <ID>`。ID は表の左端（`W-01` …）。
- ~~**特例解除時、全件を「正規実装で閉じる」まで `feat/demo-teach-replay` を `main` にマージしない。**~~
  **2026-09-20 のユーザー決定で撤回**（上の「### 2026-09-20 — 特例運用の終了と `main` マージ」）。
  ブランチは `main` にマージ済み。**この台帳は `main` 上で消化する借金リストとして継続する**（廃止しない）。
  未クローズ項目が `main` に載っている状態なので、**何がバイパスされたままかはこの台帳が唯一の正**。
  `WAIVER(demo):` タグはクローズするまで消さない。
- G1（接触 0・意図しない挙動 0）／物理非常停止ボタン／ESP32 ウォッチドッグ／WebUI 専用／
  モード切替は明示操作 — これらは特例でも**バイパス禁止**（上の「特例でも無効化しなかったこと」）。台帳に載せる対象外。

## 台帳

| ID | 対象 | 省略・バイパスの内容 | 理由 | リスク / 影響 | 解除時にやること | タグの場所 | 状態 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| W-01 | replay の**全域**ローカライズ・経路途中復帰 | WS-8B で縮小・WS-9N で更新: 教示は slam_toolbox を mapping モード、再生は localization モード（`set_localization_mode(true)` ＝ 地図凍結・自己位置推定継続）で走らせる。経路は map フレームで記録・追従する（`align_path_to_current` は odom フォールバック経路のみに残存）。再生の経路選択時に保存済みの教示地図を `deserialize_map(match_type=3, initial_pose=経路始点)` で読み直し、その地点でスキャンマッチさせて自己位置を合わせる。ただし**保存地図データベース・任意地点からの全域（グローバル）ローカライズは未実装**。ロボットは毎回、教示始点とほぼ同じ物理位置（床の始点マーク）から再生を始める必要がある。`widen_search`/`global_localize`/`evt.localize_low` は依然 no-op、`ui.localize_global` の WebUI ボタンも無い。LOCALIZE は「地図を読み直して map→base_link TF が来るまで最大 5s 待つ」実待ちになった | 期限までに実現可能性を示すため（VISION §2.5）。保存地図データベース・全域ローカライザ・READY 確認画面は範囲が大きくデモ期限に間に合わない | 始点マーク運用が必須（fallback でなく前提条件）。経路 JSON の map 座標は「地図原点＝始点マーク」基準でのみ有効。別日・別セットアップ・他ロボットへの持ち出しは不可。走行中にローカライズを失ったら始点からやり直し | WS-8C: Spec-transit §4.1 手順3〜4 の保存地図ロード＋信頼度つき初期姿勢推定（AMCL `reinitialize_global_localization` 収束判定 or slam_toolbox localization モード）、`widen_search`/`global_localize` 実装、`ui.localize_global` ボタン、READY 確認画面。`align_path_to_current` を完全撤去 | replay_runner.py / route_replay_core.py `# WAIVER(demo): W-01` | OPEN |
| W-02 | 長距離再生の終点誤差（縮小） | WS-8B で slam_toolbox が map→odom を連続補正するため、map フレーム経路の走行中ドリフトは実質解消。WS-9N 以降、再生中は localization モードで**凍結済みの教示地図**に対してスキャンマッチするため、地図を作りながら合わせていた WS-8B より補正が安定する。ただし**専用のドリフト補正手段（走行中の横ずれ表示・スキャンマッチ補正の設計）は未実装**で、slam_toolbox が死ぬ/発散すると `map→odom` が凍って残り区間デッドレコニングに無音で劣化する（`LOCALIZATION_LOST` フォルトは未追加）。odom フォールバック経路（slam 未起動）は従来どおり補正なし | 同上。`LOCALIZATION_LOST` 重大フォルトと横ずれ表示は WS-8C | 短経路（~3m）なら誤差はスキャンマッチ精度でほぼ一定。slam クラッシュ時の劣化に気づけない。開けた会場ではスキャンマッチ自体が劣化 | WS-8C: `LOCALIZATION_LOST` を `safety_monitor` に追加、`route_recorder` の `evt.record_broken`（slam 死）、走行中の経路横ずれ表示（Spec-transit §4.7）。実機で `replay_drift_m_per_100m` を実測し 1 経路長上限を決める | replay_runner.py `# WAIVER(demo): W-02` | OPEN |
| W-03 | 教示・再生ノードの数値パラメータ | `route_recorder` / `replay_runner` の間引き距離・pure-pursuit の先読み距離・巡航速度等をノード内リテラル既定値で持つ。`registry.yaml`（Spec-params が定める唯一の置き場）経由でない。値の出どころ（誰が・いつ・何を根拠に）が構造的に残らない | デモ最優先。registry への登録と params_generation の拡張は範囲外 | 現場調整が WebUI からできず、値の履歴が残らない（VISION §2 の前提に反する） | `route_sample_interval_m` / `replay_drift_m_per_100m` 等（既に names.json にある宣言）を `registry.yaml` に足し、両ノードを registry 駆動にする。launch で YAML を渡す | route_recorder.py / replay_runner.py の `declare_parameter` 群（`# WAIVER(demo): W-03`） | CLOSED（`741829d` docs・`dbae0da` params・`cf10d9a` 配線・`7bfa394` 試験。`map_downsampler` を含む 3 ノード 25 行を現行値のまま registry 駆動化。`map_downsampler` の試験場内インスタンスの factor=1 は launch の後勝ち上書きで維持） |
| W-04 | 教示経路の再保存が上書き | `route_recorder` は同じ `route_id` で `finalize` されると `<id>.json` を上書きする。Spec-transit §3.5 は「新版として保存し旧版を 1 世代残す」を定める | デモは 1 経路 1 回記録で足りる。世代管理は範囲外 | 記録し直しで旧版が消える。記録が途中で失敗すると復旧できない | ~~`finalize` 時に既存ファイルがあれば `generation` を増やして別名保存し、旧版を 1 世代残す~~ **WS-9H で置き換え済み**: `finalize_route_file` が既存 `<id>.json` を `<id>.prev` へ退避（1 世代）し、途中経過を `<id>.wip` に 10 秒ごと自動保存（=CONFIRM 前でも復旧可能） | route_recorder.py `_on_effect` の `finalize_route` 分岐 → `finalize_route_file`（+ 自動保存 `autosave_path`） | CLOSED（WS-9H で置き換え済み。置換コミット c2d06db。**経路地図の旧版 1 世代は 1b-7 `SG-B12`（`84c7859`）で追加**。それまで地図は固定名で上書きされ、CLOSED は経路 JSON だけの話だった） |
| W-05 | `v_reverse` の既定値を 0.25 に | `registry.yaml` の `v_reverse` は `venue_clearance_m`（試験場内の見通し。placeholder）由来の `derived` → null → 生成 yaml に出ない → `obstacle_limiter.cpp` の `declare_parameter("v_reverse", 0.0)` が効き**後退が 0 にクランプ**（実機で後退不可が発覚）。registry を触ると `obstacle_stop_distance_m[v_reverse]` が計算され A2a/A11 違反で生成が止まるため、**C++ の宣言既定値だけ 0.25 m/s（場内低速相当）にした**。生成 yaml に `v_reverse` が入れば上書きされる | 実機の LiDAR は 360° で死角なし（2026-10-09。`v_reverse` は `v_slow` と同じ `venue_clearance_m` からの逆算に変更）。`venue_clearance_m` の実測は O-a2 待ちで未計画 | 後退の減速根拠が実測でない。死角のある構成に変えたら過大な後退速度になりうる | `venue_clearance_m` を実測 → `v_reverse` を `derived` のまま解決させ、A2a を満たすよう `obstacle_floor_distance_m` を含めて詰める。C++ 既定は 0.0 に戻す | `obstacle_limiter.cpp` の `declare_parameter("v_reverse", ...)`（`// WAIVER(demo): W-05`） | OPEN |
| W-06 | safety_monitor の `runaway` ターゲット | `bringup.launch.py` の `SAFETY_ENABLED_TARGETS` から `runaway` を除外し、`DRIVE_RUNAWAY`（指令 `/cmd_vel` と実測 `/esp32/wheel_feedback` の乖離が比 1.5 を 500ms 超で継続 → CRITICAL → ESTOP）の検知を無効化 | WiFi 経由の `/esp32/wheel_feedback` は受信ギャップ（500ms 超〜数秒）が起きる。`/cmd_vel` は obstacle_limiter が 20Hz で常時出すため、ギャップ中は「新鮮な指令 vs 走り出し直後の古い実測(≈0)」を比べ続けて走行のたびに誤発火し、教示・再生デモが 1 回も通らない（実機 2026-09-01）。他候補（回頭フェーズの `linear.x=0` + 非対称車輪／指令速度に未到達／`wheel_radius_scale=1.0` 未校正）も切り分け前 | PID 発振・エンコーダ断線・指令ゼロ時の惰走を safety_monitor が検知しなくなる。物理非常停止ボタンと ESP32 ウォッチドッグ（600ms, `config.h`）は有効なので、真の暴走の物理停止はできる。`is_runaway_condition` のロジック自体はコードに残す | ①~~次の実機日に `/cmd_vel` と `/esp32/wheel_feedback` を 10 秒トレースして主因を特定~~ **【2026-09-21 実施】**ESP32 シリアル直結・駆動電源なし・通常モードで 25 分（15,000 フレーム、欠落ゼロ）計測。**500 ms 超は 0 件、最大 480 ms、p99 120.8 ms。受信ギャップは主因ではなくなった**（詳細は `docs/実機作業キュー.md` §4.0）。ただし最大 480 ms は `runaway_hold_ms`（500 ms）に 20 ms 差まで迫る。**残る主因候補（回頭フェーズの `linear.x=0`／指令速度に未到達／`wheel_radius_scale=1.0` 未校正）は走行しないと切り分けられない**ので走行日に確認 ②~~`safety_monitor` に wheel_feedback の鮮度ゲート（実測が古いときは runaway 判定をスキップ）を実装~~ **【2026-09-21 実装済み・`4253442`】**実測が新鮮なときだけ判定し、**古いあいだは「凍結」**する（保持時間を進めも戻しもせず、フォルト状態も変えない。「スキップしてリセット」だと本物の暴走で実測が断続的に途切れたとき見逃すため。`Spec-safety.md` §3.5.3）。閾値 `runaway_feedback_stale_ms` = 250 ms は出発点で、実機で詰める。**ただし `runaway` は `SAFETY_ENABLED_TARGETS` に戻していない**（⑥。走行日に検知と誤発火の無さを確かめてから） ③~~回頭フェーズ（意図的な `linear.x=0` + 旋回）を Case A から除外~~ **【2026-09-22 決定】** 除外はしない。急停止直後のその場旋回で左右非対称（車体が実際に -0.02〜-0.05 m/s 並進。急ブレーキ直後の荷重移動と判断。停止して数秒後に始めた意図的な旋回では出ない）が実測で確認できたが、**旋回中の判定を丸ごと止めると対称な旋回中の本物の片輪異常を見逃す穴の方が大きい**ため、`runaway_zero_threshold` を上げる方を採った（⑤と統合）。詳細は `Spec-safety.md` §3.5.4 ④`wheel_radius_scale` を実測較正 **【2026-09-22】** 巻き尺 5.8m 直進（前進のみ実測。後退は同じテープ間を使用）で odom が実距離より前進 1.9%・後退 1.1% 長く出た（ノイズの範囲に近く、補正が要るとまでは言い切れない。±10% 以内）。**ただしコードのどこからも読まれておらず**（`calib_runner` 未実装。`consumers: [esp32_bridge]` は実態と不一致）、③⑤の分析に影響していない。**未着手のまま（`calib_runner` 自体が別の作業単位 `WP-CALIB-01`）** ⑤~~上記を踏まえ `runaway_hold_ms` / `runaway_ratio` を実測で右サイズ化~~ **【2026-09-22 決定・ユーザー承認】** `runaway_hold_ms` を 1000 ms、`runaway_zero_threshold` を 0.08 m/s に （`runaway_ratio` は変更なし）。実運用に近い区間の最長成立 0.60 秒に対し十分な余裕。**副作用**: `v_check`(0.05 m/s。OPCHECK) より高い値になるため、OPCHECK 中は 0.08 m/s 未満の暴走を `DRIVE_RUNAWAY` では検知できない（物理非常停止・ESP32ウォッチドッグに委ねる）。実装は次のブランチで進める。詳細は `Spec-safety.md` §3.5.4・`docs/実機作業キュー.md` §4.0.2 ⑥~~`SAFETY_ENABLED_TARGETS` に `runaway` を戻す（③⑤の実装後、走行日に検知そのものを確かめてから）~~ **【2026-09-22 実機確認・クローズ】** 一時的に `runaway` を有効化し、A（駆動電源オフで手で車輪を動かす→記録スクリプトで`would_fire`発火を確認）・B（同状況で実際に非常停止画面が出ることを確認）の両方が通った。確認後 `SAFETY_ENABLED_TARGETS` へ正式に `runaway` を追加する（次コミット） | ~~`bringup.launch.py` の `SAFETY_ENABLED_TARGETS`（`# WAIVER(demo): W-06`。実機確認後に削除）~~ `98fccc90` で削除済み（`test_params_launch.py` がタグの無いことを縛る）/ `registry.yaml` の `runaway_*` 3 行の note | CLOSED（2026-09-22 `98fccc90` で `runaway` を監視対象に戻した。④の `wheel_radius_scale` は `WP-ESP32-02`（2026-09-25）で `esp32_bridge` が読むようになり、2026-11-10 に実機で校正した。[試験項目アーカイブ 2026-11-16](../試験項目アーカイブ/2026-11-16_実証実験に向けた実機確認の総ざらい.md)） | **OPEN（残余は④のみ。①②③⑤⑥は 2026-09-22 に完了・実機確認済み。④の受け皿＝esp32_bridge が `wheel_radius_scale` を両方向に適用する仕組みは 2026-09-25 に入った（`6184861`）。残るのは実測値を入れるかの判断と、校正ウィザード（計画書 §6 9-b）で測れるようにすること）**
| W-07 | ジョグ速度の「比率 × 上限」 | WebUI が送る正規化値（`stickToCmd` の `vn`/`wn`、最大 1.0）に `speed_preset_*` を掛けた値が、**そのまま m/s / rad/s として `/cmd_vel_manual_raw` に載る**。`DetailedDesign-wp3.md` §3.3 が意図した「プリセットは上限に対する割合」の掛け算がどのノードにも実装されておらず、掛ける先の上限が存在しない。結果 `v_max=1.12` は前進に一度も当たらず（UI 最大 1.0 < 1.12）、旋回だけ `w_max=0.6` で常に削られる | デモ最優先。正しくやるにはジョグ専用の前進上限を registry に新設し、掛け算をどこで行うか（UI か新設ノードか）の設計判断と spec 更新が要る。2026-09-02 の実機報告「前進が速すぎて教示精度が心配」には`speed_preset_*` を実速度とみなして下げる（0.3/0.6/1.0 → 0.15/0.30/0.55）ことで即応した | プリセット値が「割合」でなく「m/s」を意味するため、`v_max` を変えても手動走行の速度は変わらない（誤解を招く）。`jog_gate.yaml` の `v_max`/`w_max` も `jog_gate.cpp` が宣言しておらず死パラメータのまま | ジョグ専用の前進・旋回上限を `registry.yaml` に追加し、`speed_preset_*` を本来の割合に戻したうえで掛け算を実装する。あわせて `jog_gate.yaml` の死パラメータを解消する → **実施済み**: ①上限 `v_jog_max=0.55`・`w_jog_max=1.0` を `registry.yaml` に新設（変更前の実速度を維持）②`speed_preset_*` を 0.27/0.55/1.0 の割合に戻し `speed_presets.json` を再生成 ③掛け算を `jog_gate`（`jog_apply_limits`。範囲外は ±1 に丸め）に実装 ④`jog_gate` を `v_max`/`w_max`/`brake_accel_mps2`/`jog_lease_ms`/`manual_joy_timeout`/`v_jog_panel` の `consumers` から外し死パラメータを解消（`DetailedDesign-open.md` N-28 も解消） | `registry.yaml` の `speed_preset_*` 3 行の note（`# WAIVER(demo): W-07`。**W-07 クローズ時に除去済み**） | CLOSED（`a7ea064` params・`82bf115` 実装＋試験・設計書と `docs/使い方.md` は同ブランチの後続コミット） |
| W-19 | 教示再生の逆再生（S-14 の「逆再生」） | S-14 の「逆再生」ボタンを `disabled` のままにし、`ui.route_select` は常に `reverse:false` を送る。**裏側は実装済み**（`route_replay_core.reverse_points`・`replay_runner` の `reverse` 引数・FSM の `load_route {reverse}`。単体試験あり）だが、画面から起動できない。[Spec-transit.md](spec/Spec-transit.md) §4.3 は逆再生を S-14 内の選択肢として定める | フェーズ 1 の最小ループ（記録 → 保存 → 選択 → 初期姿勢合わせ → 順再生）に含めない（上の「対象外」） | 復路を逆再生で走らせられず、KPI 6（教示逆再生）を計測できない。**実機で逆再生を試したのは 2026-09-04 の 1 回だけ**で、地図の読み直しバグ（WS-9S で修正済み）が原因で 1.4 m で PAUSE した。**修正後の再確認はしていない**ので、裏側が実機で動くかは未確認 | ① S-14 のトグルを有効化し `reverse` を送る ② 終点マークの運用を決める（逆再生はロボットを終点に置いて始める。`_reload_map` は反転後の点列の先頭＝終点を初期姿勢にする） ③ **逆再生の実機確認**（WS-9S 修正後は未実施。終点付近からの `LOCALIZE_AT_POSE` が収束するか、往復のドリフトを順再生と別に計測する） ④ 逆再生の画面試験を足す | （タグは除去済み） | CLOSED（2026-11-19。① S-14 の順再生／逆再生トグルを有効化し `reverse` を送る・④ e2e 3 件（`e83d0b7`、マージ `63bf7b3`）。② 終点に終点での向きのまま置く運用を `使い方.md` §3-4c に記載。③ 逆再生の実機の走り切りは 2026-11-16 T-25 A-24 ① でコマンドから確認済み。画面のボタンからの実機確認は `試験項目.md` §7 R-91） |

### フェーズ 2（試験場内動作。2026-09-07〜）

| ID | 対象 | 省略・バイパスの内容 | 理由 | リスク / 影響 | 解除時にやること | タグの場所 | 状態 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| W-08 | 配電盤・待機場所の登録方式 | **方式 A（2 点指示）のみ実装。**方式 B（LiDAR 平面認識 1 ボタン登録。[Spec-onsite.md](spec/Spec-onsite.md) §3.2）は実装しない。§3.4 の① 退避方向サニティチェックも省略 | フェーズ 2 の実現可能性は方式 A で示せる（ユーザー決定 2026-09-07）。平面認識は範囲が大きい | 盤面が壁と面一のとき／人物追跡が不安定なときの代替手段が無い。KPI「平面検出成功率」を取れない | `WP-ONSITE-01` の方式 B（`plane_detect_core` ＋ 退避待ちゲート連動）を実装。§3.4 のサニティチェックを足す | `two_point_core.py` / `pin_registrar.py`（`# WAIVER(demo): W-08`） | OPEN |
| W-09 | 盤前到着後の正対 | 到着後の LiDAR 盤面正対（[Spec-onsite.md](spec/Spec-onsite.md) §3.3）を実装しない。向きは「2 点指示の目標向き ＋ Nav2 到達許容」の合成誤差（見積もり ±16〜18°）のまま。`ALIGN` は超信地旋回で目標ヨーに合わせるだけ | カメラ昇降の位置決め許容差（`O-a1`）が未確定で、正対が要るか判断できない | 要求許容差 < 合成誤差 だと盤面に正対しない。到着誤差のリカバリはジョグ介入頼み（§7.3） | `O-a1` 確定後、必要なら §3.3 の到着後正対ループを別レイヤで実装。`F-22` の合成誤差を実測 | `venue_navigator` の `ALIGN` 処理（`# WAIVER(demo): W-09`） | OPEN |
| W-10 | `PREP` の地図修正（人物映り込み消去） | `WP-ONSITE-04` の人物マスク（範囲選択でセルを未知化・元に戻せる。[Spec-onsite.md](spec/Spec-onsite.md) §2.2）は実装しない。地図修正 UI そのものを省く | 人物映り込みが実際に問題になるか未検証（`O-c2`）。要否は `WP-MEAS-02` で決まる | 作業者が地図に写り込んだとき手当てできない。前日準備の所要時間 KPI（`O-a3`）を取れない | `WP-MEAS-02` の結果を見て、要るなら §2.2 の範囲選択マスクと undo を実装 | `map_editor`（未作成。`# WAIVER(demo): W-10` を作成時に付す） | OPEN |
| W-11 | 当日の地図「書き足し（段 B）」 | [Spec-onsite.md](spec/Spec-onsite.md) §4.0.1 の 3 段（A そのまま／B 書き足し／C 作り直し）のうち **B を実装しない**。当日は A（既存地図をそのまま開く）か C（`PREP` やり直し）のみ | 会場条件が分からず既定を決められない（`O-d5`）。B は `SM-3.1.2-099`〜`-102` の地図更新モードの配線が要る | 一部だけ物が動いた会場で、毎回フル `PREP` になる（前日準備の負担が残る） | §4.0.1 段 B（地図更新 ON で走る → 「保存」で確定）を配線。`SM-3.1.2-099`〜`-102` を実装 | `venue_map_session`（`# WAIVER(demo): W-11`） | OPEN |
| W-12 | 「作業中」ボタンの正式 IF 化 | [Spec-onsite.md](spec/Spec-onsite.md) §7.2 の暫定「作業中」ボタン（ON で次の行き先を拒否）を仮のまま使う。到着通知／昇降完了／撮影完了／中断通知の正式インターフェースは作らない | 昇降・撮影側との結合設計が未了（`O-a6`） | 誰がいつ押すか運用依存。押し忘れで撮影前に発進しうる（画面表示で緩和） | 結合設計確定後、§7.2 の 4 信号に置き換える | `th_state/guards.py` の `is_working`（`# WAIVER(demo): W-12`。「作業中」は `AT_PANEL`×`WORKING` の状態で、行き先は `transitions.yaml` の `T-ATP-05-working` がサーバ側で拒否する。1b-9 で実体に合わせた。旧タグ「venue_navigator の購読」は実在しなかった） | OPEN |
| W-13 | 試験場内ノードの数値パラメータ | `two_point_core` / `pin_registrar` / `venue_navigator` / `wait_clear_gate` の点間距離下限・`clear_distance_m` / `clear_hold_ms` / `clear_timeout_ms`・`ALIGN` 許容ヨー等をノード内リテラル既定値で持つ。`registry.yaml` 経由でない（`W-03` と同型） | デモ最優先。registry 登録と params_generation 拡張は範囲外 | 現場調整が WebUI からできず、値の履歴が残らない（VISION §2 の前提に反する） | 各値を `registry.yaml` に登録し（`names.json` の宣言に沿う）、launch で YAML を渡す。`W-03` とまとめてクローズ可 | `th_onsite/scripts/pin_registrar.py` の `declare_parameter` 群（`# WAIVER(demo): W-13`） | OPEN（W-13 実施済み `6fbc734` docs・`ff1ace1` params・`cc6e1e7` 配線・`e080b34` 試験。残余 1 件のため OPEN のまま（`tracker_lost_grace_ms` は W-15 の placeholder のまま。C-05 の実測待ち）。残余①（`clear_distance_m` の導出 0.575 と live 1.0 の食い違い）は `63b6309`・`ad9c518` で解消：式に人の分を足して 0.975 にし、launch のピン留めを外した） |
| W-14 | フェーズ 2 の統合・実機試験項目 | `WP-ONSITE-*` / `WP-UI-06/07` の統合テスト・実機試験項目（故障注入 §10-7 の `WAIT_CLEAR` 系を含む）を省略してよい（記録は必須） | デモ期限（VISION §2.5） | 場内動作の回帰を自動で守れない。実機での退避ゲート・到着精度が未計測 | `test_simulation_scenarios` 系に場内シナリオを追加。`docs/試験項目.md` に実機項目を起こして実施 | — | OPEN |
| W-16 | `stage:=4` 起動時の N-27（一過性 CPU ストール → CRITICAL → ESTOP） | 根本対策（Nav2 のライフサイクル activate を全ノード安定後にずらす）を入れず、**運用手順で「起動後、非常停止画面が出たら『解除』を 1 回押す」で回避**する（`docs/使い方.md` §2）。実機で確認: 起動 15〜60s に `LIMITER_DEAD`×5・`STATE_INCONSISTENT`×2（各 ~40ms で自己解除）。`safety_monitor` は変更しない（VISION §2.5「フェーズ2で緩めない」を守る） | `stage:=4` は 53 ノード＋Nav2 ライフサイクル＋DR-SPAAM モデルロードが重なる。`critical_fault_hold_ms`(300ms・WS-9O) と DR-SPAAM 8s 遅延（P0）でも足りない。`startup_grace_sec` 延長は §2.5 に抵触するのでユーザー決定 2026-09-07 で「案A（運用手順）」を採用 | 起動のたびに操作者が 1 手間。フォルトは正しく検知されており自己解除するので G1 は脅かさない。走行中には起きない | Nav2 の `autostart:=false` にして全ノード起動後に `lifecycle_manager` を手動 activate（もしくは activate をタイマ遅延）。`navigation_launch.py` のローカルフォークに手を入れる | `docs/使い方.md` §2「stage:=4 で起動したとき」 | OPEN |
| W-15 | `registry.yaml` の class c placeholder による stage:=4 起動停止 | `person_position_sigma_m`（consumers: `pin_registrar`）と `tracker_lost_grace_ms`（consumers: `person_tracker_bridge`。brief-onsite-ux2 F-4 で消費開始）は `status: placeholder` かつ `blocking_from_stage: 4`。`params_generation` の `A8` が stage:=4 の起動を止める。**両方 `blocking_from_stage: 5` に上げた**（本来 4） | 試験場内デモは Nav2(stage3)＋人物トラッカー(stage4)が要り stage:=4 で起動する。`person_position_sigma_m` は現状**どのノードも実際には消費していない**（`pin_registrar`/`venue_navigator` はノード内リテラル＝`W-13`）ので起動を止める意味が無い。`tracker_lost_grace_ms` はこの根拠が古くなった — brief-onsite-ux2 F-4（is_lost のデバウンス）で `person_tracker_bridge` が実際に消費し始めた（`declare_parameter('tracker_lost_grace_ms', 1500)` のノード内リテラル既定値・`W-13` 扱いで `registry.yaml` からは読まない）。ただし値そのもの（1500ms）はまだ実測（`C-05`）していない仮の既定値なので、`blocking_from_stage: 5` は当面維持する | 実測前に「精度は測ってある」と誤認する余地。特に `person_position_sigma_m` は 2 点指示の角度精度の逆算元で、これが未測定＝到着精度の根拠が無い（`W-09` と同根） | O-c3（`person_position_sigma_m` の実測）と C-05（`tracker_lost_grace_ms`）を実施 → `status: measured`、`blocking_from_stage: 4` に戻す。あわせて `pin_registrar` / `venue_navigator` / `person_tracker_bridge` を registry 駆動にする（`W-13` とまとめてクローズ可） | `registry.yaml` の当該 2 行の `blocking_from_stage` 行 note（`# WAIVER(demo): W-15`） | OPEN |
| W-17 | S-21 を IDLE のまま開く運用（行き先を選ぶ前の手動ジョグ） | ~~S-01 の「試験」ボタンで開く S-21 は FSM のモードではなく IDLE のままの画面なので、`attributes.yaml` の `IDLE: jog: denied` により行き先を選ぶ前の手動ジョグが一切通らない~~ **2026-09-08 に正規実装で解消。**`AT_PANEL` と対になる **`AT_HOME`**（待機場所での待機。`jog: allowed`／速度上限は停止でジョグ中のみ `v_jog_panel`）を新設し、S-21 はこのモードで開くようにした。`HOME_NAV` の到着先も `IDLE` → `AT_HOME`。安全側の設定（`jog_gate`／`obstacle_limiter`／`guards`）は一切変更していない | ユーザー指示（2026-09-08）「手動は前日・当日の両方で動くようにしてほしい」。`IDLE` 側を緩める案は起動直後・中断直後まで走れるようになるため採らなかった | 解消済み。`AT_HOME` は試験画面でしか出ないので、起動直後の `IDLE` は従来どおり停止・ジョグ不可のまま | — | `docs/plan/spec/Spec-modes.md` §2.3 / §3.1.2（`SM-3.1.2-107`〜`-109`）/ §4.2 / §6、`th_state/config/{attributes,mode_entry,transitions}.yaml`、`state_core.MODE_STATES` | CLOSED（`f7288d9` で正規実装） |
| W-18 | `v_slow` / `v_jog_panel` の既定値を C++ 宣言側に置く | 両方とも `registry.yaml` では `derived`（`v_slow` ← `venue_clearance_m`、`v_jog_panel` ← `panel_clearance_m`）で、逆算元が `placeholder` のため値が null。生成 yaml に出ないので `obstacle_limiter.cpp` の `declare_parameter(..., 0.0)` が効き、**場内モードの前後移動が丸ごと 0 にクランプ**されていた（角速度は `w_max` で別に効くため「超信地旋回だけできる」という症状になる。2026-09-08 実機で発覚）。**C++ の宣言既定値だけ `v_slow=0.30` / `v_jog_panel=0.10` にした**（`W-05` の `v_reverse` と同型）。生成 yaml に出れば上書きされる | `venue_clearance_m`（場内の見通し距離）と `panel_clearance_m`（盤前の余裕）の実測は `O-a2` 待ちで未計画。デモ期限までに測れない | 場内速度・盤前ジョグ速度の根拠が実測でない。A5 の順序（`v_jog_panel` ≤ `v_reverse` ≤ `v_slow` ≤ `v_max`）は満たしているが、会場の実際の見通しから逆算した値ではない | `venue_clearance_m` / `panel_clearance_m` を実測 → 両者を `derived` のまま解決させ、C++ 既定を 0.0 に戻す。`W-05` とまとめてクローズ可 | `obstacle_limiter.cpp` の `declare_parameter("v_slow", ...)` / `declare_parameter("v_jog_panel", ...)`（`// WAIVER(demo): W-18`） | OPEN |

## 状態の凡例

- `OPEN` — バイパス中。正規実装は未着手
- `PLANNED` — 正規実装の設計 or パケットが決まった（リンクを貼る）
- `CLOSED` — 正規実装で置き換え済み（置き換えたコミットを書く）
