# 状態機械

[DetailedDesign.md](DetailedDesign.md) の詳細。**`Spec-modes.md` §3.1 を実装可能な形に正規化する。**

> **`SD-4`**（`Spec.md` §5）「モードと状態を分ける」の実装。
> 「停止」と「終了」、異常からの復帰が素直に表せるのはこの二層構造による。
>
> **`DD-3`**: 遷移表は**データ**であり、実装はそれを読む。
> `Spec-modes.md` §3.1 の「表に無い遷移は起こらない／新しい遷移が必要なら先に表へ行を足す」を、
> コードの性質として担保する。

---

## 1. 構成

```
th_state/
├── config/transitions.yaml     ← §4 の表そのもの（唯一の正）
├── config/mode_entry.yaml      ← Spec-modes.md §4.2 のモード遷移許可表
├── config/attributes.yaml      ← Spec-modes.md §6 のモード別属性表
├── th_state/state_core.py      ← ROS2 非依存。YAML を解釈して遷移を計算する
├── th_state/guards.py          ← ガード述語（純粋関数）
└── scripts/state_manager.py    ← ROS2 ノード。コアを呼ぶだけ
```

**`state_core.py` は `rclpy` を import しない。**`th_testing` から直接 pytest できること。
既存の `follow_planner_core.py`（422 行・28 テスト）と同じ流儀。

---

## 2. 純粋コアの API

```python
@dataclass(frozen=True)
class Context:
    """遷移の判定に必要な、状態機械の外にある情報。ノードが毎回詰めて渡す。
    ★ ガードが読んでよいのは Context のフィールドと、step() に渡る mode / state だけ
       （guards.py の述語は (mode, state, ctx) の 3 引数を取る。§4.1.1）。
       時刻・ファイル・環境変数を読んではいけない —— これが validate() ② の検査項目。"""
    # --- 直前の状態（ESTOP / CARRY / PREP の復帰用。ラッチはノードが保持する） ---
    prev_mode: str                  # "" なら未ラッチ
    prev_state: str
    prev_sub: str                   # 走行状態から PAUSE に入る直前の内部状態を 1 段ラッチ。
                                    # 現状 `$prev_sub` を参照する遷移は無い（PREP が
                                    # PAUSE を廃したため。§4.2 PREP）。将来用に予約。
    # --- フラグ ---
    flags: dict[str, bool]          # jog_active, working, map_update, tracker_enabled, auto_brake
    zone: str                       # "IN" | "OUT" | "NA"
    # --- 人物追跡 ---
    candidate_count: int
    target_selected: bool
    target_confident: bool
    # --- 安全 ---
    fault_active: bool
    fault_severity: str             # "" | "RECOVERABLE" | "CRITICAL"
    fault_type: str
    hw_estop: bool
    ui_estop: bool
    # --- 各機能の可否 ---
    route_ids: tuple[str, ...]      # 教示済み経路
    pin_kinds: tuple[str, ...]      # 登録済みピンの種別
    leash_present: bool
    leash_taut: bool
    line_visible: bool
    camera_present: bool
    check_item: str                 # OPCHECK で実行中の項目（"" なら無し）
    check_result: str               # "" | "OK" | "WARN" | "NG"
    calib_item: str
    calib_preview_sane: bool
    map_update_available: bool
    # --- その他 ---
    now_ms: int
    arg: dict                       # トリガの arg_json をパースしたもの

@dataclass(frozen=True)
class Effect:
    name: str
    args: dict                      # 文字列パースをしない。構造化して渡す

@dataclass(frozen=True)
class Decision:
    accepted: bool
    to_mode: str                    # 解決済み（$トークンは残さない）
    to_state: str
    effects: tuple[Effect, ...]
    rule_id: str
    reject_reason_key: str          # accepted=False のときだけ

class StateCore:
    def __init__(self, transitions, mode_entry, attributes, guards): ...
    def validate(self) -> list[str]:
        """起動時に呼ぶ。空でなければ起動を止める。検査するもの:
        ① モード名・状態名が §2/§3 の集合に含まれる
        ② ガード名が guards.py に存在し、シグネチャが (mode, state, ctx) で、
           Context のフィールドと mode/state 以外を読まない
        ③ effect 名が §3.3 の一覧に存在し、引数の型が合う
        ④ to_mode/to_state の $トークンが §3.2 の一覧に含まれる
        ⑤ 到達不能な状態が無い
        ⑥ PAUSE を持たないモードが無い
           （除外は INIT / IDLE / ESTOP / CARRY / OPCHECK / CALIB の 6 つ。§4.1.1 末尾と同一集合）
        ⑦ 全行に spec_ref がある"""
    def step(self, mode: str, state: str, event: str, ctx: Context) -> Decision: ...
    def initial_state(self, mode: str) -> str: ...
    def attributes(self, mode: str) -> dict: ...
```

**`step()` は副作用を持たない。**`effects` を返すだけで、実行はノードが行う。
**ラッチ（`prev_*`）もノードが持つ。**コアは `Context` で受け取り、`Decision` で解決済みの値を返す。
`latch_prev` / `clear_prev` は effect であり、ノードがそれを見て `prev_*` を更新する。

---

## 3. 遷移表のスキーマ

| 列 | 型 | 意味 |
| --- | --- | --- |
| `id` | str | `C-01` / `T-FOLLOW-03`。**詳細設計・pytest・UI がこの ID で参照する** |
| `layer` | int | `0`＝共通（`Spec-modes.md` §3.1.1）／`10`＝モード内（同 §3.1.2）。**小さい方が優先** |
| `mode` | str \| list \| `"*"` | 遷移元モード |
| `state` | str \| list \| `"*"` | 遷移元状態 |
| `event` | str \| list | `ui.*` / `evt.*` / `fault.*` / `hw.*` / `sys.*` |
| `guard` | str \| null | `guards.py` の述語名。`null` は常に真 |
| `to_mode` | str | `"="`＝不変。`$` トークンは §3.2 |
| `to_state` | str | 同上 |
| `effects` | list | `{name, args}` の配列。**文字列に引数を埋め込まない** |
| `reject_reason_key` | str | ガード不成立時、または `reject: true` のときに UI へ返す文言キー |
| **`reject`** | bool | `true` なら**マッチした時点で `accepted=false`** と `reject_reason_key` を返す。`to_mode` / `to_state` / `effects` は持たない |
| `override_common` | bool | §3.1 |
| `spec_ref` | str | **全行必須。**`SM-3.1.2-034` 形式（§3.4） |

### 3.1 マッチ規則（**手続きとして書く**）

```
1. layer 昇順・同 layer 内は表の記載順に走査する
2. 行がマッチする ⇔ mode/state/event がそれぞれ一致（"*" は全一致・list は要素のいずれか）
3. override_common: true の行が【マッチし、かつガードが真】になった時点で、その行を採る。
   同じ event を持つ layer:0 の行は以後いっさい評価しない
   （★ ガード評価を省くと、T-OPC-05 のようにガード付きの override 行が
      MOTOR 項目実行中でも C-07 を隠してしまい、物理 E-Stop が効かなくなる）
4. それ以外は、マッチしてガードが真の最初の行を採る
5. reject: true の行を採った場合は accepted=False とその行の reject_reason_key を返す
6. どの行にも当たらなければ accepted=False, reject_reason_key="not_allowed"
```

**「同じ `(mode, state, event)`」という包含関係で定義しない。**
`C-01` は `(*, *, ui.jog.hold)`、`T-MANUAL-01` は `(MANUAL, PAUSE, ui.jog.hold)` で
両者は「同じ」ではないため、旧表現では実装者が解釈できなかった。
**「override 行がマッチしたら共通行を見ない」という手続きに直した。**

### 3.2 実行時解決トークン

| トークン | 解決 | 使える列 |
| --- | --- | --- |
| `=` | 変更しない | `to_mode` / `to_state` |
| `$initial` | `attributes[to_mode].initial_state` | `to_state` |
| `$resume_run` | `attributes[mode].run_state` | `to_state` |
| `$resume_state` | `attributes[mode].resume_state` | `to_state` |
| `$pause_unless_prep` | 現在の `state` が `attributes[mode].prep_states` に含まれれば `state`（不変）、そうでなければ `PAUSE`。**「走っていないものは止められない」**（Spec-modes.md §3.1.2・§3.0-②）。`REPLAY` の準備 3 状態と `PREP` の地図作成中の状態がこれで `PAUSE` を回避する（`PREP/RETURN` は `PAUSE` に落とす。1b-1 SG-A7） | `to_state` |
| `$prev_mode` / `$prev_state` / `$prev_sub` | `ctx.prev_*` | 両方 |
| `$arg.<key>` | `ctx.arg[key]`。**`ui.goto` だけ §3.5 の写像を通す** | 両方 |

**解決順序**: `$arg` → `attributes` → `prev`。解決できなければ `validate()` が起動時に落とす。

### 3.3 effect の一覧

| effect | args | 実行するノード | 方式 |
| --- | --- | --- | --- |
| `set_jog` | `{on: bool}` | `th_state` 自身 | フラグ更新 |
| `latch_prev` | — | `th_state` 自身 | **`mode ∉ {ESTOP, CARRY}` のときだけ記録**（§7） |
| `clear_prev` | — | `th_state` 自身 | |
| `set_screen` | `{screen_id}` | `th_state` 自身 | ゾーン再計算 |
| **`mark_arrived`** | `{kind}` | `th_state` 自身 | `/system/state.last_event` に載せる。滞在する状態を作らない（[names](DetailedDesign-names.md) §3） |
| **`abort_check`** | — | `opcheck_runner` | 実行中の点検項目を中止する（`T-OPC-08`） |
| `set_target` | `{index, x, y}`（x・y は指示に無ければ null） | `person_tracker` | srv `~/select_target`。x・y があれば、受け取った時点の候補のうちその位置の人（`match_tol_m` 以内に 1 人だけ）の座標で呼ぶ（`candidate_index=-1`）。誰もいない・2 人いる・候補が古いときは呼ばない |
| `clear_selection` | — | `person_tracker` | srv `~/reset_tracking` |
| `face_target` | — | `follow_runner` | 状態を見て自動（サービス不要） |
| `open_window` / `close_window` | `{id: "W-1".."W-6"}` | WebUI | `/system/state` の表示で伝える |
| `guide` | `{key, detail?}` | WebUI | 同上（W-3）。`detail` は理由の文（任意。A-11 `T-PREP-20` が `$arg.reason` で渡す） |
| `ask_save_if_unsaved` / `ask_save` | `{route_id?}`（`_teach_route` ラッチから補完。1b-7） | WebUI | W-4 |
| `enable_main_menu` | — | WebUI | |
| `show_resume` | — | WebUI | W-2 |
| `restart_control_stack` | — | `connectivity_checker` | プロセス再起動 |
| `start_record` / `resume_record` / `finalize_route` | `{route_id?}` | `route_recorder` | srv |
| **`discard_route`** | — | **`route_recorder`** | 開いている記録を保存せず捨てる（`T-IDLE-02`。1b-7） |
| `load_route` | `{route_id, reverse?}` | `replay_runner` | srv。`reverse` は再開（`C-09c-localize`／`C-11-localize`）のときだけ載る（機体側のいまの向きを保つ）。経路の選択では載せず、`replay_runner` が機体の位置から決める（D130） |
| `set_replay_direction` | `{reverse}` | `replay_runner` | 位置を探し直さずに向きを変える。`true`＝始点へ（`T-REPLAY-15`） |
| `relocalize_direction` | `{reverse}` | `replay_runner` | 反対の端のまわりで位置を探し直し、合ったときだけ位置と向きを替える（`T-REPLAY-16`） |
| `rotate_to_start_yaw` / `resume_path` | — | `replay_runner` | 状態で自動 |
| `widen_search` / `global_localize` | — | `replay_runner` | srv |
| `commit_map_patch` / `commit_venue_map` | — | `map_session` | srv `/map_session/save` |
| `keep_all` | — | — | 何もしない（意図の明示）。**2026-09-10 以降どの遷移も参照しない**（`T-PREP-10` の inert 化で不要に。将来用に定義だけ残す） |
| `begin_two_point` | `{kind}` | `pin_registrar` | srv |
| `place_pin` | — | `pin_registrar` | srv |
| `reject_register` | — | `pin_registrar` | |
| `disable_jog_ui` / `enable_jog_ui` | — | WebUI ＋ **`jog_gate`** | §5.3 |
| `cancel_follow_path` / `resume_follow_path` | — | `venue_navigator` | アクション操作 |
| `replan` | `{goal_seq, from_mode}`（試験場内の移動モードのとき `state_manager` が添える） | `venue_navigator` | 経路の引き直し |
| `change_goal` | `{kind, panel_id, goal_seq, from_mode}` | `venue_navigator` | 塞がれている間の行き先の入れ替え（`SM-3.1.2-164`） |
| `start_monitor` | `{item}` | `opcheck_runner` | srv `/opcheck/run_item` |
| `offer_calib` / `offer_opcheck` | `{item}` | WebUI | 導線を出す |
| `record_result` | `{item, result}` | `opcheck_runner` | |
| `feed_check_input` | `{pressed: bool}` | `opcheck_runner` | |
| `begin_wizard` / `run_measurement` / `build_preview` / `apply_and_verify` / `commit_calib` / `revert_calib` / `discard_calib` | `{item}` | `calib_runner` | srv |

**`th_state` は effect を `/system/state.pending_effects` に載せず、各ノードへサービスで送る。**
宛先は上表が正。**UI 向けの effect だけは `/system/state` に載せて配る**（W-n の開閉・案内キー）。

### 3.4 `spec_ref` は行番号ではなく ID で書く

正本 `Spec-modes.md` §3.1.1 / §3.1.2 の表に **ID 列がある**（`SM-3.1.1-01` / `SM-3.1.2-034`）。
行番号を使うと、正本を 1 行編集した瞬間に全 `spec_ref` がずれる。

> **2026-08-16**: 正本への ID 列追加は**完了した**（[open](DetailedDesign-open.md) §3 A-1）。
> 正本側の規約は「**欠番にしても ID を再利用しない**」。`WP-STATE-01` の着手前提条件は解けた。

テストが正本を読む経路も決めておく: `th_testing` の `conftest.py` が
`docs/plan/spec/Spec-modes.md` をリポジトリルートからの相対パスで開く
（colcon の install space には入らないので `--symlink-install` 前提。CI では repo root を渡す）。

### 3.5 `ui.goto` の `kind` → モード写像

| `arg.kind` | モード |
| --- | --- |
| `PANEL` | `PANEL_NAV` |
| `HOME` | `HOME_NAV` |
| `SUMMON` | `SUMMON` |

`to_mode: $arg.kind` はこの表を通してから解決する。**`PANEL` というモードは存在しない。**

---

## 4. 遷移表

### 4.1 共通（`layer: 0`）— `Spec-modes.md` §3.1.1 ＋ §4.1

