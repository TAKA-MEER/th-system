# アーカイブ（陳腐化した資料）

[← README](../../README.md)

**ここにある資料はどれも現在の正ではない。**役目を終えたか、前提（機体の構成・モード体系・画面）が
変わって中身が実体と合わなくなった資料を、消さずに経緯として残す場所（2026-12-07 に集約）。

* **ここを根拠に実装・操作しない。**現在の正は下の表の「後継」を見る。
* **書き足さない・直さない。**移したときに直したのは、リンクと参照先のパス（移動先からも同じ資料・データを指すように）だけ。
* 本文中の「現状」「次にやること」は、それぞれの資料を書いた時点のもの。
* 移す前の履歴は `git log --follow docs/archive/<ファイル>` で追える。

| 資料 | 書いた時期 | 陳腐化した理由 | 後継（現在の正） |
| --- | --- | --- | --- |
| [VISION.md](VISION.md)（元はリポジトリ直下） | 〜2026-09-20 | 2026-09-20 に畳み、中身を spec へ移し終えた（本文は移設先の対応表だけ） | [docs/plan/spec/](../plan/spec/README.md) |
| [th_system_mobility_design_detail.md](th_system_mobility_design_detail.md)（元はリポジトリ直下） | 2026-06〜08 | 初期の移動機構の設計書。人物追従と旧 9 モード（`mode_manager`）、ESP32 の無線接続を前提にしている | [docs/plan/spec/](../plan/spec/README.md)・[docs/architecture.md](../architecture.md) |
| [operation.md](operation.md)（元は `docs/`） | 2026-07 | 日常運用ガイド。旧 9 モードの切り替え（`/mode_manager/set_mode`）、ESP32 の Wi-Fi 接続、`/cmd_vel` を twist_mux が出す前提で書かれている | [docs/使い方.md](../使い方.md) |
| [第1回追従走行試験.md](第1回追従走行試験.md)（元は `docs/`） | 2026-08-17 実施 | 旧設計の人物追従（`FOLLOWING_MAPLESS`）の試験記録。この実装は出力が機体に届かなくなり、廃止対象 | 試験記録は [試験項目アーカイブ/](../試験項目アーカイブ/README.md)・[安全性の検証結果](../安全性の検証結果.md) |
| [AP選定検証レポート.md](AP選定検証レポート.md)（元は `docs/`） | 2026-08-18〜20 | 完了した調査の報告。対象だった ESP32 の無線接続は 2026-09-05 にやめ（ラズパイへシリアル直結）、AP も 2026-10-21 に 2 バンドへ変えた | [docs/network.md](../network.md) |
| [plan/task.md](plan/task.md)（元は `docs/plan/`） | 2026-08〜09 | 当時の作業項目の一覧。ライン誘導・電子リードは開発中止、教示再生は実装済み | [ImplementationPlan.md](../plan/ImplementationPlan.md) §6 |
| [plan/source/](plan/source/README.md)（元は `docs/plan/source/`） | 2026-08 | spec を作る前の原典・意思決定の経緯。spec に統合済みで凍結していた | [docs/plan/spec/](../plan/spec/README.md)（原典との関係は [spec/README.md](../plan/spec/README.md) §4） |
| [plan/restate/](plan/restate/README.md)（元は `docs/plan/restate/`） | 2026-08 | 原典を「再表現による点検」にかけた記録。spec に統合済みで凍結していた | 同上 |
| [plan/ui-redesign-mockup.html](plan/ui-redesign-mockup.html)（元は `docs/plan/`） | 2026-11-13〜27 | WebUI の作り直しの案の画面。2026-11-27 に正本のモックアップへ移し、以降の決定（D105〜）は正本にだけ入っている | [docs/plan/spec/mockup/index.html](../plan/spec/mockup/index.html) |
| [plan/venue-map-readability.md](plan/venue-map-readability.md)（元は `docs/plan/`） | 2026-10-07 | 試験場内の地図の見やすさの検討メモ。案 A（配色と凡例）・B（コストマップは「入れない所」だけを入切）・C の一部（機体の大きさの四角）・D（地図を回す）は WebUI の作り直し（2026-11-27〜12-01）で入った。E〜I は手つかずの案 | [Spec-webui.md](../plan/spec/Spec-webui.md)・[ui-redesign-map.md](../plan/ui-redesign-map.md) |
