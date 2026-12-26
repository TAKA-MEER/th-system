# 連携システムの入口（操作 API）

仕様の正は [Spec-agent.md](../spec/Spec-agent.md)。考え方と操作・情報の一覧は [operator-api.md](../operator-api.md)・[catalog](../operator-api-catalog.md)。
2026-12-27 起票。**未実装。**先に作るのは **sim だけで使う部分**（AG-1〜AG-3）と、非常停止の直し（AG-S）。

---

## 0. 結論

| 項目 | 決めたこと |
| --- | --- |
| 窓口 | 新しいパッケージ **`th_agent`** のノード **`agent_gateway`**（Python）。ROS 2 と HTTP をつなぐ。HTTP は標準ライブラリ（`ThreadingHTTPServer`。sim ビューアと同じ）で、依存を増やさない |
| LLM から | **MCP の変換役 `agent_mcp.py`**（ホストで動く。標準ライブラリだけ。標準入出力で MCP を話し、窓口へ HTTP で渡す） |
| 判定 | **可否は既存のノードが決める。**窓口は判定を写し持たない |
| 起動 | `gazebo.launch.py` の `agent_api:=true`（既定 `false`）と `manual_sim.sh --agent-api`。**`bringup.launch.py` には足さない**（実機では起動できない。AG-4 まで） |
| ポート | **8095**。コンテナの公開は 127.0.0.1 だけ（`--lan` でも広げない） |
| 相手の確認 | 起動のたびに作る合言葉を `Authorization` で送る。localhost でも要る（ブラウザで開いた別のページから操作されないため） |

---

## 1. 構成

```
Claude など ◀─ MCP（標準入出力）─▶ agent_mcp.py ─ HTTP 127.0.0.1:8095 ─▶ agent_gateway ─▶ /system/trigger・各サービス
                                      （ホスト）                          （コンテナ）    ◀─ /system/state・各トピック
```

| ファイル（`th_ws/src/th_agent/`） | 役割 |
| --- | --- |
| `th_agent/snapshot_core.py` | 受けた値から `state` の要約・`rev`・`unknown` を作る（純コア） |
| `th_agent/ops_core.py` | 操作の一覧の読み込み・引数の検査・レベルの判定（純コア） |
| `th_agent/result_core.py` | 操作の終わりの結果を 1 回だけ出す台帳（純コア。作りは `measure_ledger.py` に倣う） |
| `th_agent/move_core.py` | 終わりを決めた手動の動き（純コア。AG-3） |
| `th_agent/map_view_core.py` | 地図・機体・ピン・経路・スキャンを重ねた PNG（純コア。`map_picture_core.py` と同じく zlib だけ） |
| `config/ops.yaml` | **操作の一覧の正本**（§5） |
| `config/ui_text.json` | WebUI の文の写し（§4.3） |
| `scripts/agent_gateway.py` | 配線だけ |
| `th_ws/scripts/agent_mcp.py` | MCP の変換役 |

---

## 2. 足す名前

実装のときに [names](DetailedDesign-names.md) へ移し、`names.json` を作り直す（AG-1 の同じコミット）。

| 名前 | 型 | 向き | 中身 |
| --- | --- | --- | --- |
| `/system/query_actions` | サービス `QueryActions`（新） | 窓口 → `state_manager` | `string[] triggers`・`string[] arg_jsons` → `bool[] accepted`・`string[] reject_reason_keys`・`string mode`・`string state` |
| `/system/action_log` | `std_msgs/String`（JSON） | `state_manager` → | `{"seq","requester","event","arg","accepted","reason","from":[mode,state],"to":[mode,state]}`。`ui.*`・非常停止・`set_flag` のたび。reliable・transient_local・depth 50 |
| `/safety/estop_press` | `EstopPress`（新） | 画面・窓口 → `safety_monitor`・`state_manager` | §7 |
| `/safety/estop_ui_status` | `std_msgs/String`（JSON） | `safety_monitor` → | §7 |

- **既存の `SystemState.msg` は変えない。**fk・dg が同じ型でビルドしているので、欄を足すと相手のビルドし直しが要る。
- `/system/trigger` の `requester` には `agent:<名前>` を入れる。WebUI は今すべて `web_ui` なので、**端末ごとの `clientId` に直す**（誰の操作かを分けるため）。
- `SetFlag` には送り手の欄が無い。`action_log` では送り手を空にし、「分からない」と渡す。