| id | mode | state | event | guard | to_mode | to_state | effects |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **`C-01-working`** | `AT_PANEL` | `WORKING` | `ui.jog.hold` | **`working`** | — | — | **`reject: true`**（`working_in_progress`）。**`override_common`**（8-g P2。停止命令の間はジョグを受け付けない。`C-01` より先に落とす） |
| `C-01` | `*` | `*` | `ui.jog.hold` | `jog_allowed` | `=` | `$pause_unless_prep` | `set_jog{on:true}` |
| `C-02` | `*` | `PAUSE` | `sys.jog_lease_expired` | — | `=` | `PAUSE` | `set_jog{on:false}` |
| `C-03` | `*` | `*` | `fault.recoverable` | `fault_stops_mode` | `=` | `$pause_unless_prep` | `open_window{id:W-1}` |
| `C-04` | `*` | `PAUSE` | `ui.resume_yes` | **`resume_run_available`**（`fault_cleared` ＋ `run_state` が null でない。SG-B22） | `=` | `$resume_run` | `close_window{id:W-1}` |
| `C-05` | `*` | `PAUSE` | `ui.resume_no` ／ `ui.resume_ack` | **`resume_state_available`**（`fault_cleared` ＋ `resume_state` が null でない。SG-B22） | `=` | **`$resume_state`** | `close_window{id:W-1}` |
| **`C-06a`** | `*` | `*` | `fault.critical` | — | `ESTOP` | `NONE` | `latch_prev`, **`set_jog{on:false}`**（1b-2 追補。ESTOP をまたいで `jog_active` を残さない） |
| **`C-06r`** | `CARRY` | `NONE` | `ui.estop.press` | — | — | — | **`reject: true`**（`reject_reason_key: estop_disabled_in_carry`）。**`C-06b` より上の行に置く**（§3.1 規則 1 は記載順に走査する） |
| **`C-06b`** | `*` | `*` | `ui.estop.press` | `estop_ui_allowed` | `ESTOP` | `NONE` | `latch_prev`, **`set_jog{on:false}`**（同上） |
| `C-07` | `*` | `*` | `hw.estop.press` | `not_checking_estop` | `CARRY` | `NONE` | `latch_prev`, **`set_jog{on:false}`**（同上。手押し中に stale の jog を残さない）, `open_window{id:W-2}` |
| `C-08` | `*` | `*` | `ui.finish` | **`can_finish`** | `IDLE` | `NONE` | `ask_save_if_unsaved`, `clear_prev` |
| `C-09` | `ESTOP` | `NONE` | `ui.estop.release` | `estop_resume_prev` | `=` | `=` | `show_resume` |
| **`C-09b-init`** | `ESTOP` | `NONE` | `ui.estop.release` | **`estop_prev_is_init`**（押下前 `INIT`。SG-A5。`C-09b` より前に置く） | `INIT` | `CHECK` | `clear_prev` |
| `C-09b` | `ESTOP` | `NONE` | `ui.estop.release` | `no_critical_fault` | `IDLE` | `NONE` | `clear_prev` |
| **`C-09c-summon`** | `ESTOP` | `NONE` | `ui.resume_yes` | **`estop_prev_is_summon`** | `SUMMON` | `POINT` | `clear_prev`, `close_window{id:W-1}`, `enable_jog_ui`, `begin_two_point{kind:SUMMON}` |
| **`C-09c-at-panel-working`** | `ESTOP` | `NONE` | `ui.resume_yes` | **`estop_prev_is_at_panel_working`**（8-g P2。押下前が `AT_PANEL/WORKING`） | `AT_PANEL` | `WORKING` | `clear_prev`, `close_window{id:W-1}` |
| **`C-09c-at-panel`** | `ESTOP` | `NONE` | `ui.resume_yes` | **`estop_prev_is_at_panel`** | `AT_PANEL` | `IDLE_P` | `clear_prev`, `close_window{id:W-1}` |
| **`C-09c-at-home`** | `ESTOP` | `NONE` | `ui.resume_yes` | **`estop_prev_is_at_home`** | `AT_HOME` | `IDLE_H` | `clear_prev`, `close_window{id:W-1}` |
| **`C-09c-opcheck`** | `ESTOP` | `NONE` | `ui.resume_yes` | **`estop_prev_is_opcheck`** | `OPCHECK` | `LIST` | `clear_prev`, `close_window{id:W-1}`, `abort_check` |
| **`C-09c-calib`** | `ESTOP` | `NONE` | `ui.resume_yes` | **`estop_prev_is_calib`** | `CALIB` | `LIST` | `clear_prev`, `close_window{id:W-1}`, `discard_calib{item}` |
| **`C-09c-prep-return`** | `ESTOP` | `NONE` | `ui.resume_yes` | **`estop_prev_is_prep_return`**（`PREP/RETURN` → `PREP/PAUSE`。1b-1 SG-A7） | `PREP` | `PAUSE` | `clear_prev`, `close_window{id:W-1}` |
| **`C-09c-prep`** | `ESTOP` | `NONE` | `ui.resume_yes` | **`estop_prev_is_prep`** | `PREP` | `$prev_state` | `clear_prev`, `close_window{id:W-1}` |
| **`C-09c-running`** | `ESTOP` | `NONE` | `ui.resume_yes` | **`estop_prev_was_running`**（押下前が走行中、または BLOCKED／ALIGN。2026-10-22） | `$prev_mode` | `PAUSE` | `clear_prev`, `close_window{id:W-1}` |
| **`C-09c-confirm`** | `ESTOP` | `NONE` | `ui.resume_yes` | **`estop_prev_is_follow_confirm`** | `FOLLOW` | `CONFIRM` | `clear_prev`, `close_window{id:W-1}`, `face_target` |
| **`C-09c-localize`** | `ESTOP` | `NONE` | `ui.resume_yes` | **`estop_prev_is_replay_localize`** | `REPLAY` | `LOCALIZE` | `clear_prev`, `close_window{id:W-1}`, `load_route{id,reverse}` |
| **`C-09c-generic`** | `ESTOP` | `NONE` | `ui.resume_yes` | `estop_resume_prev` | `$prev_mode` | `$prev_state` | `clear_prev`, `close_window{id:W-1}` |
| `C-09d` | `ESTOP` | `NONE` | `ui.resume_no` | **`fault_cleared_and_ui_released`**（SG-A5。`C-09f` と同じ） | `IDLE` | `NONE` | `clear_prev`, `close_window{id:W-1}` |
| **`C-09f`** | `ESTOP` | `NONE` | `ui.resume_ack` | **`fault_cleared_and_ui_released`** | `IDLE` | `NONE` | `clear_prev`, `close_window{id:W-1}` |
| `C-10` | `CARRY` | `NONE` | `hw.estop.release` | — | `=` | `=` | `show_resume` |
| **`C-11-summon`** | `CARRY` | `NONE` | `ui.carry_resume` | **`carry_prev_is_summon`** | `SUMMON` | `POINT` | `clear_prev`, `close_window{id:W-2}`, `enable_jog_ui`, `begin_two_point{kind:SUMMON}` |
| **`C-11-at-panel-working`** | `CARRY` | `NONE` | `ui.carry_resume` | **`carry_prev_is_at_panel_working`**（8-g P2。押下前が `AT_PANEL/WORKING`） | `AT_PANEL` | `WORKING` | `clear_prev`, `close_window{id:W-2}` |
| **`C-11-at-panel`** | `CARRY` | `NONE` | `ui.carry_resume` | **`carry_prev_is_at_panel`** | `AT_PANEL` | `IDLE_P` | `clear_prev`, `close_window{id:W-2}` |
| **`C-11-at-home`** | `CARRY` | `NONE` | `ui.carry_resume` | **`carry_prev_is_at_home`** | `AT_HOME` | `IDLE_H` | `clear_prev`, `close_window{id:W-2}` |
| **`C-11-opcheck`** | `CARRY` | `NONE` | `ui.carry_resume` | **`carry_prev_is_opcheck`** | `OPCHECK` | `LIST` | `clear_prev`, `close_window{id:W-2}`, `abort_check` |
| **`C-11-calib`** | `CARRY` | `NONE` | `ui.carry_resume` | **`carry_prev_is_calib`** | `CALIB` | `LIST` | `clear_prev`, `close_window{id:W-2}`, `discard_calib{item}` |
| **`C-11-prep-return`** | `CARRY` | `NONE` | `ui.carry_resume` | **`carry_prev_is_prep_return`** | `PREP` | `PAUSE` | `clear_prev`, `close_window{id:W-2}` |
| **`C-11-prep`** | `CARRY` | `NONE` | `ui.carry_resume` | **`carry_prev_is_prep`** | `PREP` | `$prev_state` | `clear_prev`, `close_window{id:W-2}` |
| **`C-11-running`** | `CARRY` | `NONE` | `ui.carry_resume` | **`carry_prev_was_running`**（押下前が走行中、または BLOCKED／ALIGN。2026-10-22） | `$prev_mode` | `PAUSE` | `clear_prev`, `close_window{id:W-2}` |
| **`C-11-confirm`** | `CARRY` | `NONE` | `ui.carry_resume` | **`carry_prev_is_follow_confirm`** | `FOLLOW` | `CONFIRM` | `clear_prev`, `close_window{id:W-2}`, `face_target` |
| **`C-11-localize`** | `CARRY` | `NONE` | `ui.carry_resume` | **`carry_prev_is_replay_localize`** | `REPLAY` | `LOCALIZE` | `clear_prev`, `close_window{id:W-2}`, `load_route{id,reverse}` |
| **`C-11-generic`** | `CARRY` | `NONE` | `ui.carry_resume` | `carry_resume_prev`（`IDLE` も復帰可能） | `$prev_mode` | `$prev_state` | `clear_prev`, `close_window{id:W-2}` |
| `C-12` | `CARRY` | `NONE` | `ui.finish` | `hw_released` | `IDLE` | `NONE` | `clear_prev` |
| `C-13` | `IDLE` ／ `MANUAL` | `*` | `ui.enter_mode` | `mode_entry_allowed` | `$arg.mode` | `$initial` | — |
| `C-14` | `*` | `*` | `ui.screen` | — | `=` | `=` | `set_screen{screen_id}` |
| **`C-16`** | `*` | `*` | `sys.presence_lost` | **`presence_stops_mode`**（走行中だけ真。`state_core.is_driving` に束縛。1b-1 SG-A12） | `=` | `PAUSE`（`PREP/RETURN` では `PREP/PAUSE`） | `open_window{id:W-1}` |
| **`C-17`** | `*` | `*` | `sys.depth_camera_lost` | **`depth_loss_stops_mode`**（自律走行中と `BLOCKED` だけ真。`state_core.is_autonomous_driving` に束縛。DC-6） | `=` | `PAUSE` | `open_window{id:W-1}` |
| **`C-15`** | `IDLE` | `NONE` | `ui.goto` | `goto_allowed` | **`$arg.kind`**（§3.5） | `$initial` | — |

**`C-06r` / `C-09f` / `C-15` は新設。**それぞれ次の穴を塞ぐ。

**`C-09b-init` / `C-09c-*`（12 行）/ `C-09d` のガード変更は 1b-2（2026-10-05。SG-A3・SG-A5）。**
`C-09c` の `PAUSE` 固定では、確認・位置合わせ・2 点指示を飛ばして走り出せた
（SG-A2・SG-A3）。戻り先は §6 の「異常解決後の復帰」列に従う。
`C-09b-init` が無いと起動中の非常停止で疎通確認を飛ばして `IDLE` に入れた（SG-A5）。
`C-09d` が無条件だと重大フォルト継続中・押下中に `IDLE` へ抜けられた（SG-A5）。

**`C-11` の 12 行分割は 2026-10-14（T-2 ③）。**`C-11` 単行では押下前の状態そのものへ
戻していたため、走行中に押して再開すると即座に走り出した。`C-09c-*` と同じ
§6「異常解決後の復帰」列へ戻す（走行中なら `PAUSE`）。ガードの土台は `C-11` と同じ
2 項（`carry_*_ok`。回復フォルト継続中も受理し、受理条件を変えない）。
閉じる窓は `W-2`。`C-11-generic` は `IDLE` も復帰可能（`C-09c-generic` と違う）。

| 行 | 塞ぐ穴 |
| --- | --- |
| `C-06a` / `C-06b` | **1 行にまとめると `CARRY` 中の重大フォルトまで拒否される。**`estop_ui_allowed` は UI 起因にだけ掛けるガードなので、事象ごとに行を割る |
| `C-06r` | **`CARRY` 中の UI 非常停止を受理して `prev_*` を `CARRY` に上書きし、復帰先を壊していた**（`F-26`）。`layer: 0` で `C-06b` より先に置く |
| `C-09f` | **`fault.critical` で入った `ESTOP` から出る行が無く、トラップ状態だった**（`ui.estop.release` は UI ボタンを押していないので来ない）。**あわせて `attributes.yaml` の `ESTOP` を `resume: ack_only` / `resume_state: NONE` にし、W-1 に「確認」を出す**（`resume: none` のままだと UI が選択肢を出さず、この行を起こせない） |
| `C-11` | **重大フォルトが継続していても押下前のモードへ戻れてしまった。**重大フォルトが消えていないうちは元のモードへ戻さない（`Spec-safety.md` §3.5.2）に反する |
| `C-15` | **試験画面（S-21）から `PANEL_NAV` / `SUMMON` / `HOME_NAV` に入る行が無く、試験を開始できなかった**（`Spec-modes.md` §4.2「行き先を選んだ時点で入る」） |

**`latch_prev` は `mode ∈ {ESTOP, CARRY}` のときは記録しない**（§3.3）。
`ESTOP` 中の物理押下・`CARRY` 中の重大フォルトで復帰先が壊れるのを防ぐ。

**`ESTOP`／`CARRY` に入るときは `jog_active` を落とす**（`C-06a`／`C-06b`／`C-07` の
`set_jog{on:false}`。1b-2 追補）。入れないと、ジョグ中に押した非常停止のリースが
`ESTOP` 中に満了せず（`sys.jog_lease_expired` は `ESTOP`／`NONE` ではどの行にも当たらない）、
復帰先で stale の `jog_active` が残る。復帰後に触れれば通常どおりリースが始まる。

### 4.1.1 ガードの定義（**全 45 件**。1b-2 で 14 件、1b-1 SG-A12 で 1 件追加）

**`guards.py` の述語は `(mode, state, ctx)` の 3 引数を取る。**「参照する `Context`」列に
**`mode` / `state` と書いてあるものは第 1・第 2 引数**を読む（`Context` にこの 2 つは無い）。

**`guards.py` の実装はこの表が正。**`Context` のフィールドだけで判定できること。

