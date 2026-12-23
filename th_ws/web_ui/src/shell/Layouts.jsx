// shell/Layouts.jsx — 画面の3つの型の骨組み（Spec-webui §3.3・§7）。
//
// 「走らせる」（左上の操作バー・主表示・右列①〜④）／
// 「手順を進める」（一覧・手順・下端の左右）／
// 「見る・変える」（区分・中身・保存といつ効くかの印）。
// 横長・縦長（§7の表）の両方。タブの部品は使わない（使わないので描かない）。
// 状態で位置を動かさない（同じ画面の中で状態が変わってもボタンの位置は動かない）。
// data-pos で位置を縛れる形（where/toggle/ops/jog/foot）。使い方は README.md。
// D106（2026-11-28）: DOM の並びをモックアップ（drvView・listView）と同じにする。
//   本文 = 操作バー（.opbar。高さ 68・全幅・下に線）＋ .content（padding 12 14）。
//   操作バーは 3 つの型とも .content の外（以前は .content の中・見る型は手順の中で、型ごとに位置が違った）。
// 寸法は theme.css の「3 つの型の骨組み」。画面ごとの CSS で骨組みの寸法を上書きしない。
// 操作バーの右端には「？」を必ず置く（§3.3.6）。onHelp・helpActive は試験準備の手順の案内が使う。
import HelpButton from '../parts/HelpButton.jsx'

export function RunLayout({ opbar, main, where, toggle, ops, jog, id, className = '', under = null, onHelp, helpActive }) {
  return (
    <div className={`layout ${className}`.trim()} data-layout="run" id={id}>
      <div className="opbar" data-pos="opbar">{opbar}<HelpButton onHelp={onHelp} helpActive={helpActive} /></div>
      <div className="content g-drv">
        <div className="blk mainv" data-pos="main">{main}</div>
        {/* 主表示の下に足す帯（S-14 の開発モードの自動ブレーキ）。中身が無ければ場所を取らない。
            右列の CSS が有無を見るので、.rcol より前に置く。 */}
        {under != null && <div className="under">{under}</div>}
        <div className="rcol">
          <div className="rops">
            <div className="where" data-pos="where">{where}</div>
            <div data-pos="toggle">{toggle}</div>
            <div className="rrow" data-pos="ops">{ops}</div>
          </div>
          <div className="rjog" data-pos="jog">{jog}</div>
        </div>
      </div>
    </div>
  )
}

// head: 手順の頭（モックアップ .phd。項目名・段の印・「履歴」）。pbody の外に置く（モックアップ listView と同じ形）
export function StepsLayout({ opbar, list, head = null, body, foot, id, onHelp, helpActive }) {
  return (
    <div className="layout" data-layout="steps" id={id}>
      {/* 「戻る」は画面左上の操作バー（走らせる型の「終了」と同じ場所） */}
      <div className="opbar" data-pos="opbar">{opbar}<HelpButton onHelp={onHelp} helpActive={helpActive} /></div>
      <div className="content g-list">
        <div className="lst" data-pos="list">{list}</div>
        <div className="pane" data-pos="body">
          {head != null && <div className="phd">{head}</div>}
          <div className="pbody">{body}</div>
          <div className="pfoot" data-pos="foot">{foot}</div>
        </div>
      </div>
    </div>
  )
}

// 見る・変える型もモックアップの listView と同じ形（操作バーは本文の上）。
// head: 中身の頭（モックアップ .phd。区分の名前など）。listClass: 一覧に足す class（S-50 の区分の行 sec7）
export function ViewLayout({ opbar, list, head = null, body, foot, id, listClass = '', onHelp, helpActive }) {
  return (
    <div className="layout" data-layout="view" id={id}>
      <div className="opbar" data-pos="opbar">{opbar}<HelpButton onHelp={onHelp} helpActive={helpActive} /></div>
      <div className="content g-list">
        <div className={`lst ${listClass}`.trim()} data-pos="list">{list}</div>
        <div className="pane" data-pos="body">
          {head != null && <div className="phd">{head}</div>}
          <div className="pbody">{body}</div>
          <div className="pfoot" data-pos="foot">{foot}</div>
        </div>
      </div>
    </div>
  )
}