### 2.1 `query_actions` の作り

`StateCore.step()` は結果を返すだけで副作用が無いので、判定だけを呼べる。注意は 2 つ。

- `_build_context()` は中で `_refresh_auto_brake()` を呼び、**自動ブレーキ OFF の要求を捨てることがある。**問い合わせでは呼ばない形に分ける。
- `_process()` の前半（校正の項目・再生の経路の補完）を関数に切り出し、問い合わせと本番で同じものを使う。写すと答えが食い違う。

---

## 3. HTTP

| 呼び出し | 道具 | 中身 |
| --- | --- | --- |
| `GET /v1/state?since=<rev>` | `state` | §4。`since` があれば変わった欄だけ |
| `GET /v1/look?view=map\|scan\|camera&size=…` | `look` | PNG。カメラの映像が無ければ絵の代わりに理由 |
| `GET /v1/wait?for=…&since=<rev>&timeout_s=…` | `wait` | 起きるまで返さない。上限 50 秒（MCP の側の時間切れより短くする） |
| `GET /v1/read/<種類>` | `read` | `places`・`routes`・`faults`・`limits`・`params`・`checks`・`calib`・`manual?q=…` |
| `GET /v1/ops` | `ops` | いまできる操作と、できない操作の理由 |
| `POST /v1/do` | `do` | §5 |
| `POST /v1/heartbeat` | —（変換役が 1 Hz で送る） | 在席（§6） |

- `ask_human` は AG-4 で足す。それまで一覧に出さない（動かない道具を見せない）。
- 返事は JSON。断ったときも 200 で `accepted: false` と理由を返す。HTTP の誤りは、合言葉違い・形の誤り・窓口の故障だけに使う。
- ROS のコールバックと HTTP は別のスレッド。最新値は 1 つのロックで守り、**ロックを持ったままサービスを呼ばない。**

---

## 4. 状態

形は [interface §3](../operator-api-interface.md)。

### 4.1 `rev`

モード・状態・行き先・異常・非常停止・未保存・在席・ほかの相手の操作が変わるたびに 1 増える。**位置や距離では増やさない**（増えると、走っている間の指示がすべて古い扱いになる）。
窓口が起動し直したら別物と分かるように、起動ごとの印を前に付ける（`"k3-1842"`）。

### 4.2 `unknown` の作り方

| 種類 | 例 | 出し方 |
| --- | --- | --- |
| いつも分からない | 32 cm 以外の高さ・段差・バッテリー・昇降機の高さ・音 | 表で持つ。監視が実装されたら表から消す |
| 機器しだい | 前方の低い物（カメラがあるときだけ見える） | カメラの状態で出し分ける |
| いまだけ | 値が古い・一度も届いていない | 項目ごとの「古いとみなす時間」と比べる |

値が古いときは `null` にして `unknown` に載せる。**最後の値を今の値のように出さない。**時間は受け取った時刻（単調時計）で測る。sim の時計は止まることがあるため。

### 4.3 日本語の文

理由・状態・異常の文は WebUI の `src/i18n/*.js` が正。`web_ui/scripts/export_agent_text.mjs` で `ui_text.json` に書き出し、**ずれていたら unit 試験が落ちる**ようにする。知らないキーはキーのまま出し、黙って消さない。

---

## 5. 操作

### 5.1 `ops.yaml` の 1 件

```yaml
- op: goto
  level: 4
  title: 行き先へ移動する
  args: {place: {type: place, required: true}}
  steps:
    - {service: /onsite/select_pin, args: {panel_id: $place.id}, when: place_is_panel}
    - {trigger: ui.goto, args: {kind: $place.kind}}
  ends: {done: [AT_PANEL, AT_HOME], failed: [IDLE]}
  covers: [ui.goto, /onsite/select_pin]
```

- `steps` は上から行い、断られたらそこで止めて**どこまで済んだか**を返す。自動で巻き戻さない。
- `covers` は §5.4 の抜けの検査に使う。

### 5.2 画面のコードから移す手順