| ガード | 真になる条件 | 参照する `Context` |
| --- | --- | --- |
| `jog_allowed` | 下の除外表のいずれにも当たらない | **`mode`, `state`**（除外表は両方を見る） |
| `fault_stops_mode` | 下の表で true（`PREP` は `RETURN` 中と `PREP/PAUSE` 以外 false。1b-1 SG-A7。**`TEACH_*` の `SAVED` は false**。1b-7 SG-B11） | `fault_type`, **`mode`**, **`state`** |
| `fault_cleared` | `not fault_active` | `fault_active` |
| `fault_cleared_and_ui_released` | `not fault_active and not ui_estop and not hw_estop` | 同上 |
| `estop_ui_allowed` | `mode != "CARRY"` | **`mode`** |
| `not_checking_estop` | `not (mode == "OPCHECK" and check_item == "ESTOP")` | `check_item`, **`mode`** |
| `checking_estop_item` | `mode == "OPCHECK" and check_item == "ESTOP"` | `check_item`, **`mode`** |
| `no_critical_fault` | `fault_severity != "CRITICAL"` | `fault_severity` |
| `hw_released` | `not hw_estop` | `hw_estop` |
| **`hw_released_and_no_critical`** | `not hw_estop and fault_severity != "CRITICAL"` | `hw_estop`, `fault_severity` |
| **`carry_resume_prev` / `carry_prev_is_*`（12 件）** | `carry_*_ok`（上と同値）＋押下前モード・状態の振り分け（`C-09c` の `estop_*` と同型。8-g P2 の `carry_prev_is_at_panel_working` を含む） | `hw_estop`, `fault_severity` |
| **`leash_slack`** | `not leash_taut` | `leash_taut` |
| **`can_finish`** | `mode not in {"ESTOP"}` かつ（`mode != "CARRY"` または `not hw_estop`） | `hw_estop`, **`mode`** |
| `mode_entry_allowed` | `mode_entry.yaml` が許し、かつ前提条件（§`DetailedDesign-transit.md` §0.4）を満たす | `route_ids`, `flags`, `leash_present`, `camera_present` |
| `goto_allowed` | `not flags["working"]` かつ `kind == "PANEL"` なら該当ピンが存在 | `flags`, `pin_kinds`, `arg` |
| ~~`not_working`~~ | `not flags["working"]` | **どの行からも参照されていない。**`T-ATP-05` は `goto_allowed` を使う → **削除する**（28 → 27 件） |
| `candidate_exists` | `candidate_count > 0` | `candidate_count` |
| `target_selected` | `target_selected` | 同名 |
| `target_confident` | `target_selected and target_confident` | 同 |
| `route_arg_valid` | `arg["id"] in route_ids` または `arg.get("new") is True` | `route_ids`, `arg` |
| `route_exists` | `arg["id"] in route_ids` | 同 |
| `replay_direction_valid` | `route_loaded and arg["reverse"] が真偽値`（D130） | `route_loaded`, `arg` |
| `replay_direction_correction` | `replay_direction_valid and arg["reverse"] != route_reverse and route_robot_end == (start if arg["reverse"] else end)`（SM-3.1.2-163） | `route_reverse`, `route_robot_end`（`/route/status`） |
| `home_pin_exists` | `"HOME" in pin_kinds` | `pin_kinds` |
| `map_update` | `flags["map_update"] and map_update_available` | `flags`, **`map_update_available`** |
| `line_visible` | `line_visible` | 同名 |
| `leash_taut` | `leash_taut` | 同名 |
| `preview_sane` | `calib_preview_sane` | 同名 |
| `check_result_ok` | `check_result == "OK"` | `check_result` |
| `ng_and_calibrable` | `check_result == "NG" and check_item in {"IMU","LIDAR"}` | 同 |
| `ng_and_not_calibrable` | `check_result == "NG" and check_item in {"ESTOP","MOTOR"}` | 同 |
| `estop_resume_prev` | `not fault_active and severity != CRITICAL and not hw_estop and prev_mode ∉ {"",INIT,IDLE,ESTOP,CARRY}` | `fault_active`, `fault_severity`, `hw_estop`, `prev_mode` |
| **`estop_prev_is_init`** | 上の3項（`hw_estop` を問わない。`INIT/CHECK` に戻れば `T-INIT-03` が留める）`and prev_mode == "INIT"` | `fault_active`, `fault_severity`, `prev_mode` |
| **`estop_prev_is_summon`／`_at_panel`／`_at_home`／`_opcheck`／`_calib`** | 上の3項 `and prev_mode == {SUMMON／AT_PANEL／AT_HOME／OPCHECK／CALIB}`（1b-2。§6 の右列への振り分け） | 同上＋`hw_estop` |
| **`estop_prev_is_at_panel_working`** | 上の3項 `and prev_mode == "AT_PANEL" and prev_state == "WORKING"`（8-g P2。`C-09c-at-panel-working`。`C-09c-at-panel` より前に置く） | 同上＋`prev_state` |
| **`estop_prev_is_prep_return`** | 上の3項 `and prev_mode == "PREP" and prev_state == "RETURN"`（`PREP/PAUSE` へ。1b-1 SG-A7） | 同上＋`prev_state` |
| **`estop_prev_is_prep`** | 上の3項 `and prev_mode == "PREP" and prev_state != "RETURN"` | 同上 |
| **`estop_prev_was_running`** | 上の3項 `and prev_state == ESTOP_RESUME_RUN[prev_mode]`（走行中の 9 モード。`attributes.yaml` の `run_state` の転記。一致は test で縛る） | 同上 |
| **`estop_prev_is_follow_confirm`** | 上の3項 `and (FOLLOW, CONFIRM)`（`face_target` を再実行） | 同上 |
| **`estop_prev_is_replay_localize`** | 上の3項 `and (REPLAY, LOCALIZE)`（`load_route` を再実行。引数はノードがラッチ） | 同上 |
| **`resume_run_available`** | `not fault_active and mode ∉ {AT_PANEL,AT_HOME,OPCHECK,CALIB}`（SG-B22。`C-04` の `None` 対策） | `fault_active`, **`mode`** |
| **`resume_state_available`** | `not fault_active and mode != "PREP"`（SG-B22。`C-05` の `None` 対策） | `fault_active`, **`mode`** |
| **`presence_stops_mode`** | `is_driving(mode, state, attributes, flags["jog_active"])`（走行中だけ真。`C-16`。1b-1 SG-A12） | **`mode`**, **`state`**, `flags` |

> **改名**: `ok` → **`check_result_ok`**。「何が ok なのか読めない」ため。

**`C-01` のガード `jog_allowed` が false になる条件**（`Spec-modes.md` §3.1.1 の除外）:

| 除外 | 理由 |
| --- | --- |
| `mode ∈ {INIT, IDLE, ESTOP, CARRY, OPCHECK, CALIB}` | 駆動が切れている、状態を持たない、または手順そのものが動きを規定している。**`IDLE` は `Spec-modes.md` §6 属性表で「ジョグ介入 不可」**（入れると `IDLE/PAUSE` という未定義状態が生まれる） |
| `mode == SUMMON and state == WAIT_CLEAR` | **ゲートが止めている状況で機体を動かさない**（`F-28` の除外） |
| **`mode ∈ {MANUAL, TEACH_MANUAL}`** | **スティックそのものが走行操作である**（`F-31`） |

**`PREP` はジョグ自体は許可する**（`jog_allowed` は true）が、`C-01` の `to_state` が
`$pause_unless_prep` で、`prep_states` に地図作成中の状態（`MAPPING`／`REGISTER`／
`EDIT`／`SAVED`）を列挙しているため **`RETURN` 以外では `PAUSE` に落ちない**
（ジョグ＝地図作成のための連れ回しであって「一時停止すべき走行」ではない。`Spec-modes.md`
§3.0-②）。**`RETURN`（自動帰還）中だけ `PAUSE` に落とす**（1b-1 SG-A7）。

**`OPCHECK` / `CALIB` は `PAUSE` を持たない。**したがって `C-03`（回復フォルト → `PAUSE`）も
効かせない（`Spec-modes.md` §6「確認 1 択 → `LIST`」）。`PREP` は `RETURN` 中と
`PREP/PAUSE` 以外では `fault_stops_mode` が false を返すので `C-03` が
発火せず、状態も W-1 も動かさない（フォルトは独立したフォルト表示で操作者に伝わる）。ジョグ介入
（`C-01`）は `$pause_unless_prep` ＋ `prep_states` で状態を保つ。
**`IDLE` も同じ**（状態は `NONE` のみ）。

**`C-03` のガード `fault_stops_mode`**:

| 条件 | 結果 |
| --- | --- |
| `fault_type == "PERSON_TRACKER_LOST"` かつ `mode ∉ {FOLLOW, TEACH_FOLLOW, SUMMON}` | **false**（`PAUSE` にしない） |
| `fault_type == "PERSON_TRACKER_LOST"` かつ `mode == PREP` | **false**（登録を拒否するだけ・`C-15`） |
| **`mode ∈ {IDLE, INIT, OPCHECK, CALIB}`** | **false。**`PAUSE` を持たないモードなので落とせない（§4.1.1 末尾） |
| **`mode == PREP` かつ `state != RETURN`** | **false。**地図作成中は `C-03` の対象外（`PREP/PAUSE` を含む。SG-A7） |
| それ以外 | true |

`OPCHECK` / `CALIB` は代わりに `T-OPC-08` / `T-CAL-08` が `LIST` へ落とす（回復フォルトのみ）。

**`C-04` の `$resume_run`**: モードごとの「走行状態」。`attributes.yaml` の `run_state` を引く
（`FOLLOW`→`RUN`、`TEACH_*`→`REC`、`PANEL_NAV`→`NAV` …）。
属性表で `resume: ack_only` のモード（`MANUAL` / `TEACH_MANUAL` / `SUMMON` / `OPCHECK` / `CALIB`）では
`ui.resume_yes` 自体を UI が出さない（§7）。

### 4.2 モード内（`layer: 10`）— `Spec-modes.md` §3.1.2

`Spec-modes.md` §3.1.2 は **102 行**（`SM-3.1.2-001`〜`-102`。2026-08-16 に
[open](DetailedDesign-open.md) §3 A-1 / A-2 を反映して 75 行から増え、
**2026-08-17 に A-13（地図の書き足し 4 行・`-099`〜`-102`）でさらに増えた**）。
**「A／B」と併記されている契機を 1 行 1 事象に割る**と詳細設計側は **110 行**になる。

**行数は主張ではなく機械的に数える。**§11 のテスト 2（正本 → 詳細の欠落）と
**テスト 2r（詳細 → 正本の過剰）**の両方で突き合わせる。
片方向だけだと**正本に無い遷移を足したことに気づけない**
（`Spec-open.md` §7.1 手順 6 が禁じている）。

**`to_mode` 列を持つのは、モードを跨ぐ行があるモードの表だけ**
（`INIT` / `TEACH_*` / `PANEL_NAV` / `AT_PANEL` / `SUMMON` / `HOME_NAV` / `OPCHECK` / `CALIB`）。
それ以外の表は `to_mode` を省略し、すべて `=` とみなす。§4.3 に索引がある。

**`spec_ref` はここには書かない。**`transitions.yaml` の各行に持たせる
（表に列を足すと読めなくなるため）。**値は正本の ID**（§3.4）。
**正本への ID 列追加は完了済み**（[open](DetailedDesign-open.md) §3 A-1・2026-08-16）なので、
`WP-STATE-01` は `spec_ref` の実値を入れた状態で着手できる。

#### `INIT`

| id | state | event | guard | to_mode | to_state | effects |
| --- | --- | --- | --- | --- | --- | --- |
| `T-INIT-01` | `CHECK` | `evt.link_ok` | — | `IDLE` | `NONE` | `enable_main_menu` |
| `T-INIT-02` | `CHECK` | `sys.link_timeout` | — | `=` | `=` | `restart_control_stack` |
| `T-INIT-03` | `CHECK` | `hw.estop.press` | — | `=` | `=` | `guide("estop_held_at_boot")` — **`C-07` を打ち消す**（`override_common`） |

`T-INIT-03` は `CL-B-6`（起動時に押されたまま）。`CARRY` へ落とすと運用開始の案内が出せない。

#### `FOLLOW`

| id | state | event | guard | to_state | effects |
| --- | --- | --- | --- | --- | --- |
| `T-FOLLOW-01` | `SELECT` | `ui.select_target` | `candidate_exists` | `SELECT` | `set_target` |
| `T-FOLLOW-02` | `SELECT` | `evt.auto_selected` | — | `SELECT` | `set_target` |
| `T-FOLLOW-03` | `SELECT` | `ui.confirm` | `target_selected` | `CONFIRM` | `face_target` |
| `T-FOLLOW-04` | `CONFIRM` | `ui.run` | `target_confident` | `RUN` | — |
| `T-FOLLOW-05` | `RUN` | `ui.stop` | — | `PAUSE` | — |
| `T-FOLLOW-06` | `RUN` / `CONFIRM` / `PAUSE` | `evt.target_lost` | — | `SELECT` | `clear_selection`, `guide{key:...}` |
| `T-FOLLOW-07` | `PAUSE` | `ui.run` | `target_selected` | `RUN` | — |

`T-FOLLOW-07` は `C-01`（ジョグで `PAUSE` に落ちる）と
`Spec-modes.md` §8「再開は試験員が改めて『走行』を押す」から必要。
**正本 `Spec-modes.md` §3.1.2 に反映済み**（§9-(g) ／ `Spec-open.md` F-35）。

#### `MANUAL`

| id | state | event | guard | to_state | `override_common` |
| --- | --- | --- | --- | --- | --- |
| `T-MANUAL-01` | `PAUSE` ／ **`RUN`** | `ui.jog.hold` | — | `RUN` | **`true`** |
| `T-MANUAL-02` | `RUN` | `sys.jog_lease_expired` ／ `ui.stop` | — | `PAUSE` | `false` |

> **`override_common` は行の属性であって、モードの属性ではない**（§3・§3.1 規則 3）。
> **打ち消すのは `T-MANUAL-01` が `ui.jog.hold` に対して `C-01` を、それだけ。**
>
> **モード単位のフラグとして実装してはいけない。**そうすると `MANUAL` / `TEACH_MANUAL` で
> `layer: 0` が丸ごと無視され、**`C-06a`（重大フォルト → `ESTOP`）と `C-07`（物理 E-Stop → `CARRY`）が
> 効かなくなる**——手動走行中だけ安全チェーンの層 1・2 が消える。
> §4.2 の `CALIB` の囲みが禁じている状態そのものである。

**`T-MANUAL-01` は `RUN` からの自己ループを含む。**
リースは 5 Hz 以上で送り続けるので、`PAUSE` 発だけにすると
**`RUN` 中の毎秒 5 回の `ui.jog.hold` がすべて `not_allowed` で拒否される。**

**あわせて規則を 1 つ置く**:

> **リース時刻の更新は、遷移の採否と独立に行う。**
> `th_state` は `ui.jog.hold` を受け取った時点で `last_jog_ms` を更新し、
> そのあとで `step()` に渡す。`accepted=false` でもリースは延びる。

これが無いと、拒否された瞬間からリースが延びなくなり `jog_lease_ms` 後に必ず停止する。
`TEACH_MANUAL` の `REC` も同じ（**`T-TEACH-03M`** に `REC` 発の自己ループを含める）。
リース満了の見張りは `MANUAL/RUN` と `TEACH_MANUAL/REC`（`state_core.is_lease_run`）。

**教示（手動）の記録の用意**（`SM-3.1.2-012`）: `T-TEACH-01` で `state_manager` が `record_preparing` を立て、
`route_recorder` の `evt.record_ready`（同じ `prep_seq`）で下ろす。この事象は遷移表に流さない。
立っている間は `T-TEACH-03MX` が拒否し、`jog_gate` が指令を通さない（速度上限 `stop` は旋回を止めないため）。
`teach_not_started` は「`TEACH_MANUAL` で一度も `REC` に入っていない」。

#### `TEACH_FOLLOW` ／ `TEACH_MANUAL`

| id | mode | state | event | guard | to_state | effects |
| --- | --- | --- | --- | --- | --- | --- |
| `T-TEACH-01` | `TEACH_MANUAL` | `ROUTE_SEL` | `ui.route_select` | `route_arg_valid` | **`PAUSE`** | `start_record`（`prep_seq` を添える。`SM-3.1.2-012`） |
| **`T-TEACH-01FX`** | `TEACH_FOLLOW` | `ROUTE_SEL` ／ `CONFIRM` | `ui.route_select` | `target_not_selected` | **拒否**（`no_target_selected`。`-01F` より先） | — |
| **`T-TEACH-01F`** | `TEACH_FOLLOW` | `ROUTE_SEL` ／ `CONFIRM` | `ui.route_select` | `route_arg_valid` | `REC` | `start_record` |
| **`T-TEACH-02L`** | `TEACH_MANUAL` | `REC` | `sys.jog_lease_expired` | — | `PAUSE` | — （手を離した／通信途絶。`SM-3.1.2-165`） |
| **`T-TEACH-03MX`** | `TEACH_MANUAL` | `PAUSE` | `ui.jog.hold` | `teach_preparing` | **拒否**（`teach_preparing`。`-03M` より先） | — |
| **`T-TEACH-04X`** | `TEACH_MANUAL` | `PAUSE` | `ui.save` | `teach_not_started` | **拒否**（`teach_not_started`。`-04` より先） | — |
| **`T-TEACH-08X`** | `TEACH_MANUAL` | `FINISH` | `ui.save` | `teach_not_started` | **拒否**（`teach_not_started`。`-08` より先） | — |
| `T-TEACH-02` | 両方 | `REC` | `ui.stop` | — | `PAUSE` | — （**終点を確定しない**） |
| **`T-TEACH-03X`** | `TEACH_FOLLOW` | `PAUSE` ／ `CONFIRM_PAUSE` | `ui.run` | `target_not_selected` | **拒否**（`no_target_selected`。`-03` より先） | — |
| `T-TEACH-03` | `TEACH_FOLLOW` | `PAUSE` ／ `CONFIRM_PAUSE` | `ui.run` | — | `REC` | `resume_record`（一時停止は記録に残さない） |
| **`T-TEACH-03M`** | **`TEACH_MANUAL`** | `PAUSE` ／ **`REC`** | **`ui.jog.hold`** | — | `REC` | 同上。**S-13 に「走行」ボタンが無い**（`Spec-webui.md` §3.4）。**`REC` 発の自己ループを含む**（`T-MANUAL-01` と同じ理由。正本 `SM-3.1.2-015`） |
| `T-TEACH-04` | 両方 | `REC` ／ `PAUSE` ／ `CONFIRM_PAUSE` | `ui.save` | — | `SAVING` | `finalize_route` |
| **`T-TEACH-05`** | **`TEACH_FOLLOW`** | **`SAVED`** | **`ui.run`** | — | **拒否**（`reject: true`、`SAVED` のまま） | — |
| **`T-TEACH-05J`** | **`TEACH_FOLLOW`** | **`SAVED`** | **`ui.jog.hold`** | — | **拒否**（同上。`override_common`。`C-01` が `SAVED` → `PAUSE` へ動かすのを抑える） | — |
| **`T-TEACH-05M`** | **`TEACH_MANUAL`** | **`SAVED`** | **`ui.jog.hold`** | — | **拒否**（同上。`override_common`） | — |
| `T-TEACH-06` | 両方 | `*` | `evt.record_broken` | — | **§4.3 参照** | `ask_save` |
| **`T-TEACH-07`** | 両方 | `REC` ／ `PAUSE` ／ `CONFIRM_PAUSE` ／ `FINISH` | `ui.finish` | — | **`FINISH`**（保存の確認待ち。`override_common`。`C-08` より先） | `ask_save_if_unsaved`（D112・`SM-3.1.1-10`。記録は止めたまま保持） |
| **`T-TEACH-08`** | 両方 | `FINISH` | `ui.save` | — | `SAVING_EXIT` | `finalize_route`（W-4「保存して終了」。`SM-3.1.2-153`） |
| **`T-TEACH-09`** | 両方 | `FINISH` | `ui.discard` | — | `IDLE` | `discard_route`, `clear_prev`（W-4「破棄して終了」） |
| **`T-TEACH-10`** | 両方 | `FINISH` | `ui.finish_cancel` | — | `PAUSE` | —（W-4「やめる」。記録は残り続けられる） |
| **`T-TEACH-11`** | 両方 | `FINISH` | `ui.jog.hold` | — | **拒否**（`override_common`。理由 `teach_finish_pending`） | — |

