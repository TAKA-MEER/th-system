# WebUI（th_ws/web_ui）

rosbridge 経由で機体と話す画面。仕様は `docs/plan/spec/Spec-webui.md`（正本はモックアップとの整合＋ spec 優先）。

## 起動
ふだんは `th_ws/start.sh` が本番ビルド（`dist/`）を `vite preview` でポート 5173 に配信する（`docs/使い方.md` §1-3）。
手で立てるなら:
```bash
cd th_ws/web_ui
npm run build                                          # dist へ
npx vite preview --host --port 5173 --strictPort       # start.sh と同じ配信
```
開発中は `npm run dev`。機体へは rosbridge（WebSocket。bringup が起動する 9090）で接続する。

## 試験
```bash
npm run test:unit                         # 単体（node --test）
CI=1 PW_PORT=4401 npx playwright test     # e2e。必ず CI=1 と PW_PORT を付ける
```
※ `CI=1 PW_PORT` なしだと既定 4173 番の他者のサーバを使い回してしまう。

## 機体とつながらないとき（状態を読む）
- 機体とつながらないとき（rosbridge が起動していない・切れた。`useSystemState.js` の `stale`）: ヘッダの状態の札が
  「不明」になり、赤字で「制御系と通信できません」と出る（`shell/Header.jsx`）。画面は動かない。
  `th_ws/start.sh` で起動する（bringup が rosbridge を起動する）。
- **画面はソケットを自分では張り直さない**（`useSystemState.js` は URL が変わったときにしか接続し直さず、
  roslib がするのはつながり直したあとの購読の張り直しだけ）。rosbridge を起動し直したら画面を読み込み直す。

## ルート表と位置
| ルート | 意味 |
|---|---|
| `src/main.jsx` | 入口。`#app`・`#stage`・`data-theme`・`data-orientation`。 |
| `src/shell/AppShell.jsx` | ヘッダ・本体・窓・非常停止と解除バー。自動ブレーキ OFF 警告・自律枠もここ。 |
| `src/shell/Header.jsx` | ヘッダ。状態札（帯・一行）・速度制限（場内だけ）・自動ブレーキなし（点滅）。 |
| `src/shell/Windows.jsx` | 例外の窓（W-1/W-2 確認だけ。W-4 は使わない）・W-6・異常履歴。 |
| `src/shell/OperationCard.jsx` | 操作カード（停止・保存・手動・走行・終了・中断）。 |
| `src/shell/OperationBar.jsx` | 左上の操作バー（終了ボタン。`exit` の形）。 |
| `src/shell/Layouts.jsx` | 3つの型の骨組み（走らせる・手順を進める・見る・変える）。`data-pos` で位置を固定。 |
| `src/parts/` | 共通部品（停止│走行・ヘルプ・自動ブレーキのロック・人検出など）。 |
| `src/screens/S*.jsx` | 各画面。型は `Layouts.jsx` に寄せる。 |

## 色の決まり（3.3.1）
- 緑=走行（次に押す「走行」も緑）、黄=注意、赤=危険（非常停止だけ底が黄）、白と黒=押せる、
  灰=押せない、明るい青=リンク・選んだものだけ。
- ボタンが色を変える場面は「停止│走行」「切│入」「ON│OFF」「自動ブレーキ（場内の切替）」だけ。

## テストの書き方
- 単体: `test/unit/*.test.js`（`node --test`）。新しい純関数にはここに足す。
- e2e: `e2e/*.spec.js`。ヘルパーは `e2e/helpers.js`。`__thSetTestState` で状態を入れて回す。
- 変更した挙動は変異チェック（変えて試験が落ちることを確認）をする。

## 書き換え前の姿
書き換え前（2026-11-27 より前）の画面の仕様は git の履歴にある（`git log -- docs/plan/spec/Spec-webui.md`）。
作り直しの案の画面の旧版は `docs/archive/plan/ui-redesign-mockup.html`。現行は `docs/plan/spec/` を読む。

## モックアップとの比較（tools/mockcompare）
実画面を `docs/plan/spec/mockup/index.html` と同じ論理サイズ（横長 1280×720・縦長 960×1280、倍率 1）で開き、
名前を付けた領域の位置・大きさ・字・色・角・枠を比べる（D106。許容 ±2 px、色は同じ値）。
```bash
node tools/mockcompare/run.mjs --port 4520 --screen S11 --ori L   # S-11 の横長だけ
node tools/mockcompare/run.mjs --port 4520 --state S30-list --frame # 骨組みの領域だけ
node tools/mockcompare/run.mjs --list                              # 状態の一覧（NA＝載せられない状態と理由）
```
- `--port` は必須（並行で使うので人ごとに変える）。毎回 `vite build` してそのポートで `vite preview` を立て、終わったら止める。
  自分で立てたサーバを使うなら `--reuse`（`--no-build` で build を省く）。
- 出力は `tools/mockcompare/out/`（gitignore）: `summary.md`（状態ごとの超過）・`<状態>-<向き>.md`（差の表）・
  `.side.png`（左右に並べた絵）・`.diff.png`（違う画素を赤・超過した領域の枠）。許容を超えたものがあれば終了コード 1。
- 状態の対応表は `states.mjs`、領域の名前とセレクタは `regions.mjs`。実画面の要素に `data-mc="<領域名>"` を付けると
  `regions.mjs` のセレクタより優先される。