| 操作 | 手順 | 元 |
| --- | --- | --- |
| `prep_new_day` | `discard_map` → `reset_pins` → 地図の向きを 0 に | `S20Prep.jsx` `handleResetVenue` |
| `prep_start_mapping` | ピンがあれば会場地図を `resume` で開く。無ければ `set_mapping(true)` | 同 `handleStartMapping` |
| `register_place` | 姿勢・地図の点・人の位置のどれかで登録。壁に近い警告が出たら、選択肢を注意として返す | 同 `handleRegister`・`resolve_pin` |
| `test_open` | `AT_HOME` に入る → 会場地図を `reload` で開く | `S21Test.jsx` `handleOpenVenueMap` |

最初は窓口に置く。画面と二重になるので、**同じ手順かを試験で比べる**（呼ぶ順と引数）。機体側へ移すのは別の作業にする。
通しの流れは `scripts/onsite_sim_flow.py` が sim で動いているので、受け入れの見本にする。

### 5.3 `do` の流れ

1. 引数の検査 → 2. レベル → 3. `rev`（停止・非常停止は見ない）→ 4. 注意があれば返して終わる（`confirm: true` で通る）→ 5. 実行 → 6. `op_id` を返す。
終わりは `wait` で受け取る。途中で別の操作に替わったら、前の操作には「取り消し」を 1 回出す。

注意を出すのは、未保存が消える・削除・破棄・停止命令を解く・測定機構の腕の確認。文は WebUI の窓と同じものを使う。

### 5.4 抜けの検査（ホストの試験）

- `transitions.yaml` の `ui.*` 全部と、WebUI の `topics.js` のサービス・送信するトピックが、`covers` か「入れない理由つきの除外表」のどちらかにある。
- 全部の操作に `level` がある。無ければ読み込みで落とす。

---

## 6. 在席

| 選び方 | 作り |
| --- | --- |
| 自分で受け持つ（`self`） | 窓口が `/ui/active_screen` を 2 Hz で送る。`client_id` は `agent-<名前>`。画面はモードから決める（`MODE_TO_SCREEN` と同じ表。`ui_text.json` と一緒に書き出す） |
| 本システムの在席確認を使う（`th`） | 送らない |

- `self` で変換役の `heartbeat` が **3 秒**（仮）途絶えたら `interacting=false` を送る。そのあとは既存の「端末が離れた」と同じ道（走行中なら `PAUSE`・理由 `presence_lost`）を通る。
- `heartbeat` が示すのは**変換役が生きていること**で、LLM が見ていることではない。
- 人の端末と両方あるとき、人の端末が閉じても止まらないことを試験で確かめる。

---

## 7. 非常停止に「誰が押したか」を足す（AG-S）

**いまの問題**: `/safety/estop_ui` は `Bool` だけ。押した画面は 2 Hz で `true` を送り続けるので、ほかの相手が `false` を送っても次の `true` で押下に戻る（コードを読んで確認。sim では未再現）。

`EstopPress.msg`:

```
std_msgs/Header header
string client_id        # 端末か agent-<名前>
string label            # 画面に出す名前
string press_id         # 押すたびに新しい値。押している間は同じ値を 2 Hz で送る
bool pressed            # true=押している
string[] release_ids    # 解除するとき、解除する press_id を並べる（pressed=false）
```

| 決まり | 理由 |
| --- | --- |
| **解除は `press_id` を名指しする。**名指しされた `press_id` は、あとから `true` が届いても無視する | 押し続けている画面があっても、解除が戻らない |
| **名指しされていない押下は残る** | 解除と同時に別の人が押した非常停止を消さない |
| **知らない `press_id` は必ず新しい押下として扱う** | 押下を取りこぼさない |
| 旧 `Bool` は今と同じに扱う（`true` が来れば必ず押下に戻る） | 新しい押下と区別できない。無視すると本物の押下を捨てうる |
| `safety_monitor` と `state_manager` が同じ規則を持ち、**1 つの表の試験で両方を縛る** | 片方だけ解除されると、止まったまま・状態だけ戻る、が起きる |
| `UI_DISCONNECTED` は `press_id` ごとに見る | 残っている押下の途絶を見落とさない |

`/safety/estop_ui_status`: `{"engaged","presses":[{"press_id","client_id","label","age_s"}],"last_release":{"by","ids"}}`。transient_local・2 Hz ＋ 変化時。
WebUI は自分の `press_id` が解除されたら送信を止め、「〇〇が非常停止を解除しました」を帯に出す。解除バーは、いまある押下を全部名指しする。