| **`T-TEACH-12`** | 両方 | `SAVING` | `evt.route_saved`／`evt.route_saved_no_map` | — | `SAVED` | —（`SM-3.1.2-151`） |
| **`T-TEACH-13`** | 両方 | `SAVING_EXIT` | `evt.route_saved` | — | `IDLE` | `clear_prev`（`SM-3.1.2-153`） |
| **`T-TEACH-13N`** | 両方 | `SAVING_EXIT` | `evt.route_saved_no_map` | — | `SAVED` | —（地図の画像を残せなかった警告を見せる。`SM-3.1.2-153`） |
| **`T-TEACH-14`** | 両方 | `SAVING` | `evt.route_save_failed`／`sys.teach_save_timeout` | — | `PAUSE` | `guide{key:teach_save_failed}`（`SM-3.1.2-152`） |
| **`T-TEACH-14X`** | 両方 | `SAVING_EXIT` | 同上 | — | `FINISH` | 同上（W-4 は状態から出る） |
| **`T-TEACH-15`** | 両方 | `SAVING` ／ `SAVING_EXIT` | `ui.finish` | — | `SAVING_EXIT` | —（`override_common`。`C-08` より先。`SM-3.1.2-153`） |
| **`T-TEACH-16`** | 両方 | `SAVING` ／ `SAVING_EXIT` | `ui.run` ／ `ui.jog.hold` | — | **拒否**（理由 `teach_saving`。`override_common`） | —（`SM-3.1.2-154`） |
| **`T-TEACH-17`** | 両方 | `SAVING` ／ `SAVING_EXIT` | `evt.record_broken` | — | `=`（不変） | —（`T-TEACH-06` より先に拾う。`SM-3.1.2-154`） |

`TEACH_FOLLOW` だけの行（`WP-TRANSIT-04`・2026-12-15。`SM-3.1.2-156`〜`-159`）:

| id | state | event | guard | to_state | effects |
| --- | --- | --- | --- | --- | --- |
| `T-TEACH-20` | `ROUTE_SEL` ／ `CONFIRM` ／ `PAUSE` ／ `CONFIRM_PAUSE` | `ui.select_target` | `candidate_exists` | `=` | `set_target` |
| `T-TEACH-21` | 同上 | `evt.auto_selected` | — | `=` | `set_target` |
| `T-TEACH-22` | `ROUTE_SEL` | `ui.confirm` | `target_selected` | `CONFIRM` | `face_target` |
| `T-TEACH-23` | `PAUSE` | `ui.confirm` | `target_selected` | `CONFIRM_PAUSE` | `face_target` |
| `T-TEACH-24` | `CONFIRM` | `ui.stop` | — | `ROUTE_SEL` | — |
| `T-TEACH-24P` | `CONFIRM_PAUSE` | `ui.stop` | — | `PAUSE` | — |
| `T-TEACH-25` | `CONFIRM` | `ui.jog.hold` | — | `ROUTE_SEL` | `set_jog on`（`override_common`。`C-01` だと記録の無い `PAUSE` に落ちる） |
| `T-TEACH-26` | `CONFIRM` | `fault.recoverable` | `fault_stops_mode` | `ROUTE_SEL` | `open_window W-1`（`override_common`。`C-03` の代わり） |
| `T-TEACH-27` | `REC` ／ `PAUSE` ／ `CONFIRM_PAUSE` | `evt.target_lost` | — | `PAUSE` | `clear_selection`, `guide{key:target_lost}` |
| `T-TEACH-27C` | `CONFIRM` | `evt.target_lost` | — | `ROUTE_SEL` | 同上 |
| `T-TEACH-28` | `PAUSE` | `ui.resume_yes` | `target_not_selected` | `PAUSE` | `close_window W-1`, `guide{key:target_lost}`（`override_common`。`C-04` だと対象なしで `REC` に入る） |

非常停止・手押しの復帰: `CONFIRM` は `C-09c-teach-confirm`／`C-11-teach-confirm` で `ROUTE_SEL`
（`-generic` より前に置く）、`CONFIRM_PAUSE` は `ESTOP_RESUME_PAUSE_EXTRA` で `PAUSE`。
`CONFIRM` を `prep_states` に入れない（入れると、スティックや異常のあとも `CONFIRM` のままで向き続ける）。
`route_recorder` は `CONFIRM` → `ROUTE_SEL` では地図を作り直さない。

**`SAVING`／`SAVING_EXIT`（2026-12-15）**: 書き出しの成否は `route_recorder` が `/system/event` で返す
（成功 `evt.route_saved`・地図の画像なし `evt.route_saved_no_map`・失敗 `evt.route_save_failed`）。
**取りこぼしと非常停止・手押し中の完了に備え、`/system/state` が `SAVING*` の間は最後の結果を出し直す**
（`evt.record_broken` と同じ流儀）。`route_recorder` が落ちて何も返らないときは `state_manager` が
`teach_save_timeout_ms`（registry）で `sys.teach_save_timeout` を流す。回復フォルトは `fault_stops_mode` が
`SAVED` と同じく弾き、非常停止・手押しの復帰は `-generic` の行で押下前の状態へ戻る。
書き出し中の `route_recorder` は、次の教示の開始・地図の作り直し・破棄を書き出しの完了まで待たせるか無視する
（書き出し途中の記録を閉じたり、保存中の地図を消したりしない）。

**`FINISH`（D112・2026-11-30）**: 教示で記録（`REC`／`PAUSE`）があるときの「終了」は `C-08` の「先に `IDLE`」を通らず、
`FINISH` で W-4 の答えを待つ。`ROUTE_SEL`／`SAVED`（未保存の記録が無い。`SAVED` は書き出し完了後）は従来どおり `C-08` で即 `IDLE`。
`FINISH` 中の回復フォルトは `C-03` で `PAUSE`（`FINISH` は `prep_states` に無い）、非常停止の「戻る」は
`ESTOP_RESUME_PAUSE_EXTRA` で `PAUSE`（どちらも記録は残る）。`safety_monitor` の状態集合（`kModeStates`）にも載せる。

**`T-TEACH-05` / `-05J` / `-05M` は保存＝記録の確定（2026-10-04 ユーザー決定・`SG-B11`）。
`Spec-modes.md` `SM-3.1.2-017`／`-018` 改定に合わせ、旧 `→ REC ＋ resume_record` を
撤回した。拒否理由キーは `teach_saved_finalized`（§10）。`-05J` は `-017` の派生で、
`SM-3.1.2-017` の契機は「走行」だけだが `C-01` がスティックで `SAVED` を抜けて
`T-TEACH-03` 経由で `REC` に入る穴を塞ぐため（`Spec-transit.md` §3.2
「保存後のスティック操作は受け付けない」）。
**回復フォルトでも `SAVED` からは `PAUSE` に落とさない**（`fault_stops_mode` が
`TEACH_*`／`SAVED` を弾く。落とすと「はい」で `REC` に入るが recorder は閉じた
ままで、記録していないのに記録中になる。フォルトは独立した表示で伝わる）。**

`T-TEACH-05` / `-05J` / `-05M` は**正本 `Spec-modes.md` §3.1.2 に反映済み**
（`SM-3.1.2-017`／`-018`「拒否・`SAVED` のまま」。§9-(d) ／ `Spec-open.md` F-32）。
`T-TEACH-06` は `Spec-modes.md` §5「そのモードを続けられないときだけ `IDLE` へ落とす」の実体。
`evt.record_broken` を出すのは `route_recorder`（1b-7 SG-B18）。
記録フレームの姿勢を見て、途絶（`route_gap_timeout_ms`＝3000 ms。オドメトリ途絶・
自己位置喪失）か飛び（`route_jump_m`＝0.5 m。手押し・TF の飛び）でラッチし、
`/system/event` に出す。しきい値は `registry.yaml`（暫定値）。切れたら点の追加を
凍結する（切れ目以降を混ぜない）。教示系を抜けたらラッチを下ろす（W-4 が引き継ぐ）。

`TEACH_MANUAL` も同じく、**`T-TEACH-03M` と `T-TEACH-05M` の 2 行だけ** `override_common: true` にする
（`ui.jog.hold` に対して `C-01` を打ち消す）。**モード単位のフラグにしない**（上の囲みと同じ理由）。
`-05J` は `TEACH_FOLLOW` 側の同型（`SAVED` での `ui.jog.hold` に対して `C-01` を打ち消す）。
**`-03M` / `-05M` を分けたのは、手動系ではスティックが走行操作そのものだからである**
（§9-(j) ／ `Spec-open.md` F-38）。`ui.run` を `TEACH_MANUAL` に残すと、
**押せるボタンが存在しない遷移**が表に入る。

#### `IDLE`（W-4 の答え）

| id | state | event | guard | to_state | effects |
| --- | --- | --- | --- | --- | --- |
| **`T-IDLE-01`** | `NONE` | **`ui.save`** | — | `=`（不変） | **`finalize_route`**（W-4「はい」。1b-7） |
| **`T-IDLE-02`** | `NONE` | **`ui.discard`** | — | `=`（不変） | **`discard_route`**（W-4「いいえ」。1b-7） |

「終了」（`C-08`）や記録途切れ（`T-TEACH-06`）は `IDLE` へ抜けてから問うので、
答えは `IDLE` で受ける。ガードは付けない（記録が開いていなければ
`route_recorder` が無視するだけ。開閉の正本は recorder）。`spec_ref` は
`SM-3.1.1-10`（「未保存があれば保存可否を問う」の受け口）。

#### `REPLAY`

| id | state | event | guard | to_state | effects |
| --- | --- | --- | --- | --- | --- |
| `T-REPLAY-01` | `ROUTE_SEL` | `ui.route_select` | `route_exists` | `LOCALIZE` | `load_route` |
| `T-REPLAY-02` | `LOCALIZE` | `evt.localize_low` | — | `LOCALIZE` | `widen_search` |
| `T-REPLAY-03` | `LOCALIZE` | `ui.localize_global` | — | `LOCALIZE` | `global_localize` |
| `T-REPLAY-04` | `LOCALIZE` | `evt.localize_done` | — | `READY` | — |
| `T-REPLAY-05` | `READY` | `ui.run` | — | `RUN` | `rotate_to_start_yaw` |
| `T-REPLAY-06` | `RUN` | `ui.stop` | — | `PAUSE` | — |
| `T-REPLAY-07` | `PAUSE` | `ui.run` | — | `RUN` | `resume_path`（**再プランしない**） |
| `T-REPLAY-08` | `PAUSE` | `ui.save` | `map_update` | `SAVED` | `commit_map_patch` |
| `T-REPLAY-09` | `RUN` | `evt.arrived` | — | `PAUSE` | `guide("route_end")` |
| `T-REPLAY-10` | `SAVED` | `ui.run` | — | `RUN` | `resume_path`（**再プランしない**） |
| `T-REPLAY-16` | `READY` | `ui.replay_direction` | `replay_direction_correction` | `LOCALIZE` | `relocalize_direction{reverse}`（SM-3.1.2-163。`T-REPLAY-15` より先に評価） |
| `T-REPLAY-15` | `READY` ／ `PAUSE` | `ui.replay_direction` | `replay_direction_valid` | 同じ状態 | `set_replay_direction{reverse}`（SM-3.1.2-162。`RUN` には行が無く拒否） |

`T-REPLAY-09` / `-10` は**正本 `Spec-modes.md` §3.1.2 に反映済み**
（§9-(h) / §9-(d) ／ `Spec-open.md` F-36 / F-32）。
終端で自動停止するのは「到着判定」ではなく**経路データが尽きただけ**なので、
`F-02`（自動停止は `LINE` のみ）とは矛盾しない。`PAUSE` に落として案内し、終了は人が押す。

#### `PREP`

| id | state | event | guard | to_state | effects |
| --- | --- | --- | --- | --- | --- |
| `T-PREP-01` | `MAPPING` | `ui.register` | `target_selected and target_confident` | `REGISTER` | `begin_two_point` |
| `T-PREP-02` | `REGISTER` | `evt.register_ok` | — | `MAPPING` | `place_pin` |
| `T-PREP-03` | `REGISTER` | `evt.plane_done` | — | `MAPPING` | `place_pin` |
| `T-PREP-04` | `REGISTER` | `evt.register_rejected` | — | `MAPPING` | `guide{key:...}` |
| `T-PREP-05` | `REGISTER` | `evt.target_lost` | — | `MAPPING` | `reject_register`, `guide{key:...}` |
| **`T-PREP-21`** | `REGISTER` | `ui.cancel`（帯の「やめる」） | — | `MAPPING` | `reject_register`（途中の 1 点目を捨てる。ピンを立てない。`SM-3.1.2-147`。2026-11-29 D110） |
| **`T-PREP-06x`** | `MAPPING` | `ui.return_home` | `venue_unloaded`（`/map_session/status` の VENUE が `UNLOADED`。`venue_navigator` の `_venue_gate` と同じ基準） | 拒否（`MAPPING` のまま。`reject_reason_key: prep_map_not_started`。`T-PREP-06` より前に置く。`SM-3.1.2-144`。2026-11-12 A-11 ③） | — |
| `T-PREP-06` | `MAPPING` | `ui.return_home` | `home_pin_exists` | `RETURN` | — |
| `T-PREP-07` | `RETURN` | `evt.arrived` | — | `EDIT` | — |
| `T-PREP-08` | `MAPPING` ／ `EDIT` | `ui.map_edit` | — | `EDIT` | — |
| `T-PREP-09` | `EDIT` | `ui.run` | — | `MAPPING` | — |
| `T-PREP-10` | `MAPPING` ／ `REGISTER` ／ `EDIT` ／ `SAVED` ／ `PAUSE` | `ui.stop` | — | `=`（不変） | — |
| **`T-PREP-18`** | `RETURN` | `ui.stop` | — | `PAUSE` | —（`T-PREP-10` より前に置き `RETURN` を先に拾う。`SM-3.1.2-050a`。2026-10-07） |
| `T-PREP-11` | `MAPPING` ／ `REGISTER` ／ `RETURN` | `ui.run` | — | `=`（不変） | — |
| `T-PREP-12` | `*` | `ui.save` | — | `=`（不変。**2026-11-12 A-11: 保存を頼むだけで `SAVED` へは進まない**） | `commit_venue_map` |
| **`T-PREP-19`** | `*` | `evt.venue_map_saved`（`slam_control` が保存の成功で出す） | — | `SAVED` | — |
| **`T-PREP-20`** | `*` | `evt.venue_map_save_failed`（失敗・拒否で出す。`arg.reason`） | — | `=`（不変） | `guide{key:venue_save_failed, detail:$arg.reason}` |
| `T-PREP-13` | `SAVED` | `ui.run` | — | `MAPPING` | — |
| **`T-PREP-16`** | `PAUSE` | `ui.resume_yes` | `fault_cleared` | `RETURN` | `close_window{id:W-1}`（**`override_common`**。汎用 `C-04` は `$resume_run`＝`MAPPING` に行ってしまうため先に拾う。1b-1 SG-A7） |
| **`T-PREP-17`** | `PAUSE` | `ui.resume_no` ／ `ui.resume_ack` | `fault_cleared` | `MAPPING` | `close_window{id:W-1}`（**`override_common`**。`C-05` は `resume_state_available` が `PREP` を弾くため。1b-1 SG-A7） |

