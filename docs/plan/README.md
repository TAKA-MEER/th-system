# docs/plan — 検討中の方針メモ

まだ確定していない方針・比較検討・たたき台を置く場所。

**ただし `spec/` と `detailed/` はここの例外で、確定済みの正本である**
（2026-09-20 にユーザー決定で格上げ。[spec/README.md](spec/README.md) §1）。
`spec/` = 完成形（何が・どう振る舞うべきか）、`detailed/` = 詳細設計（どう実装するか）。
`ImplementationPlan.md`（実装の進め方と進み具合）と `EXCEPTION-LEDGER.md`（デモ特例の台帳）も
検討メモではなく管理用の文書で、役割は CLAUDE.md「方針変更時のルール」の表にある。
**これら以外**の内容は検討メモであり、`spec/` を上書きしない。
ここで結論が出た時点で、CLAUDE.md「方針変更時のルール」に従い先に `spec/` を更新する。

## フォルダ構成

| 置き場 | 役割 | 現状 |
| --- | --- | --- |
| [`spec/`](spec/README.md) | **仕様書＝完成形の正本。**詳細設計・実装計画はここを入力にして書く | 更新中 |
| [`detailed/`](detailed/README.md) | **詳細設計書。**ノード名・トピック名・作業パケット | 更新中 |
| [`ImplementationPlan.md`](ImplementationPlan.md)（＋[`-specgap.md`](ImplementationPlan-specgap.md)） | **実装の進め方と進み具合。**何をやるかは §6 | 更新中 |
| [`EXCEPTION-LEDGER.md`](EXCEPTION-LEDGER.md) | デモ特例で省略・バイパスしたままの事項 | 更新中 |
| `ui-redesign*.md`・`ui-review*.md`・`prep-burden*.md`・`depth-camera*.md`・`operator-api*.md` | 検討メモ（下の運用ルールに従う） | — |

新しく読むならまず `spec/README.md`。

spec 統合前の原典（旧 `source/`）と、その「再表現による点検」の記録（旧 `restate/`）、
当時の作業項目の一覧（旧 `task.md`）は、2026-12-07 に [docs/archive/plan/](../archive/README.md) へ移した
（凍結・参照専用。経緯を遡るときだけ開く）。

## 運用ルール: 本体は一目で読める分量に保ち、詳細は別ファイルに分ける

検討が進むと本体ドキュメントは必ず肥大化する。読み返す人（と AI）が全体像を
掴めなくなるのを防ぐため、以下の構成を守る。

### 本体（`<テーマ>.md`）に置くもの

* **結論**（数行）
* **比較表**（判断に使う軸と数値。表そのものが要約になっているもの）
* **次にやること**のリスト
* 詳細ファイルへのリンク一覧

**根拠・計算・各案の詳細な長所短所・却下理由は本体に書かない。**
「一目で読める」＝スクロールせずに何が結論かが分かる状態を維持する。

### 詳細ファイル（`<テーマ>-<側面>.md`）に置くもの

テーマ名を接頭辞にして分割する。1 ファイル 1 側面。

| 側面 | 典型的な中身 |
| --- | --- |
| `-premises` | 前提・制約・実測値・測定が必要な項目・評価軸 |
| `-options` | 候補の詳細と比較 |
| `-recommendation` | 推奨・意思決定・関係者に確認する項目 |
| `-ideas` | 定石から外れた案・アイデア置き場 |

実例: `ui-redesign.md` ＋ `ui-redesign-premises.md` / `ui-redesign-options.md` /
`ui-redesign-decisions.md`、`prep-burden.md` ＋ `prep-burden-options.md`
（アーカイブにある旧 `NewVISION.md` ＋ `transit-premises.md` などもこの形）。

### 相互参照の書き方

* **同じファイル内**の節は `§0.1` のようにそのまま書く。
* **別ファイル**の節は Markdown リンクにする — `[§2](ui-redesign-premises.md)`。
  番号だけ書くとどのファイルの節か分からなくなる。
* `docs/plan/spec/` / `docs/architecture.md` の節を指すときは
  **必ずファイル名を付ける**（`Spec-transit.md §4.2.1`）。plan 側の節番号と衝突するため。

### 分割のタイミング

* 本体が **200 行を超えたら**分割を検討する。
* 1 つの節が **本体の他の節より明らかに長くなったら**、その節を切り出す。
* 分割時は**文章を書き換えず、そのまま移す**。参照の書式だけ直す。
  移動と加筆を同時にやると、どこが変わったのか diff から追えなくなる。