fk-system の画面は旧 `Bool` を使うので、**申し送りが要る**（それまで、fk の画面で押したものは他から解除しても戻る）。
重大フォルトによる `ESTOP` と物理非常停止の扱いは変えない。

---

## 8. 終わりを決めた手動の動き（AG-3）

`move {forward_m, speed}` ／ `turn {angle_deg, speed}`。1 回の上限は 2 m・180°（仮）。

- 通り道は人のスティックと同じ `/cmd_vel_manual_raw`（10 Hz）＋ `/ui/jog_lease`（5 Hz）。`jog_gate` → twist_mux → `obstacle_limiter` を通る。`/cmd_vel` には出さない。
- 進んだ量は `/odom` で測る。
- 終わる条件: 着いた・取り消し・`rev` に関わる変化・非常停止・障害物で 2 秒進まない・`/odom` が 0.5 秒来ない・時間切れ・`heartbeat` の途絶・**人がスティックに触れた**。
- 終わったら 0 を送りながらリースを 2.6 秒続ける（`useJogLease.js` と同じ減速の尾）。
- **人との取り合い**: `/ui/jog_lease` に自分以外の `client_id` が来たら、その場で譲って終わる。

---

## 9. 作業パケット

| ID | 中身 | 触る所 | 受け入れ |
| --- | --- | --- | --- |
| **AG-1** | 読む（§2・§3・§4・`ops`）と MCP の変換役 | `th_agent`（新）・`state_manager.py`・`QueryActions.srv`・`gazebo.launch.py`・`manual_sim.sh`・names | sim で Claude が、ブラウザなしにモード・止まっている理由・分からないものを正しく答える。**問い合わせの前後で `/system/state` と自動ブレーキの要求が変わらない** |
| **AG-2** | 操作（§5・§6） | `th_agent`・`manual_sim.sh` | sim で、前日準備 → 当日 → 地点 → 待機場所を Claude だけで通す。抜けの検査が緑 |
| **AG-3** | 手動の動き（§8） | `th_agent` | sim で 1 m・90° の誤差を測って記録する。箱の前で止まり、理由が返る。人のスティックに譲る |
| **AG-S** | 非常停止（§7） | `EstopPress.msg`・`safety_monitor`・`state_manager`・WebUI | 直す前の `main` で「戻る」ことを再現してから直す。旧 `Bool` の試験が全部そのまま通る |
| AG-4 | 実機の前に要るもの: レベルの付与の画面・9090 の対策・`ask_human` | — | 設計は `O-d22`・`O-d24` を決めてから |

- **順番**: AG-1 → AG-2 → AG-3。AG-S は独立で、並行できる。
- AG-2 まで、レベルは起動の引数（既定 5。sim だけ）で決める。判定の作りは入れておき、レベル 0〜4 で断ることも試験する。
- レベル 2・3（人の「実行」と任務の範囲）は AG-4。それまでに 2・3 を指定したら起動を断る。

### 9.1 変異チェックで必ず壊すもの

| 壊し方 | 落ちるべき試験 |
| --- | --- |
| `query_actions` を `_process()` に差し替える | 問い合わせで状態が変わらない |
| レベルの判定を常に通す | レベル 0 で `goto` が断られる（窓口を起動した試験） |
| 停止にも `rev` を要求する | 古い `rev` の停止が通る |
| 途絶しても `interacting=true` のまま | 走行中の途絶で `PAUSE` |
| 名指しの無い押下まで解除する | 同時の押下が残る |
| 解除済みの `press_id` をまた受ける | 解除が戻らない（`safety_monitor` と `state_manager` の両方） |

### 9.2 トークンの比較

AG-2 のあと、「地点を 2 つ回って待機場所へ戻る」を、ブラウザ操作と API で 3 回ずつ行い、使ったトークンと時間を記録する。

---

## 10. 確かめていないこと

- MCP の版と作法は、実装のときに公式の仕様で確かめる。
- `gazebo.launch.py` で試験準備から当日まで通したときの CPU の余裕（窓口を足した分）。
- `heartbeat` の 3 秒・待ちの上限 50 秒・1 回の動きの上限は仮の値。