`T-PREP-08` / `-09` / `-13` は**正本 `Spec-modes.md` §3.1.2 に反映済み**
（§9-(d) ／ `Spec-open.md` F-32）。
**`T-PREP-10` / `-11`（「停止」「走行」）は inert な自己ループ**（2026-09-10 WS-9AA）。
**ただし `RETURN` 中の「停止」だけは `T-PREP-18` で `PAUSE` に落とす**
（2026-10-07 ユーザー決定。`SM-3.1.2-050a`）。
`PREP` は `RETURN` 以外では `PAUSE` を持たないので `keep_all` も `$prev_sub` も不要になった
（`keep_all` effect 自体は §3.3 に残すが、現状どの行も参照しない）。
**`T-PREP-16` / `-17`（`PREP/PAUSE` の再開。1b-1 SG-A7）**: 「はい」は `RETURN`
（venue_navigator が `PAUSE` 中に取り消した FollowPath の残りを送り直す。再計算しない）、
「いいえ」は `MAPPING`（経路を捨てる）。
`EDIT` / `SAVED` からの「走行」→ `MAPPING` は `T-PREP-09` / `-13` が担うため、
`-11` の `state` に `EDIT` / `SAVED` を含めない（記載順で `-09` が先、`-13` は
`-11` の `state` 外なので競合しない）。

#### `PANEL_NAV`

| id | state | event | guard | to_mode | to_state | effects |
| --- | --- | --- | --- | --- | --- | --- |
| `T-PNAV-01` | `NAV` | `evt.arrived` | — | `=` | `ALIGN` | — |
| `T-PNAV-02` | `NAV` | `ui.stop` | — | `=` | `PAUSE` | `cancel_follow_path` |
| `T-PNAV-03` | `PAUSE` | `ui.run` | — | `=` | `NAV` | `resume_follow_path`（**再検索しない**） |
| `T-PNAV-04` | `NAV` | `evt.blocked` | — | `=` | `BLOCKED` | —（窓は出さない。D136） |
| `T-PNAV-05` | `BLOCKED` | `evt.unblocked` | — | `=` | `NAV` | — |
| `T-PNAV-06` | `BLOCKED` | `ui.stop` | — | `=` | `PAUSE` | — |
| `T-PNAV-07` | `BLOCKED` | `ui.reroute` | — | `=` | `NAV` | `replan` |
| `T-PNAV-08` | `ALIGN` | `evt.align_done` | — | `AT_PANEL` | `IDLE_P` | — |
| **`T-PNAV-09`** | `PAUSE` | `ui.save` | `map_update` | `=` | `=` | `commit_map_patch` |

**塞がれている間の行き先の選択と引き直し（`PANEL_NAV`・`SUMMON`・`HOME_NAV` 共通。2026-12-23 D136）**

| id | state | event | guard | to_mode | to_state | effects |
| --- | --- | --- | --- | --- | --- | --- |
| `T-NAV-reroute-no-path` | `NAV` | `evt.blocked` | `reroute_failed` | `=` | `BLOCKED` | `guide("reroute_no_path")` |
| `T-VUL-goto-blocked` | `BLOCKED` | `ui.goto` | `venue_unloaded` | — | — | 拒否 `venue_not_loaded`（`override_common`） |
| `T-NAV-blocked-recoverable-fault-active` | `BLOCKED` | `ui.goto` | `recoverable_fault_active` | — | — | 拒否 `recoverable_fault_active` |
| `T-NAV-blocked-goto-summon` | `BLOCKED` | `ui.goto` | `goto_summon` | `SUMMON` | 初期状態 | `change_goal`, `begin_two_point{kind:SUMMON}` |
| `T-NAV-blocked-goto` | `BLOCKED` | `ui.goto` | `goto_blocked_nav` | 行き先のモード | 初期状態 | `change_goal` |
| `T-NAV-blocked-goto-unavailable` | `BLOCKED` | `ui.goto` | `goto_blocked_dest` | — | — | 拒否 `not_allowed`（盤の登録が無い） |

`ui.abort` は挟まない。`change_goal`・`replan` の通番（`goal_seq`）より古い
`venue_navigator` の `evt.blocked`／`evt.unblocked` は、入れ替えから 5 秒の間 `state_manager` が捨てる。

#### `AT_PANEL`

| id | state | event | guard | to_mode | to_state | effects |
| --- | --- | --- | --- | --- | --- | --- |
| `T-ATP-01` | `IDLE_P` | `ui.working` (`on=true`) | — | `=` | `WORKING` | — |
| `T-ATP-02` | `WORKING` | `ui.working` (`on=false`) | — | `=` | `IDLE_P` | — |
| **`T-ATP-02-done`** | `WORKING` | `meas.done`（8-g P2） | — | `=` | `IDLE_P` | — |
| **`T-ATP-08-fault`** | `WORKING` | `fault.recoverable`（8-g P2。`override_common`） | — | `=` | `WORKING` | `open_window{id:W-1}` |
| **`T-ATP-09-ack`** | `WORKING` | `ui.resume_ack`（8-g P2） | `fault_cleared` | `=` | `WORKING` | `close_window{id:W-1}` |
| `T-ATP-03` | `IDLE_P` | `ui.jog.hold` | — | `=` | `PAUSE` | `set_jog(true)` |
| `T-ATP-04` | `PAUSE` | `sys.jog_lease_expired` | — | `=` | **`IDLE_P`** | `set_jog(false)` |
| `T-ATP-05` | `IDLE_P` ／ `WORKING` | `ui.goto` | `goto_allowed` | `$arg.kind`（§3.5） | `$initial` | — |
| **`T-ATP-07`** | `IDLE_P` | `ui.save` | `map_update` | `=` | `=` | `commit_map_patch` |
| **`T-ATP-00`／`-00a`** | `WORKING` | `meas.turn`／`meas.translate`（8-g P3） | 角・進む先 | `=` | `ADJUST` | `measure_adjust{command_id, kind, angle_rad, side, distance_m}` |
| **`T-ATP-00X`／`-00Y`** | `WORKING` | `meas.turn`／`meas.translate`（8-g P3 拒否） | 角・進む先 | — | —（拒否） | — |
| **`T-ATP-00-adjust-reject`** | `ADJUST` | `meas.done`／`ui.working`／`ui.goto`（8-g P3） | — | — | —（拒否 `adjust_in_progress`） | — |
| **`T-ATP-10`／`-10t`／`-10f`** | `ADJUST` | `evt.adjust_done`／`sys.adjust_timeout`／`evt.adjust_failed`（8-g P3） | — | `=` | `WORKING` | — |

**`T-ATP-06` は置かない。**「作業中に行き先を選ぼうとした」の拒否は
**ガード `goto_allowed` の否定**で表す（`not flags["working"]`）。
遷移表に「受理された拒否」（`accepted=true` なのに `reject` を effect に持つ行）を作らない
—— `Decision` の定義上、`reject_reason_key` は `accepted=false` のときだけ入るため、
UI がエラー表示すべきか判断できなくなる。

**`T-ATP-04` は `override_common: true`。**`C-02` は「`PAUSE` のまま」だが、`AT_PANEL` は `IDLE_P` へ戻す。
**正本の中で食い違っていた箇所だが、`AT_PANEL` 側を採り、`Spec-modes.md` §3.1.1 に
「例外はこの 1 つに限る」と明記済み**（§9-(b) ／ `Spec-open.md` F-30）。`AT_PANEL` 側を採る理由は
「到着ずれを手で詰める」用途で、詰め終わったら盤前の待機に戻るのが自然だから。

#### `SUMMON`

| id | state | event | guard | to_mode | to_state | effects |
| --- | --- | --- | --- | --- | --- | --- |
| `T-SUM-01` | `POINT` | `evt.two_point_done` | — | `=` | `WAIT_CLEAR` | `disable_jog_ui` |
| `T-SUM-02` | `WAIT_CLEAR` | `evt.clear_ok` | — | `=` | `NAV` | `enable_jog_ui` |
| `T-SUM-03` | `WAIT_CLEAR` | `evt.clear_timeout` | — | `=` | `POINT` | `enable_jog_ui`, `guide{key:...}`, `begin_two_point{kind:SUMMON}` |
| `T-SUM-04` | `WAIT_CLEAR` | `evt.target_lost` | — | `=` | `POINT` | `enable_jog_ui`, `guide{key:...}`, `begin_two_point{kind:SUMMON}` |
| `T-SUM-05` | `WAIT_CLEAR` | `ui.abort` | — | `=` | `POINT` | `enable_jog_ui`, `begin_two_point{kind:SUMMON}` |
| `T-SUM-06` | `NAV` | `ui.stop` | — | `=` | `PAUSE` | `cancel_follow_path` |
| `T-SUM-07` | `PAUSE` | `ui.run` | — | `=` | `NAV` | `resume_follow_path`（**退避待ちはやり直さない**） |
| `T-SUM-08` | `NAV` | `evt.blocked` | — | `=` | `BLOCKED` | —（窓は出さない。D136） |
| `T-SUM-09` | `BLOCKED` | `evt.unblocked` | — | `=` | `NAV` | — |
| `T-SUM-10` | `BLOCKED` | `ui.stop` | — | `=` | `PAUSE` | — |
| **`T-SUM-13`** | `BLOCKED` | `ui.reroute` | — | `=` | `NAV` | `replan` |
| `T-SUM-11` | `NAV` | `evt.arrived` | — | `=` | `ALIGN` | — |
| `T-SUM-12` | `ALIGN` | `evt.align_done` | — | `AT_PANEL` | `IDLE_P` | — |
| **`T-SUM-14`** | `PAUSE` | `ui.save` | `map_update` | `=` | `=` | `commit_map_patch` |
| **`T-SUM-18`** | `POINT` | `ui.jog.hold` | `jog_allowed` | `=` | `=` | `set_jog(true)`（`override_common`。`C-01` の PAUSE 落ちを打ち消す） |
| **`T-SUM-19`** | `POINT` | `sys.jog_lease_expired` | — | `=` | `=` | `set_jog(false)` |

**`T-SUM-18/19` は 2026-11-12 追加（A-12②、`SM-3.1.2-143`）。**`POINT` には
行き先が無いので、ジョグに触れても `PAUSE` へ入れない（ジョグ自体は効く。
`guards._jog_allowed` は `SUMMON` の `WAIT_CLEAR` だけを除く）。`T-SUM-18` は
`C-01`（layer 0 の `$pause_unless_prep`）が `ui.jog.hold` で PAUSE に落とすため
`override_common: true` で打ち消す。`T-SUM-19` は `C-02` が `PAUSE` 限定なので不要。
2 点指示の受付（`begin_two_point`）は `POINT` に入る行（`T-SUM-03/04/05`・
`C-09c-summon`・`C-11-summon`）が開く。`POINT` に居る間は開いたままにする。

#### `HOME_NAV`

| id | state | event | guard | to_mode | to_state | effects |
| --- | --- | --- | --- | --- | --- | --- |
| `T-HNAV-01` | `NAV` | `evt.arrived` | — | `IDLE` | `NONE` | `guide("home_arrived")` |
| `T-HNAV-02` | `NAV` | `ui.stop` | — | `=` | `PAUSE` | `cancel_follow_path` |
| `T-HNAV-03` | `PAUSE` | `ui.run` | — | `=` | `NAV` | `resume_follow_path` |
| `T-HNAV-04` | `NAV` | `evt.blocked` | — | `=` | `BLOCKED` | —（窓は出さない。D136） |
| `T-HNAV-05` | `BLOCKED` | `evt.unblocked` | — | `=` | `NAV` | — |
| `T-HNAV-06` | `BLOCKED` | `ui.stop` | — | `=` | `PAUSE` | — |
| `T-HNAV-07` | `BLOCKED` | `ui.reroute` | — | `=` | `NAV` | `replan` |
| **`T-HNAV-08`** | `PAUSE` | `ui.save` | `map_update` | `=` | `=` | `commit_map_patch` |

**試験場内 4 モードの `ui.save`（`T-PNAV-09` / `T-ATP-07` / `T-SUM-14` / `T-HNAV-08`）は
`to_state` を変えない。**`SAVED` を作ると復帰行が 4 本増え、`AT_PANEL` では出口が塞がる
（[onsite](DetailedDesign-onsite.md) §3.7.3.1 ／ 正本 `Spec-modes.md` §3.0-③・F-41）。

#### `OPCHECK`

| id | state | event | guard | to_state | effects |
| --- | --- | --- | --- | --- | --- |
| `T-OPC-01` | `LIST` | `ui.check_item` | — | `RUNNING_CHECK` | `start_monitor` |
| `T-OPC-02` | `RUNNING_CHECK` | `evt.check_result` | `ng_and_calibrable` | `LIST` | `offer_calib` |
| `T-OPC-03` | `RUNNING_CHECK` | `evt.check_result` | `ng_and_not_calibrable` | `REPAIR` | — |
| `T-OPC-04` | `RUNNING_CHECK` | `evt.check_result` | `check_result_ok` | `LIST` | `record_result` |
| `T-OPC-05` | `RUNNING_CHECK` | `hw.estop.press` ／ `hw.estop.release` | `checking_estop_item` | `RUNNING_CHECK` | `feed_check_input` — **`override_common`（`C-07` を打ち消す）** |
| `T-OPC-06` | `REPAIR` | `ui.stop` | — | `LIST` | — |
| `T-OPC-07` | `LIST` | `ui.enter_mode` | `mode_entry_allowed` | **§4.3 参照** | — |
| `T-OPC-08` | `*` | `fault.recoverable` | — | `LIST` | `abort_check` — **`override_common`** |

`ng_and_calibrable` ＝ `item ∈ {IMU, LIDAR}`、`ng_and_not_calibrable` ＝ `item ∈ {ESTOP, MOTOR}`（`F-16`）。

#### `CALIB`

| id | state | event | guard | to_state | effects |
| --- | --- | --- | --- | --- | --- |
| `T-CAL-01` | `LIST` | `ui.calib_item` | — | `S1` | `begin_wizard` |
| `T-CAL-02` | `S1` | `ui.calib_next` | — | `S2` | `run_measurement` |
| `T-CAL-03` | `S2` | `evt.calib_step_done` | — | `S3` | `build_preview` |
| `T-CAL-04` | `S3` | `ui.calib_next` | `preview_sane` | `S4` | `apply_and_verify` |
| `T-CAL-05` | `S4` | `evt.calib_step_done` | — | `LIST` | `commit_calib`, `offer_opcheck` |
| `T-CAL-06` | `S4` | `evt.calib_verify_ng` | — | `S2` | `revert_calib` |
| `T-CAL-07` | `*` | `ui.abort` | — | `LIST` | `discard_calib` |
| `T-CAL-08` | `*` | **`fault.recoverable` のみ** | — | `LIST` | `discard_calib` — **`override_common`**（`K-r5`「途中再開はしない」） |
| `T-CAL-09` | `LIST` | `ui.enter_mode` | `mode_entry_allowed` | **§4.3 参照** | — |

