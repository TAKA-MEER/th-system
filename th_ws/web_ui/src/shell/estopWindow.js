// shell/estopWindow.js — 非常停止の窓の題と手順（Spec-webui.md §4「非常停止の窓（W-2）の題と手順」。D133）。
// ROS も React も持ち込まない純関数。
import {
  WIN_ESTOP_PRESSED_UI, WIN_ESTOP_PRESSED_HW, WIN_ESTOP_PRESSED_BOTH,
  WIN_ESTOP_STEP_CHECK, WIN_ESTOP_STEP_KNOB, WIN_ESTOP_STEP_RELEASE,
} from '../i18n/states.js'

// estopWindowPlan({ ui, hw }) -> null（どちらも押されていない） | { title, steps: [文], knob }
// knob は「回して戻す」絵を添えるか（機体のボタンが押されているとき）。
export function estopWindowPlan({ ui = false, hw = false } = {}) {
  if (!ui && !hw) return null
  const title = ui && hw ? WIN_ESTOP_PRESSED_BOTH : ui ? WIN_ESTOP_PRESSED_UI : WIN_ESTOP_PRESSED_HW
  const steps = [WIN_ESTOP_STEP_CHECK]
  if (hw) steps.push(WIN_ESTOP_STEP_KNOB)
  if (ui) steps.push(WIN_ESTOP_STEP_RELEASE)
  return { title, steps, knob: hw }
}
