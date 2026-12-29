// parts/TeachSave.jsx — 教示（S-12・S-13）の「ここを終点にして保存」と経路の量（Spec-webui §3.6。D160）。
//
// 左上の操作バーの「終了」のすぐ右に、ボタン・経路の量の順で 1 つの枠にまとめる。
// ボタンの左端は S-20 の「保存」と同じ（枠の余白 4 px は左へ出す。drive.css の .teachsave）。
// 状態で枠を出し入れしない（出し入れすると、右の自動ブレーキが動く）。
import HelpTip from './HelpTip.jsx'
import ReasonButton from './ReasonButton.jsx'
import { TEACH_SAVE_LABEL, TEACH_AMOUNT_LABEL, S12_REC_M, S12_REC_TIME } from '../i18n/screens.js'

export default function TeachSave({ prefix, status, selecting = false, disabled, reason, onSave }) {
  // 経路を選ぶ前は、前の経路の値が届いていても 0 から
  const meters = selecting ? 0 : status?.recorded_m
  const sec = selecting ? 0 : status?.elapsed_sec
  return (
    <div className="teachsave" data-testid={`${prefix}-teach-save`}>
      <HelpTip helpKey="teach-save">
        <ReasonButton
          className="save"
          data-testid={`${prefix}-save`}
          disabled={disabled}
          reason={reason}
          reasonTestId={`${prefix}-save-reason`}
          onClick={onSave}
        >
          <span>{TEACH_SAVE_LABEL}</span>
        </ReasonButton>
      </HelpTip>
      <span className="amount" data-testid={`${prefix}-record-amount`}>
        <span>{TEACH_AMOUNT_LABEL}</span>
        <b data-testid={`${prefix}-record-amount-value`}>
          {meters != null ? S12_REC_M(meters) + '　' + (sec != null ? S12_REC_TIME(sec) : '--') : '--'}
        </b>
      </span>
    </div>
  )
}