`T-CAL-08` は `C-03` より優先する。校正は**補正値を確定せずに終わる**のが正しい振る舞いで、
`PAUSE` にして再開させると中途半端な測定値が残る。

> **`fault.critical` と `hw.estop.press` を握り潰してはいけない。**
> `Spec-modes.md` §4.1 は「重大フォルト＝**どのモードからでも** `ESTOP`」
> 「物理押下＝どのモードからでも `CARRY`（例外は始業点検の非常停止確認中の 1 つだけ）」と定めており、
> `CALIB` を 2 つ目の例外にすると**安全チェーンの層 1・2 がモードによって効いたり効かなかったりする。**
> 補正値の破棄は `C-06` / `C-07` の `latch_prev` と同時に `discard_calib` を走らせて実現する
> （`th_state` が `mode == CALIB` のときだけ追加で発火させる。遷移表ではなく effect の条件）。

#### `LINE` ／ `LEASH`（**実装は後回し。表だけ先に確定させる**）

| id | mode | state | event | guard | to_state | effects |
| --- | --- | --- | --- | --- | --- | --- |
| `T-LINE-01` | `LINE` | `SETUP` | `evt.setup_done` | — | `PLANNED` | `plan_line_route` |
| `T-LINE-02` | `LINE` | `PLANNED` | `ui.run` | — | `RUN` | — |
| `T-LINE-03` | `LINE` | `RUN` | `evt.arrived` | — | `ARRIVED` | **7 方式で唯一の自動停止** |
| `T-LINE-04` | `LINE` | `RUN` | `evt.line_lost` | — | `PAUSE` | `guide{key:...}` |
| `T-LINE-05` | `LINE` | `RUN` | `ui.stop` | — | `PAUSE` | — |
| `T-LINE-06` | `LINE` | `PAUSE` ／ `ARRIVED` | `ui.run` | `line_visible` | `RUN` | — |
| `T-LEASH-01` | `LEASH` | `DEV_CHECK` | `evt.leash_present` | — | `READY` | — |
| `T-LEASH-02` | `LEASH` | `READY` ／ `PAUSE` | `ui.run` | `leash_taut` | `RUN` | — |
| `T-LEASH-03` | `LEASH` | `READY` ／ `PAUSE` | `ui.run` | `leash_slack` | `HOLD` | — |
| `T-LEASH-04` | `LEASH` | `RUN` | `evt.leash_slack` | — | `HOLD` | — |
| `T-LEASH-05` | `LEASH` | `HOLD` | `evt.leash_taut` | — | `RUN` | **自動で再開する** |
| `T-LEASH-06` | `LEASH` | `RUN` ／ `HOLD` | `ui.stop` | — | `PAUSE` | **以後、張力がかかっても発進しない**（`F-27`） |
| `T-LEASH-07` | `LEASH` | `DEV_CHECK` | `evt.leash_absent` | — | `DEV_CHECK` | `guide("leash_not_connected")` |

---

### 4.3 モードを跨ぐ行（**索引。再掲ではない**）

**§4.2 の行のうち `to_mode` が `=` でないものはこれだけ**、という索引である。
**行の定義は §4.2 が正。**ここに effects や guard を書かない（二重管理になる）。

| id | 遷移元 → 遷移先 | 定義の場所 |
| --- | --- | --- |
| `T-INIT-01` | `INIT` → `IDLE` | §4.2 `INIT` |
| `T-TEACH-06` | `TEACH_*` → `IDLE` | §4.2 `TEACH_*` |
| `T-PNAV-08` | `PANEL_NAV` → `AT_PANEL` | §4.2 `PANEL_NAV` |
| `T-SUM-12` | `SUMMON` → `AT_PANEL` | §4.2 `SUMMON` |
| `T-HNAV-01` | `HOME_NAV` → `IDLE` | §4.2 `HOME_NAV` |
| `T-ATP-05` | `AT_PANEL` → `$arg.kind`（§3.5 の写像） | §4.2 `AT_PANEL` |
| `T-OPC-07` | `OPCHECK` → `CALIB` | §4.2 `OPCHECK` |
| `T-CAL-09` | `CALIB` → `OPCHECK` | §4.2 `CALIB` |
| `C-06` / `C-06r` / `C-07` / `C-08` / `C-09` / `C-09f` / `C-11` / `C-12` / `C-13` / `C-15` | §4.1 の共通行 | §4.1 |

**`transitions.yaml` に入れるのは §4.1 と §4.2 の行だけ。**§4.3 から行を起こさない
（`id` の一意性が壊れる）。

---

### 4.4 `spec_ref` の実値（**正本 ↔ 詳細設計の写像。これが `transitions.yaml` に入る**）

**正本 `Spec-modes.md` §3.1.1（17 行）・§3.1.2（102 行）に ID 列が入った**（2026-08-17。申し送り A-1 が反映済み）。
**この表が `transitions.yaml` の `spec_ref` 列の値である。**

| 実測値 | |
| --- | --- |
| 詳細設計の行数 | **共通 45 ＋ モード内 125 ＝ 170**（2026-10-14 時点。`C-11` 12 分割で共通が +11） |
| 正本の ID 数 | §3.1.1 **17** ＋ §3.1.2 **102** ＝ **119** |
| 覆えていない正本 ID | **0** |
| 正本に無い `spec_ref` | **0** |

**行数が一致しないのは、正本が「A／B」と併記している契機を詳細設計側で 1 行 1 事象に割ったから**である
（下の「1 正本 ID ← 複数行」の 6 組がその全部）。**割った以外の増減は無い。**

#### 4.4.1 共通（§4.1 → `Spec-modes.md` §3.1.1）

| 詳細 | `spec_ref` | 詳細 | `spec_ref` |
| `C-01` | `SM-3.1.1-01` | `C-09` | `SM-3.1.1-11` |
| `C-02` | `SM-3.1.1-02` | **`C-09b-init`** | **`SM-3.1.1-11`**（1b-2。押下前 `INIT`） |
| `C-03` | `SM-3.1.1-03` | `C-09b` | `SM-3.1.1-11` |
| `C-04` | `SM-3.1.1-04` | **`C-09c-*`（12 行）** | **`SM-3.1.1-11`**（1b-2。下の注記） |
| `C-05` | `SM-3.1.1-05` | `C-09d` | `SM-3.1.1-11` |
| `C-06a` | `SM-3.1.1-06` | `C-09f` | `SM-3.1.1-12` |
| `C-06b` | `SM-3.1.1-07` | `C-10` | `SM-3.1.1-13` |
| `C-06r` | `SM-3.1.1-08` | `C-11-*`（12 行） | `SM-3.1.1-14`（2026-10-14。下の注記） |
| `C-07` | `SM-3.1.1-09` | **`C-12`** | **`SM-3.1.1-10`**（同じ「終了」の行。`CARRY` からの分岐） |
| `C-08` | `SM-3.1.1-10` | `C-13` | `SM-3.1.1-15` |
| | | `C-14` | `SM-3.1.1-17` |
| | | `C-15`（`C-15-summon` を含む） | `SM-3.1.1-16` |

**`C-09c-*` の 11 行（2026-10-22 に blocked を廃止）**（`summon` / `at-panel` / `at-home` / `opcheck` / `calib` /
`prep-return` / `prep` / `running` / `confirm` / `localize` / `generic`）は
すべて `SM-3.1.1-11`（§4.4.3 の 6 組に加え、正本の 1 行を押下前のモード・状態で
割り振る 7 組目の fan-out。1b-2）。**`SM-3.1.1-11` の fan-out は 15 行**
（`C-09` / `C-09b-init` / `C-09b` / `C-09c-*` 11 行 / `C-09d`）。
`test_transition_table.py` の `SPEC_FANOUT` が機械的に縛る。

**`C-11-*` の 11 行（2026-10-22 に blocked を廃止）**（`summon` / `at-panel` / `at-home` / `opcheck` / `calib` /
`prep-return` / `prep` / `running` / `confirm` / `localize` / `generic`）は
すべて `SM-3.1.1-14`（`C-09c-*` と同じ形の fan-out。2026-10-14）。**`SM-3.1.1-14` の
fan-out は 12 行**（`SPEC_FANOUT` が機械的に縛る）。

#### 4.4.2 モード内（§4.2 → `Spec-modes.md` §3.1.2）

**`SM-3.1.2-` は共通の接頭辞なので、下表では番号だけを書く。**

| モード | 写像 |
| --- | --- |
| `INIT` | `T-INIT-01`→001 ／ `-02`→002 ／ `-03`→003 |
| `FOLLOW` | `T-FOLLOW-01`→**004** ／ `-02`→**004** ／ `-03`→005 ／ `-04`→006 ／ `-05`→007 ／ `-06`→008 ／ `-07`→009 |
| `MANUAL` | `T-MANUAL-01`→010 ／ `-02`→011 |
| `TEACH_*` | `T-TEACH-01`→012 ／ `-02`→013 ／ `-03`→014 ／ `-03M`→015 ／ `-04`→016 ／ `-05`→017 ／ `-05M`→018 ／ `-06`→019 ／ `-12`→151 ／ `-14`・`-14X`→152 ／ `-08`・`-13`・`-13N`・`-15`→153 ／ `-16`・`-17`→154 |
| `REPLAY` | `T-REPLAY-01`→020 ／ `-02`→021 ／ `-03`→022 ／ `-04`→023 ／ `-05`→024 ／ `-06`→025 ／ `-07`→026 ／ **`-08`→028** ／ **`-09`→027** ／ `-10`→029 ／ `-15`→162 ／ `-16`→163 |
| `LINE` | `T-LINE-01`→030 ／ `-02`→031 ／ `-03`→032 ／ `-04`→033 ／ `-05`→034 ／ `-06`→035 |
| `LEASH` | `T-LEASH-01`→036 ／ **`-07`→037** ／ `-02`→**038** ／ `-03`→**038** ／ `-04`→039 ／ `-05`→040 ／ `-06`→041 |
| `PREP` | `T-PREP-01`→042 ／ `-02`→**043** ／ `-03`→**043** ／ `-04`→044 ／ `-05`→045 ／ `-06`→046 ／ `-07`→047 ／ `-08`→048 ／ `-09`→049 ／ `-10`→050 ／ `-11`→051 ／ `-12`→052 ／ `-13`→053 ／ **`-16`→04 ／ `-17`→05**（1b-1 SG-A7） |
| `PANEL_NAV` | `T-PNAV-01`→054 ／ `-02`→055 ／ `-03`→056 ／ `-04`→057 ／ `-05`→058 ／ `-06`→059 ／ `-07`→060 ／ `-08`→061 ／ **`-09`→099** |
| `AT_PANEL` | `T-ATP-01`→062 ／ `-02`→063 ／ `-03`→064 ／ `-04`→065 ／ `-05`→066 ／ **`-07`→100** |
| `SUMMON` | `T-SUM-01`→067 ／ `-02`→068 ／ `-03`→**069** ／ `-04`→**069** ／ `-05`→**069** ／ `-06`→070 ／ `-07`→071 ／ `-08`→072 ／ `-09`→073 ／ `-10`→074 ／ **`-13`→075** ／ `-11`→076 ／ `-12`→077 ／ **`-14`→101** |
| `HOME_NAV` | `T-HNAV-01`→078 ／ `-02`→079 ／ `-03`→080 ／ `-04`→081 ／ `-05`→082 ／ `-06`→083 ／ `-07`→084 ／ **`-08`→102** |
| `OPCHECK` | `T-OPC-01`→085 ／ **`-04`→086** ／ `-02`→087 ／ `-03`→088 ／ `-05`→089 ／ `-06`→090 ／ **`-08`→091** ／ **`-07`→092** |
| `CALIB` | `T-CAL-01`→093 ／ `-02`→**094** ／ `-03`→**094** ／ `-04`→**094** ／ `-05`→**094** ／ `-06`→095 ／ `-07`→096 ／ `-08`→097 ／ `-09`→098 |

#### 4.4.3 1 つの正本 ID に複数の詳細行が対応する 6 組（**これが行数差の全部**）

| 正本 ID | 正本の書き方 | 詳細設計で割った理由 |
| --- | --- | --- |
| `SM-3.1.2-004` | 「対象を選ぶ**／**1 人だけの状態が `auto_select_hold_s` 続く」 | `ui.select_target` と `evt.auto_selected` は**入口が違う**（UI とノード）。§8 の名前空間分離により同じ行に載せられない |
| `SM-3.1.2-038` | 「走行開始」→ `RUN` **または** `HOLD` | **遷移先が違う。**ガード（`leash_taut` / `leash_slack`）で分けるので 2 行必要 |
| `SM-3.1.2-043` | 「2 点指示の②を押す**／**平面認識が完了」 | `evt.two_point_done` と `evt.plane_done` は別の事象 |
| `SM-3.1.2-069` | 「`clear_timeout_ms` 超過**／**追跡が切れた**／**「中止」」 | `evt.clear_timeout` / `evt.target_lost` / `ui.abort` の 3 事象。**案内の有無が違う**（`ui.abort` は案内を出さない） |
| `SM-3.1.2-094` | 「`S1` → `S2` → `S3` → `S4` 各ステップ完了」 | **effect が全部違う**（`run_measurement` / `build_preview` / `apply_and_verify` / `commit_calib`）。1 行にすると表駆動の意味が無くなる |
| `SM-3.1.1-10` | 「終了」（`ESTOP` 中は不可／`CARRY` は物理ボタン解除後のみ） | **ガードが違う。**`C-08` は `can_finish`、`C-12` は `hw_released` |

**この 6 組以外に、1 対 1 でない対応を作ってはいけない。**
作りたくなったら、それは**正本の行が 2 つの事象を混ぜている**という指摘なので、
先に `Spec-modes.md` へ行を足す（`Spec-open.md` §7.1 手順 6）。

#### 4.4.4 検査

```python
# th_testing/test/test_transition_table.py
SPEC_FANOUT = {"SM-3.1.1-10": 2, "SM-3.1.2-004": 2, "SM-3.1.2-038": 2,
               "SM-3.1.2-043": 2, "SM-3.1.2-069": 3, "SM-3.1.2-094": 4}

def test_fanout_is_exactly_the_declared_six():
    """1 正本 ID に複数行が対応するのは §4.4.3 の 6 組だけ。
    宣言していない fan-out が出たら、正本側に行が足りない。"""
```

**この検査が §11 のテスト 2・2r に加わる 3 本目**である。
2（欠落）と 2r（過剰）だけだと、**「1 行を 2 行に割った」ことを検出できない。**

---

## 5. ジョグ介入

**`Spec-modes.md` §8 の実装は 3 層に分かれる。権威は挙動ノード側の publish 停止である。**

| 層 | 役割 | 根拠 |
| --- | --- | --- |
| **`th_state`** | `ui.jog.hold` のリースを受け、`jog_active = true` かつ**元モードを `PAUSE` へ**。**これが権威** | `Spec-modes.md` §3.1.1・§8 |
| **挙動ノード** | `/system/state` を購読し、自モードの状態が `RUN`/`REC`/`NAV` でなければ **`/cmd_vel_behavior` への publish を止める** | 同 §8 |
| **`twist_mux`** | `/cmd_vel_manual` の priority 30 が、**触れてから挙動ノードが反応するまでの 1 tick を覆う**だけ | — |
| **`obstacle_limiter`** | **政策の選択にのみ使う**（自律＝停止／手動＝警告のみ、`AT_PANEL` なら `v_jog_panel`）。トピックのゲートには使わない | 同 §8 障害物行 |

