// parts/PersonStepText.jsx — 人の位置での登録・呼び寄せの帯の文（S-20・S-21）。
// 上に手順（注意・足りないことがあればそれ）、下に小さく対象と信頼度。帯の高さは変えない。
export default function PersonStepText({ placing, guide, testId }) {
  const { alert, problem, targetText } = placing
  return (
    <span className="msg person-msg">
      {alert ? <span className="alert" data-testid={`${testId}-wiz-err`}>{alert}</span>
        : <span data-testid={`${testId}-wiz-msg`}>{problem ?? guide}</span>}
      {targetText ? <small data-testid={`${testId}-person-line`}>{targetText}</small> : null}
    </span>
  )
}