### 5.1 優先度だけでは解けない

`/cmd_vel_manual` は既に priority 30 で最高だが、**`timeout: 1.0` があるため、
スティックを離して 1.0 s 後に `nav` / `behavior` が自動的に復活する。**
これは `Spec-modes.md` §3.1.1「勝手に走り出さない」の直接違反。
だから **FSM が `PAUSE` に落として挙動ノードを黙らせる**必要がある。

### 5.2 リースの制約

```
jog_lease_ms  ≥  /cmd_vel_manual の twist_mux timeout (1.0 s)
```

逆にすると「多重化はまだ手動を流しているのに FSM は `jog_active=false`」という窓ができる。

#### 5.2.1 自動ブレーキの切替を許す条件と W-6 の心拍（A-15。2026-11-12）

`/system/set_flag auto_brake` を受けるのは、次のいずれか（`th_state/auto_brake.py` の `override_allowed`）。

| 許す条件 | 内容 |
| --- | --- |
| 手動系のモード | `auto_brake_default` が `on_locked` でない |
| ジョグ中 | `jog_active`（リースが続く間） |
| 開発モードの項目 | `/system/dev_mode` の `effective.auto_brake`（3 秒で失効） |
| **W-6 を開いている**（A-15） | **`/ui/manual_panel`（`std_msgs/String`、`client_id`）の受信が `jog_lease_ms` 以内。** WebUI は W-6 を開いている間 5 Hz で送り、閉じたら空文字を 1 回送る（空文字は即「閉じた」扱い） |

**`/ui/manual_panel` はジョグのリースと別物。**リース（`/ui/jog_lease`）は `ui.jog.hold` になり自律系を
`PAUSE` に落とすので、W-6 を開いただけでは送らない。`/ui/manual_panel` は FSM に入れず、`state_manager` が
自動ブレーキの許可の判定にだけ使う。

**要求を捨てて ON に戻す条件**（`_refresh_auto_brake`。10 Hz）: ①許す条件がどれも成り立たなくなった
（心拍の途絶・閉じた・開発モードの項目が外れた・ジョグが切れた）、②**モードが変わった**（既存）、
③**W-6 の許可だけで受けた要求は、状態（`state`）が変わった**。③の例外: ジョグ中は状態の変化を許す
（ジョグを始めたために自律系が `PAUSE` に落ちる変化。そのあいだ基準の状態を追従させる）。
ゾーン NA（画面途絶）は従来どおり要求があっても ON。

---

## 6. ゾーンの導出

**モードから引かない**（`F-19`）。`/ui/active_screen` から決める。3 値。

**実装は [DetailedDesign-names.md](DetailedDesign-names.md) §4.1 の `derive_limits()` が唯一の正。**
ここに擬似コードを再掲しない（2 実装になると、強弱合成と最小値合成のどちらを採るかで
**途絶時に `v_slow` が許可されてしまう**方に倒れうる）。

要点だけ再掲する。

| 項目 | 決定 |
| --- | --- |
| 判定窓 | `interacting` かつ最後の操作から `ui_active_window_s` 以内（`Spec-safety.md` §6.2 の「使用中」と同一） |
| 合成 | **速度上限の最小値。**ゾーンの強弱ではない |
| 途絶・使用中 0 台 | **停止**・`auto_brake = ON` |

**`ESTOP` / `CARRY` はゾーンを変えない。**ウィンドウを乗せるだけで画面は変わらないので、
下の画面のゾーンがそのまま保たれる（`Spec-modes.md` §7）。

---

## 7. `ESTOP` / `CARRY` のラッチ

**1 段だけラッチする。**入れ子にしない。

| 状況 | 挙動 |
| --- | --- |
| 動作系 → `ESTOP` | `prev_mode` / `prev_state` に記録。**入口（UI ボタン／`fault.critical`）を問わず**、フォルトが消え物理ボタンが解放されていれば `ui.resume_yes` で押下前のモードの §6「異常解決後の復帰」列へ（`C-09c-*`。走行中なら `PAUSE`、止まっている状態なら押下前の状態へ入口から。1b-2。旧記述「`$prev_mode` の `PAUSE` へ」は廃止）。`ui.resume_no` ／ `ui.resume_ack` なら `IDLE` へ出て `prev_*` を捨てる（`C-09d` ／ `C-09f`。WS-9O 2026-09-04。`Spec-safety.md` §3.5.2）。押下前が `INIT` なら解除で `INIT/CHECK` へ戻る（`C-09b-init`。1b-2） |
| 動作系 → `CARRY` | 同じく記録。**`ui.carry_resume` で押下前のモードの §6「異常解決後の復帰」列へ**（`C-11-*`。走行中なら `PAUSE` で止まって待ち、再開しただけでは動かない。止まっている状態なら押下前の状態へ入口から。2026-10-14。旧記述「`prev_*` へ戻る」は廃止） |
| **`CARRY` 中に `ui.estop.press`** | **受け付けない**（`F-26`）。`reject_reason_key = "estop_disabled_in_carry"` を返し、W-2 に「駆動は既に切れています」と出す |
| **`CARRY` 中に `fault.critical`** | `ESTOP` へ移る。**`prev_*` は上書きしない**（`CARRY` を復帰先にしない） |
| **`ESTOP` 中に `hw.estop.press`** | `CARRY` へ移る。**`prev_*` は上書きしない** |
| `ESTOP` / `CARRY` 中の `ui.finish` | `IDLE` へ。`prev_*` を捨てる |

### 7.1 フォルト解消は遷移ではない

`fault.cleared` は**遷移を起こさない**。W-1 を「再開しますか」に変えるだけである。
実際に遷移するのは `ui.resume_yes` / `ui.resume_no` / `ui.resume_ack`（`C-04` / `C-05`）。

**どの選択肢を出すかは UI がハードコードしない。**`attributes.yaml` の `resume` を読む。

| `resume` | 出す選択肢 | 対象モード |
| --- | --- | --- |
| `yes_no` | はい／いいえ | `FOLLOW` / `TEACH_FOLLOW` / `REPLAY` / `LINE` / `LEASH` / `PREP` / `PANEL_NAV` / `HOME_NAV` |
| `ack_only` | 確認（1 択） | `MANUAL` / `TEACH_MANUAL` / `SUMMON` / `OPCHECK` / `CALIB` / **`ESTOP`** / **`AT_PANEL`** |
| `none` | 出さない | `INIT` / `IDLE` / `CARRY` |

> **`ESTOP` と `AT_PANEL` を `none` にしてはいけない。**
> `ESTOP` は `C-09f`（重大フォルトで入った `ESTOP` の唯一の出口）が起こせなくなり**トラップになる**。
> `AT_PANEL` は回復フォルトで `PAUSE` に落ちた後、ジョグ中でなければ `sys.jog_lease_expired` も来ず
> **出口が無い**。理由は §8.2 の末尾表。**実値の正は §8.2** であり、この表はその読み方の説明である。

`ack_only` のうち `SUMMON` だけ復帰先が `POINT`（2 点指示からやり直す）、
`OPCHECK` / `CALIB` は `LIST`。これも `attributes.yaml` の `resume_state` に書く。

---

## 8. `attributes.yaml`（`Spec-modes.md` §6 の転写）

### 8.1 キーの意味

| キー | 値 | 用途 |
| --- | --- | --- |
| `initial_state` | 状態名 | `C-13` / `C-15` の `$initial` |
| `run_state` | 状態名 | `C-04` の `$resume_run` |
| `resume` | `yes_no` / `ack_only` / `none` | §7.1。W-1 の選択肢 |
| `resume_state` | 状態名 | `C-05` の `$resume_state` |
| `needs_tracker` | `required` / `optional` / `unused` / `keep` | `Spec-modes.md` §9 |
| `speed_limit` | パラメータ名 or `stop` | モード由来の上限（画面由来との **min** を採る） |
| `jog_speed_limit` | パラメータ名（省略時 `v_jog_panel`） | `speed_limit` が `stop` で `jog` 可のモードの、**`jog_active` の間だけ**の上限。`AT_HOME` だけ `v_slow`（2026-10-13） |
| `auto_brake_default` | `on` / `off` / `on_locked` | `on_locked` は無効化不可 |
| `jog` | `allowed` / `denied` / `is_drive` | `is_drive` は `MANUAL` / `TEACH_MANUAL` |
| `has_record` | bool | 「保存」ボタンを出すか |

**ゾーンは属性表に持たせない。**画面から引く（[names](DetailedDesign-names.md) §4.1）。

### 8.2 実値（**18 行 × 9 列。これが `attributes.yaml` の中身**）

`AUTO_MEASURE`（8-g P5a で 19 行目。P5b で走行状態 `NAV` を足した）の値と遷移の行は [measure](DetailedDesign-measure.md) §6.2 にある。この表と §4.2 には写していない。正しい値は `attributes.yaml` と `transitions.yaml`（`T-MEAS-*`・`C-15-measure-link-*`・`C-15-auto-measure`）。

| モード | `initial_state` | `run_state` | `resume` | `resume_state` | `needs_tracker` | `speed_limit` | `auto_brake_default` | `jog` | `has_record` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `INIT` | `CHECK` | — | `none` | — | `optional` | `stop` | `on_locked` | `denied` | false |
| `IDLE` | `NONE` | — | `none` | — | `optional` | `stop` | `on_locked` | `denied` | false |
| `ESTOP` | `NONE` | — | **`ack_only`** | **`NONE`** | `keep` | `stop` | `on_locked` | `denied` | false |
| `CARRY` | `NONE` | — | `none` | — | `keep` | `stop` | `on_locked` | `denied` | false |
| `FOLLOW` | `SELECT` | `RUN` | `yes_no` | `PAUSE` | `required` | `v_max` | `on_locked` | `allowed` | false |
| `MANUAL` | `PAUSE` | `RUN` | `ack_only` | `PAUSE` | `unused` | `v_max` | `off` | **`is_drive`** | false |
| `TEACH_FOLLOW` | `ROUTE_SEL` | `REC` | `yes_no` | `PAUSE` | `required` | `v_max` | `on_locked` | `allowed` | **true** |
| `TEACH_MANUAL` | `ROUTE_SEL` | `REC` | `ack_only` | `PAUSE` | `unused` | `v_max` | `off` | **`is_drive`** | **true** |
| `REPLAY` | `ROUTE_SEL` | `RUN` | `yes_no` | `PAUSE` | `unused` | `v_max` | `on_locked` | `allowed` | **true**※ |
| `LINE` | `SETUP` | `RUN` | `yes_no` | `PAUSE` | `unused` | `v_max` | `on_locked` | `allowed` | false |
| `LEASH` | `DEV_CHECK` | `RUN` | `yes_no` | `PAUSE` | `unused` | `v_leash` | `on_locked` | `allowed` | false |
| `PREP` | `MAPPING` | `MAPPING` | **`yes_no`**（`PREP/PAUSE` の W-1 で「はい／いいえ」。1b-1 SG-A7） | **`null`**（`C-05` は `resume_state_available` が弾く。`T-PREP-17` が担う） | `required`※※ | `v_slow` | `on_locked` | `allowed` | **true** |
| `PANEL_NAV` | `NAV` | `NAV` | `yes_no` | `PAUSE` | `unused` | `v_slow` | `on_locked` | `allowed` | false※ |
| `AT_PANEL` | `IDLE_P` | — | **`ack_only`** | **`IDLE_P`** | `unused` | `stop`※※※ | `on_locked` | `allowed` | false※ |
| `SUMMON` | `POINT` | `NAV` | **`ack_only`** | **`POINT`** | `required` | `v_slow` | `on_locked` | `allowed` | false※ |
| `HOME_NAV` | `NAV` | `NAV` | `yes_no` | `PAUSE` | `unused` | `v_slow` | `on_locked` | `allowed` | false※ |
| `OPCHECK` | `LIST` | — | **`ack_only`** | **`LIST`** | `unused` | `v_check` | `on_locked` | `denied` | false |
| `CALIB` | `LIST` | — | **`ack_only`** | **`LIST`** | `unused` | `v_calib` | `on_locked` | `denied` | false |

※ `REPLAY` / **`PANEL_NAV` / `SUMMON` / `HOME_NAV` / `AT_PANEL`** の `has_record` は
**`map_update` が ON のときだけ true**（`T-REPLAY-08` ／ `T-PNAV-09` / `T-SUM-14` / `T-HNAV-08` / `T-ATP-07`
のガード。試験場内 4 モードへの拡張は [onsite](DetailedDesign-onsite.md) §3.7.3.1 ／ 正本 `Spec-open.md` **F-41**）。
**表の `false` は既定値**（`map_update` OFF）であり、固定値ではない。
※※ `PREP` の `needs_tracker` は **`REGISTER` 状態のときだけ `required`**、他は `optional`。
※※※ `AT_PANEL` は停止だが、**`jog_active` の間だけ `v_jog_panel`**（`F-24`）。`AT_HOME`（表に行が無い。`AT_PANEL` と同型）は**`jog_active` の間だけ `v_slow`**（`jog_speed_limit` 属性。2026-10-13）。

**`resume_state` は `PAUSE` を持つ全モードで必須。**`yes_no` のモードは `PAUSE` を書く
（`C-05`（いいえ／確認）は全モードの `PAUSE` に効くので、`ack_only` のモードだけ定義すると
`FOLLOW` などで `$resume_state` が解決できず `validate()` ④ が落ちる）。
**`PAUSE` を持たない `INIT` / `IDLE` / `CARRY` は `null`**（`PAUSE` に入らないので
`C-05` が発火しない。`ESTOP` だけは `ack_only` で `NONE` を書く）。`PREP` も `null`
だが `PREP/PAUSE` に入るので `T-PREP-17` が復帰を担う（`C-05` は弾かれる）。

**`run_state` が `—` のモードは `ui.resume_yes` を出さない**（`C-04` が起こせない）。
ただし **`ESTOP` と `AT_PANEL` は `ack_only`** にする。

| モード | なぜ `ack_only` が要るか |
| --- | --- |
| `ESTOP` | `resume: none` だと W-1 に選択肢が出ず、**`C-09f` を起こせない**＝重大フォルトで入った `ESTOP` がトラップになる |
| `AT_PANEL` | `fault_stops_mode` の除外に入っていないので回復フォルトで `PAUSE` に落ちる。`resume: none` だと**出口の無い状態**になる（ジョグ中でなければ `sys.jog_lease_expired` も来ない） |

---

## 8.3 `mode_entry.yaml`（`Spec-modes.md` §4.2 の転写）

`C-13` / `C-15` / `T-OPC-07` / `T-CAL-09` のガード `mode_entry_allowed` が読む。

| 遷移元 | 入れる先 |
| --- | --- |
| `INIT` | `IDLE` **のみ**（`T-INIT-01` 経由。`ui.enter_mode` では入れない） |
| **`IDLE`** | `FOLLOW` / `MANUAL` / `TEACH_FOLLOW` / `TEACH_MANUAL` / `REPLAY` / `LINE` / `LEASH` / `PREP` / **`AT_HOME` / `PANEL_NAV` / `SUMMON` / `HOME_NAV`** / `OPCHECK` / `CALIB` |
| `MANUAL` | `IDLE` ／ **`OPCHECK` / `CALIB`**（保守は `IDLE` と `MANUAL` から始められる） |
| `FOLLOW` / `TEACH_FOLLOW` / `TEACH_MANUAL` / `REPLAY` / `LINE` / `LEASH` | `IDLE` **のみ** |
| `PREP` | `IDLE` **のみ** |
| `PANEL_NAV` | `AT_PANEL`（到着）／ **`AT_HOME`（`ui.abort` で中断。2026-09-10。SM-3.1.2-110）** ／ `IDLE` |
| `AT_PANEL` | `PANEL_NAV` / `SUMMON` / `HOME_NAV` / `IDLE` |
| `SUMMON` | `AT_PANEL`（到着）／ **`AT_HOME`（`ui.abort` で中断。2026-09-10。SM-3.1.2-111）** ／ `IDLE` |
| `HOME_NAV` | `AT_HOME`（到着／`ui.abort` で中断。SM-3.1.2-112）／ `IDLE` |
| **`AT_HOME`** | `PANEL_NAV` / `SUMMON` / `HOME_NAV` / `IDLE`（2026-09-08 追加） |
| `OPCHECK` | `CALIB` ／ `IDLE` |
| `CALIB` | `OPCHECK` ／ `IDLE` |
| `ESTOP` | `IDLE` **のみ** |
| `CARRY` | 押下前のモードの復帰先（`C-11-*`）／ `IDLE`（`C-12`） |

**表に無い組合せは拒否**（`reject_reason_key: mode_entry_denied`）。
**走行方式どうしの直接遷移は無い**（`CL-T-1`）。

`mode_entry_allowed` は**この表に加えて前提条件**も見る
（教示済み経路の有無・`tracker_enabled`・デバイス接続。[transit](DetailedDesign-transit.md) §0.4）。

---

## 9. 正本 `Spec-modes.md` §3.1 に見つかった矛盾・欠落（**正本へ反映済み・2026-08-16**）

**詳細設計で埋めたうえで、正本側にも戻した。**
`Spec-modes.md` §3.1 が「表に無い遷移は起こらない」と宣言している以上、
**詳細設計にしか無い遷移を残してはいけない**（この突き合わせは `Spec-open.md` §7.1 の 6 番目として常設した）。
決定の経緯は `Spec-open.md` §3.2（`F-29`〜`F-38`）が正本。

| # | 内容 | 本設計での扱い | 正本の反映先 |
| --- | --- | --- | --- |
| **(a)** | ジョグが離散イベント（「触れた」「手を離した」）で書かれている。WiFi の受信ギャップ（実測 0.5〜1.2 s）で解放が落ちると `jog_active` が永久にラッチする | **リース方式**にした（§5.2） | `Spec-modes.md` §3.1.1・§8 ／ `Spec-params.md` §4（`jog_lease_ms`）／ **F-29** |
| **(b)** | §3.1.1 行 2 は「`PAUSE`（jog）→ 手を離した → `PAUSE` のまま」、§3.1.2 の `AT_PANEL` 行は「`PAUSE` → 手を離した → `IDLE_P`」。**同じ表の中で食い違っている** | `AT_PANEL` 側を採り `override_common` にした（`T-ATP-04`） | `Spec-modes.md` §3.1.1（**例外はこの 1 つに限ると明記**）／ **F-30** |
| **(c)** | `MANUAL` / `TEACH_MANUAL` が §3.1.1 のジョグ除外リストに無い。§6 属性表は「―（本体が手動）」、`Spec-webui.md` §3.3 は「スティックそのものが走行操作」。**このままだと触った瞬間に `RUN`→`PAUSE` に落ちて走れない** | 除外に追加し、`T-MANUAL-01/02` を `override_common` にした | `Spec-modes.md` §3.1.1 除外表・§6・§8 ／ **F-31** |
| **(d)** | `SAVED` からの出口が「終了」しか無い。`TEACH_*` / `PREP` / `REPLAY` で**保存直後に固まる** | `T-TEACH-05` / `T-PREP-13` / **`T-REPLAY-10`** を追加 | `Spec-modes.md` §3・§3.1.2 ／ `Spec-transit.md` §3.2・§4.2 ／ `Spec-onsite.md` §2 ／ **F-32** |
| **(e)** | `ESTOP` / `CARRY` の入れ子（`ESTOP` 中の物理押下、`CARRY` 中の重大フォルト）が未定義 | §7 で 4 通りすべて明示した | `Spec-modes.md` §4.1（入れ子の小節を新設）／ **F-33** |
| **(f)** | `fault.cleared` が遷移として書かれているように読める | 遷移させず、選択肢は `attributes.yaml` から導出（§7.1） | `Spec-modes.md` §3.1.1 ／ `Spec-webui.md` §4.1 ／ **F-34** |
| **(g)** | `FOLLOW` / `PREP` の `PAUSE` からの復帰行が無い（`REPLAY` も同様だった） | `T-FOLLOW-07` / `T-REPLAY-07`。**`PREP` は 2026-09-10 に `PAUSE` を廃止したため対象外**（`T-PREP-11` は inert 化。§4.2 PREP） | `Spec-modes.md` §3.1.2 ／ **F-35** |
| **(h)** | `REPLAY` が経路の終端に達したときの状態が無い | `T-REPLAY-09`（`PAUSE` ＋案内）を追加。自動停止は `LINE` のみ（`F-02`）という規則は守る | `Spec-modes.md` §3.1.2 ／ `Spec-transit.md` §0.2・§4.1（**到着判定ではないと明記**）／ **F-36** |
| **(i)** | §3.1.1 の「はい → 同モードの `RUN`」が、`REC`（教示）/ `NAV`（Nav2 系）のモードで成り立たない。§6.1 と `C-04` は既に走行状態を引く形だった | `C-04` の `$resume_run`（`attributes.yaml` の `run_state`） | `Spec-modes.md` §3.1.1・§6.1 ／ `Spec-webui.md` §4.1 ／ **F-37** |
| **(j)** | `TEACH_*` の `PAUSE` → `REC` が「走行」ボタン前提だが、**S-13 の操作カードは「停止／保存」だけで「走行」が無い** | `T-TEACH-03M` / `T-TEACH-05M` に分け、`TEACH_MANUAL` は `ui.jog.hold` を契機にした | `Spec-modes.md` §3.1.2 ／ `Spec-webui.md` §3.4 ／ **F-38** |

**(i) と (j) は、(a)〜(h) を正本へ戻す作業の中で同じ表から出てきたもの。**
(a) / (c) / (j) は同根で、**手で触る操作を状態機械の言葉に写すときのずれ**である
（`Spec-open.md` §3.2 末尾）。

---

## 10. 拒否理由キー

`reject_reason_key` は UI の日本語辞書（[DetailedDesign-webui.md](DetailedDesign-webui.md) §7）のキーになる。
**`th_state` は日本語を返さない。**

| キー | 意味 |
| --- | --- |
| `not_allowed` | 遷移表に該当行が無い |
| `mode_entry_denied` | `mode_entry.yaml` が禁じている |
| `tracker_disabled` | `tracker_enabled == false` なのに人物追跡を要するモード |
| `tracker_lost` | ロスト中／信頼度が低い |
| `no_target_selected` | 対象が選ばれていない |
| `working_in_progress` | `working == true` で行き先を選ぼうとした |
| `estop_disabled_in_carry` | `CARRY` 中の UI 非常停止 |
| `estop_engaged` | 非常停止中 |
| `hw_estop_still_pressed` | 物理ボタンが押されたまま再開しようとした |
| `route_not_found` | 指定の経路が無い |
| `no_route_recorded` | 教示済み経路が 1 つも無い |
| `map_update_off` | 地図更新 OFF なのに保存しようとした |
| `device_not_connected` | リードデバイス／カメラ未接続 |
| `link_not_ready` | 必須 3 者が疎通していない |
| `wait_clear_active` | 退避待ち中の手動操作 |
| `calib_not_verified` | 検証を通していない |
| `params_placeholder_blocking` | 起動を止める暫定値が残っている |
| **`blind_mask_uncalibrated`** | 死角マスクが未校正のまま自律走行を始めようとした（[safety](DetailedDesign-safety.md) §4.4） |
| **`unsaved_remains`** | 未保存が残ったまま `/shutdown/execute` を呼んだ（§12.5） |
| **`teach_saved_finalized`** | 保存済みの教示に記録を続けようとした（`T-TEACH-05`／`-05J`／`-05M`。保存＝確定のため拒否） |
| **`teach_saving`** | 教示の保存中に走行・スティックを操作した（`T-TEACH-16`。書き出しが終わるまで受けない） |

---

## 11. テスト要件（`WP-STATE-*` の受け入れ条件）

| # | 検証 | 手段 |
| --- | --- | --- |
| 1 | `transitions.yaml` の全行に `spec_ref` がある | `test_transition_table_traceability` |
| 2 | **`Spec-modes.md` §3.1.1 の 17 行・§3.1.2 の 102 行すべてに、対応する行が 1 つ以上ある** | `spec_ref` の逆引き。**欠けたら失敗**。行数は主張せず `SM-` の ID を機械的に数える |
| **2r** | **逆方向: 全行の `spec_ref` が指す正本の ID が実在する** | **過剰行の検出。**詳細設計にしか無い遷移は正本へ戻す（`Spec-open.md` §7.1 手順 6） |
| **2f** | **1 つの正本 ID に複数行が対応するのは §4.4.3 の 6 組だけ** | **分割の検出。**2 と 2r は「1 行を 2 行に割った」を通してしまう。宣言外の fan-out が出たら**正本の行が 2 事象を混ぜている** |
| 3 | 全行に対応する pytest がある | **`@pytest.mark.rule("T-FOLLOW-03")` で申告する。**`conftest.py` が収集して `transitions.yaml` の `id` 集合と突き合わせる |
| 4 | 到達不能な状態が 0 | `StateCore.validate()` |
| 5 | `PAUSE` を持たないモードが 0（`INIT`/`ESTOP`/`CARRY` を除く） | 同上 |
| 6 | 表に無い `(mode, state, event)` は必ず `accepted=False` | property test（ランダム 10,000 通り） |
| 7 | `ui.*` を `/system/event` から入れたら拒否される | ノード統合テスト |
| 8 | `evt.*` を `/system/trigger` から入れたら拒否される | 同上 |
| 9 | `jog_lease_ms ≥ twist_mux の manual_joy timeout` | 起動時アサーション＋テスト |
| 10 | フォルト → `PAUSE` → 解消 → `ui.resume_yes` → 元モードの `run_state` | シナリオテスト |

```bash
python3 -m pytest src/th_testing/test/test_state_core.py -v
python3 -m pytest src/th_testing/test/test_transition_table.py -v
```

---

## 12. 運用シーケンス（`Spec-ops.md` の実装）

`Spec-ops.md` は専用の詳細設計ファイルを持たない。**起動と終了は状態機械の両端**なのでここに書く。

### 12.1 起動（`INIT`）

| 順 | 主体 | 実装 |
| --- | --- | --- |
| 1〜3 | 人 | 電源 ON → Wi-Fi 接続 → `start.sh` |
| 4 | 自動 | `docker compose` → launch の `OpaqueFunction` が `generated/` を作る（[params](DetailedDesign-params.md) §5） |
| 5 | 自動 | `connectivity_checker` が**実際にデータが行き来していること**を確かめる（§12.2） |
| 6 | 人 | S-00 で結果を確認 |
| 7 | 自動 | `link_wait_timeout_ms` を超えたら `sys.link_timeout` → `restart_control_stack` |

**必須通信系統がすべて疎通するまで `IDLE` へ進めない**（`T-INIT-01` のみ）。

### 12.2 疎通の合否条件（`Spec-ops.md` §2.2）

**「リンクしている」だけでは足りない。**

| 対象 | 合格条件 | 実装 |
| --- | --- | --- |
| ESP32 | `esp32_alive_timeout_ms` 以内にホイールフィードバックが届き続けている | `/esp32/wheel_feedback` の受信間隔 |
| ESP32 | 速度指令が折り返し確認できる（キープアライブが成立） | `/esp32/cmd_alive`（ESP32 が `ESTOP_HW` フレームの flags で「最後の速度指令から `WATCHDOG_MS` 以内」を報告し、`esp32_bridge` が中継）が真で、その受信間隔が `esp32_alive_timeout_ms` 以内。**2026-10-04 まで `/esp32/wheel_cmd_speed` を見ていたが、これは `esp32_bridge` が `/cmd_vel` から計算して出す値で、ESP32 が居なくても合格になっていた** |
| RaspberryPi4 | スキャンが規定の周期・規定の点数で届いている | `/scan` の `ranges.size()` と受信間隔 |
| PC | 必要なノードがすべて起動している | `connectivity_checker` が `get_node_names()` を照合 |

**Wi-Fi AP は必須通信系統に数えない**（`C-01`）。ただし S-00 とヘッダに
**「単一障害点」と明示する**。フォールバックは**手押し**（実装ゼロで成立する正式なフォールバック）。

### 12.3 `restart_control_stack`（`CL-B-2` / `E-4`）

| 項目 | 実装 |
| --- | --- |
| 何を再起動するか | **PC 側の ROS2 ノード群のみ。**機体の電源は落とさない |
| どうやるか | `connectivity_checker` が launch のプロセスグループへ SIGTERM → supervisor が再起動 |
| 進捗 | S-00 に「制御系を再起動しています（n 回目）」 |
| 回数・待ち時間 | **`O-d4`。マニュアル側で決める**ので `registry.yaml` に `placeholder` として置く |

### 12.4 起動完了の提示（`CL-B-8`）

**現場で PC を見るとは限らない。**2 つ持つ。

| 手段 | 実装 |
| --- | --- |
| WebUI | S-00 の機器ごとの状態と総合判定 |
| **機体側** | **スピーカーの短い音を 1 回**（2026-12-17 ユーザー決定。#35。旧: ESP32 の LED）。`speaker_announcer` が `/system/state` の `INIT` → `IDLE` を見て `/speaker/cue` に起動完了を載せ、ラズパイの再生が 1 回だけ鳴らす。起動して最初に見た状態が `INIT` でなければ鳴らさない（運用中に報知のノードだけが起動し直したとき）。古い再生側は知らない項目を無視する |


### 12.5 終了（`Spec-ops.md` §4）

**順序が重要**（保存前に電源を切ると作業が消える）。

| 順 | 実装 |
| --- | --- |
| 1 | `ui.finish` で `IDLE` へ（`C-08`） |
| 2 | 未保存の検出（`SystemState.unsaved`。各機能が `evt.unsaved.set` / `.clear` で申告） |
| 3 | S-01「運用の終了」→ `/shutdown/prepare` が未保存一覧を返す → W-4 で項目ごとに保存／破棄 |
| 4 | `/shutdown/execute`。**未保存が残っている間は拒否**（`reject_reason_key: unsaved_remains`） |
| 5 | 停止の進捗と**完了**を S-01 に出す（ここまで確認してから電源を切る） |

**`unsaved` になりうるもの**: 試験場内地図 ／ 教示経路 ／ 校正の補正値 ／ 教示再生中の地図の書き足し。

### 12.6 起動時に物理ボタンが押されたまま（`CL-B-6`）

`T-INIT-03`。`CARRY` へ落とさず `INIT/CHECK` に留まり、案内を出す。
**解除するまで `evt.link_ok` を出さない**（疎通が揃っていても運用に入れない）。

---

## 13. 逆引き

| 仕様書 | ここでの反映 |
| --- | --- |
| `Spec-modes.md` §1（モードと状態の二層） | §2 |
| §3・§3.1（**状態モデルの正本**） | §4 |
| §4.1（共通規則） / `F-33` | §4.1・§7 |
| §4.2（モード遷移許可表） | `mode_entry.yaml`（§4.1 `C-13`） |
| §5（フォルト時の挙動） / `F-20` / `C-15` | §4.1 `C-03` |
| §5.1（意図的な人検知 OFF） / `CL-X-1` | `tracker_enabled` フラグ |
| §6（モード別属性表） / `F-37` | §8 |
| §6.1（異常解決後の復帰） / `C-13` / `U-8` | §7.1 |
| §7（ゾーン） / `F-19` / `U-1` | §6 ／ [names](DetailedDesign-names.md) §4.1 |
| §8（ジョグ介入） / `U-4` / `F-28` / `F-29` / `F-31` | §5 |
| §9（人物追跡の要否） / `E-9` | §8 `needs_tracker` |
| §10（現行実装との差分） | [reuse](DetailedDesign-reuse.md) §2.2 |
| **`Spec-ops.md` §1〜§5（運用シーケンス）** / `CL-B-2` / `CL-B-3` / `CL-B-6` / `CL-B-8` / `E-4` | **§12** |
| `Spec-open.md` `F-30`〜`F-38` | §9（正本に反映済み） |
